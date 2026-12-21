import { Service, Inject } from 'typedi';
import { EntityManager, FindOptionsRelations, In, Repository } from 'typeorm';
import {
  ReplayNotFoundError,
  ReplayPrivateError,
  ReplayTimeoutError,
  ReplayUpstreamError,
  ReplayParseError,
  ValidationError,
  NotFoundError,
  ForbiddenError,
  StructuredConflictError,
} from '../errors';
import {
  AnalyzeGameInputDto,
  GameAnalysisPreviewDto,
  GamePreviewDto,
  MatchPreviewDto,
  PlayerOverrideInputDto,
  PlayerPreviewDto,
  PlayerResolution,
  PreviewErrorCode,
  PreviewErrorDto,
  StatPreviewDto,
  TeamCandidate,
} from '../dtos/match-analysis.dto';
import { LearnedUsernameInputDto, SubmitInputDto } from '../dtos/submit-input.dto';
import { ManualSubmitInputDto } from '../dtos/manual-submit-input.dto';
import { Season } from '../entities/season.entity';
import { User } from '../entities/user.entity';
import { Team } from '../entities/team.entity';
import { Match, MatchResultSource } from '../entities/match.entity';
import { Game } from '../entities/game.entity';
import { GameStat } from '../entities/game-stat.entity';
import { SeasonPokemon } from '../entities/season-pokemon.entity';
import { ReplayFetcherService, ShowdownReplayJson } from './replay-fetcher.service';
import { ReplayParserService } from './replay-parser.service';
import { ReplayAnalysis } from '../utils/replay-parser/types';
import { toID } from '../utils/showdown-id.utils';
import { matchPokemonInPool } from '../utils/pokemon-match.utils';
import {
  findEffectiveUsernameConflict,
  getEffectiveShowdownUsername,
  resolveEffectiveShowdownUsername,
} from '../utils/team-showdown.utils';
import AppDataSource from '../config/database.config';

// ---------------------------------------------------------------------------
// Internal types used within the pipeline
// ---------------------------------------------------------------------------

interface ParsedReplay {
  url: string;
  index: number;
  json: ShowdownReplayJson;
  analysis: ReplayAnalysis;
}

interface ResolvedPlayer {
  rawShowdownName: string;
  user: User | null;
  team: Team | null;
  resolvedBy: PlayerResolution | null;
  // Only for ROSTER players: the teams a moderator may switch to.
  teamCandidates: TeamCandidate[] | null;
}

/** A roster-detection pick: the team a player's Pokémon best matched, and by how many. */
interface RosterPick {
  team: Team;
  score: number;
}

/** Accumulates a field-level preview error instead of throwing (ANLZ-10 contract). */
type PushError = (
  field: string,
  code: PreviewErrorCode,
  message: string,
  candidates?: unknown[],
) => void;

/** Draft pools for Pokémon/stat resolution: per-team, plus a lazy season-wide fallback. */
interface DraftPools {
  poolByTeamId: Map<number, SeasonPokemon[]>;
  loadSeasonPool: () => Promise<SeasonPokemon[]>;
}

/** Shape of one existing game in the 409 overwrite-conflict detail. */
interface ExistingGameSummary {
  id: number;
  gameNumber: number;
  replayLink: string;
  winningTeamId: number;
  losingTeamId: number;
  differential: number;
  stats: Array<{
    seasonPokemonId: number;
    directKills: number;
    indirectKills: number;
    deaths: number;
  }>;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

@Service()
export class MatchAnalysisService {
  constructor(
    @Inject('SeasonRepository') private seasonRepo: Repository<Season>,
    @Inject('UserRepository') private userRepo: Repository<User>,
    @Inject('TeamRepository') private teamRepo: Repository<Team>,
    @Inject('MatchRepository') private matchRepo: Repository<Match>,
    @Inject('SeasonPokemonRepository') private seasonPokemonRepo: Repository<SeasonPokemon>,
    @Inject('GameRepository') private gameRepo: Repository<Game>,
    @Inject() private fetcherService: ReplayFetcherService,
    @Inject() private parserService: ReplayParserService,
  ) {}

  /**
   * Stateless analysis pipeline — stages 1-4.
   * Stage 5 (Pokémon resolution + stat/winner computation) is implemented in 03-02.
   *
   * NEVER writes to the database (ANLZ-10).
   */
  async analyze(
    seasonId: number,
    replayUrls: string[],
    playerOverrides: PlayerOverrideInputDto[] = [],
  ): Promise<MatchPreviewDto> {
    const { errors, pushError } = this.makeErrorSink();

    // Load season (raw repo, no throw)
    const season = await this.seasonRepo.findOne({ where: { id: seasonId } });
    const numberOfGames = season?.numberOfGames ?? 3;

    // STAGE 1: Fetch and parse each replay URL
    const parsed = await this.fetchAndParse(replayUrls, errors);

    // STAGE 2: Validate set (count + player consistency)
    const canonicalPair = this.validateSet(parsed, numberOfGames, replayUrls, errors, pushError);

    // Derive the two canonical player names from the first successful replay
    const twoPlayerNames: [string, string] = canonicalPair ?? ['', ''];

    // STAGE 3 & 4: Resolve players to users/teams, then look up the match
    const { players, matchPreview } = await this.resolvePlayersAndMatch(
      seasonId,
      twoPlayerNames,
      parsed,
      errors,
      pushError,
      playerOverrides,
    );

    // Build the result DTO
    const preview = new MatchPreviewDto();
    preview.seasonId = seasonId;
    preview.replayUrls = replayUrls;
    preview.matchId = matchPreview.matchId;
    preview.weekId = matchPreview.weekId;
    preview.weekName = matchPreview.weekName;
    preview.players = players;
    preview.errors = errors;

    // STAGE 5: Pokémon resolution + stat mapping + per-game winners + match winner
    await this.resolveStats(seasonId, parsed, players, preview, errors, pushError);

    return preview;
  }

  // ---------------------------------------------------------------------------
  // analyzeGame() — single-replay preview for the manual-entry flow
  // ---------------------------------------------------------------------------

  /**
   * A narrower analyze(): the target match is already known, so instead of
   * resolving the match from scratch across N replays this fetches/parses ONE
   * replay and resolves its two players against that match's two teams (via each
   * team's effective Showdown username, roster detection, or a playerOverrides
   * pick). Reuses the same
   * fetch/parse, player-resolution, and Pokémon/stat-resolution stages.
   *
   * League scope + match existence are thrown (403/404) — those are not
   * moderator-correctable. Everything else accumulates in errors[] and NEVER
   * writes to the database, same preview-only contract as analyze() (ANLZ-10).
   */
  async analyzeGame(leagueId: number, dto: AnalyzeGameInputDto): Promise<GameAnalysisPreviewDto> {
    const { errors, pushError } = this.makeErrorSink();

    const { match, season } = await this.loadLeagueScopedMatch(leagueId, dto.matchId, {
      teams: { user: true },
      week: true,
    });

    const preview = new GameAnalysisPreviewDto();
    preview.matchId = match.id;
    preview.replayUrl = dto.replayUrl;
    preview.players = [];
    preview.game = null;
    preview.errors = errors;

    // STAGE 1: fetch + parse the single replay. On failure the reason is already
    // in errors[] and there is nothing left to resolve.
    const parsed = await this.fetchAndParse([dto.replayUrl], errors);
    if (parsed.length === 0) {
      return preview;
    }

    // STAGE 3: resolve the replay's two players against the match's two teams only
    const matchTeams = match.teams ?? [];
    const playerNames = parsed[0].analysis.playerNames;
    const twoPlayerNames: [string, string] = [playerNames[0] ?? '', playerNames[1] ?? ''];

    const resolved = await this.resolvePlayers(
      season.id,
      twoPlayerNames,
      matchTeams,
      parsed,
      dto.playerOverrides ?? [],
      pushError,
      'this match',
    );
    preview.players = this.buildPlayerDtos(resolved, matchTeams);

    // STAGE 5: Pokémon resolution + stats + winner/differential for this one game
    const pools = await this.loadDraftPools(season.id, preview.players);
    preview.game = await this.buildGamePreview(0, parsed[0], preview.players, pools, errors, pushError);

    return preview;
  }

  // ---------------------------------------------------------------------------
  // submit() — transactional write path (SUB-01..SUB-04)
  // ---------------------------------------------------------------------------

  /**
   * Re-validates referenced IDs against the live DB (D-04/D-05), applies
   * structural sanity checks (D-06), detects duplicate replay links from two
   * sources (D-07), handles overwrite protection (D-02/D-03), and persists
   * games + game-stats + match winner/loser atomically (SUB-01).
   *
   * Throws 4xx errors directly (NOT an errors[] array like analyze()).
   * NEVER contacts Showdown (D-05).
   */
  async submit(
    leagueId: number,
    dto: SubmitInputDto,
  ): Promise<{ matchId: number; games: Array<{ id: number; gameNumber: number; replayLink: string }> }> {
    // ---- Pre-transaction re-validation (D-04) ----
    // Load the match with all relations needed for validation
    const match = await this.matchRepo.findOne({
      where: { id: dto.matchId },
      relations: { teams: true, week: true, games: true },
      // 'query' strategy avoids the teams × games Cartesian product (Neon egress). See base.service.ts.
      relationLoadStrategy: 'query',
    });

    if (!match) {
      throw new NotFoundError('Match', dto.matchId);
    }

    // Verify match belongs to the submitted seasonId via week.seasonId
    if (match.week.seasonId !== dto.seasonId) {
      throw new ValidationError(
        `Match ${dto.matchId} does not belong to season ${dto.seasonId}`,
      );
    }

    // Build set of valid teamIds from match.teams
    const validTeamIds = new Set(match.teams.map((t) => t.id));

    // Load the season to get numberOfGames for structural validation
    const season = await this.seasonRepo.findOne({ where: { id: dto.seasonId } });
    if (!season) {
      throw new NotFoundError('Season', dto.seasonId);
    }

    // Cross-league authorization (CR-01): the route's :leagueId authorizes the
    // caller as a moderator of that league only. The season must belong to it,
    // otherwise a league-A moderator could write to a league-B match by passing
    // a league-B seasonId in the body (threat T-04-07).
    if (season.leagueId !== leagueId) {
      throw new ForbiddenError(
        `Season ${dto.seasonId} does not belong to league ${leagueId}`,
      );
    }

    const numberOfGames = season.numberOfGames ?? 3;

    // Load all seasonPokemon ids for this season
    const seasonPokemons = await this.seasonPokemonRepo.find({
      where: { seasonId: dto.seasonId },
      select: ['id'],
    });
    const validSeasonPokemonIds = new Set(seasonPokemons.map((sp) => sp.id));

    // Re-validate per-game teamIds and per-stat seasonPokemonIds
    for (let i = 0; i < dto.games.length; i++) {
      const game = dto.games[i];

      if (!validTeamIds.has(game.winningTeamId)) {
        throw new ValidationError(
          `games[${i}].winningTeamId ${game.winningTeamId} is not a participant team in match ${dto.matchId}`,
        );
      }
      if (!validTeamIds.has(game.losingTeamId)) {
        throw new ValidationError(
          `games[${i}].losingTeamId ${game.losingTeamId} is not a participant team in match ${dto.matchId}`,
        );
      }

      for (let j = 0; j < game.stats.length; j++) {
        const stat = game.stats[j];
        if (!validSeasonPokemonIds.has(stat.seasonPokemonId)) {
          throw new NotFoundError('SeasonPokemon', stat.seasonPokemonId);
        }
      }
    }

    // ---- Structural sanity checks (D-06) ----
    for (let i = 0; i < dto.games.length; i++) {
      const game = dto.games[i];

      if (game.winningTeamId === game.losingTeamId) {
        throw new ValidationError(
          `games[${i}]: winningTeamId and losingTeamId must be distinct`,
        );
      }
      if (game.differential < 0) {
        throw new ValidationError(
          `games[${i}]: differential must be >= 0`,
        );
      }
      if (game.gameNumber < 1 || game.gameNumber > numberOfGames) {
        throw new ValidationError(
          `games[${i}]: gameNumber ${game.gameNumber} is out of range 1..${numberOfGames}`,
        );
      }
    }

    // Compute overall match winner/loser from submitted game results
    const matchWinnerTeamId = this.computeStrictMajorityWinner(dto.games);
    let matchLoserTeamId: number | null = null;

    // Validate match winner/loser are among the match's teams
    if (matchWinnerTeamId === null || !validTeamIds.has(matchWinnerTeamId)) {
      throw new ValidationError(
        `Computed match winner is not one of the match participant teams`,
      );
    }

    // The loser is the other team
    for (const teamId of validTeamIds) {
      if (teamId !== matchWinnerTeamId) {
        matchLoserTeamId = teamId;
        break;
      }
    }

    if (matchLoserTeamId === null || !validTeamIds.has(matchLoserTeamId)) {
      throw new ValidationError(
        `Computed match loser is not one of the match participant teams`,
      );
    }

    // ---- Within-set duplicate-link pre-check (D-07) ----
    const seenLinks = new Set<string>();
    const duplicateLinks: string[] = [];
    for (const game of dto.games) {
      if (seenLinks.has(game.replayLink)) {
        duplicateLinks.push(game.replayLink);
      }
      seenLinks.add(game.replayLink);
    }

    if (duplicateLinks.length > 0) {
      throw new StructuredConflictError('Duplicate replay link in submission', {
        duplicateLinks,
      });
    }

    // ---- Overwrite handling (D-02/D-03) ----
    const existingGames = await this.assertOverwriteAllowed(match, dto.confirmOverwrite);

    // ---- Transactional write (SUB-01) ----
    const createdGames = await AppDataSource.transaction(async (manager) => {
      const gameRepo = manager.getRepository(Game);
      const gameStatRepo = manager.getRepository(GameStat);
      const matchRepo = manager.getRepository(Match);

      // Overwrite: delete existing stats then games then reset match result (D-03)
      if (existingGames.length > 0 && dto.confirmOverwrite === true) {
        const existingGameIds = existingGames.map((g) => g.id);
        await gameStatRepo.delete({ gameId: In(existingGameIds) });
        await gameRepo.delete({ matchId: dto.matchId });
        // Reset match winner/loser
        await matchRepo.update(dto.matchId, {
          winningTeamId: null as any,
          losingTeamId: null as any,
        });
      }

      // Write new games and their stats
      const savedGames: Game[] = [];

      for (const gameDto of dto.games) {
        const newGame = gameRepo.create({
          matchId: dto.matchId,
          winningTeamId: gameDto.winningTeamId,
          losingTeamId: gameDto.losingTeamId,
          differential: gameDto.differential,
          replayLink: gameDto.replayLink,
          gameNumber: gameDto.gameNumber,
        });

        let savedGame: Game;
        try {
          savedGame = await gameRepo.save(newGame);
        } catch (err: any) {
          const isUniqueViolation =
            err?.code === '23505' ||
            (typeof err?.message === 'string' &&
              err.message.toLowerCase().includes('duplicate'));
          if (isUniqueViolation) {
            throw new StructuredConflictError('Duplicate replay link', {
              duplicateLinks: [gameDto.replayLink],
            });
          }
          throw err;
        }

        // Write game stats for this game
        for (const statDto of gameDto.stats) {
          const newStat = gameStatRepo.create({
            gameId: savedGame.id,
            seasonPokemonId: statDto.seasonPokemonId,
            directKills: statDto.directKills,
            indirectKills: statDto.indirectKills,
            deaths: statDto.deaths,
          });
          await gameStatRepo.save(newStat);
        }

        savedGames.push(savedGame);
      }

      // Set match winner/loser + record that this result came from replays, so
      // correcting a MANUAL/FORFEIT result back to a replay one clears the badge.
      await matchRepo.update(dto.matchId, {
        winningTeamId: matchWinnerTeamId!,
        losingTeamId: matchLoserTeamId!,
        resultSource: MatchResultSource.REPLAY,
      });

      await this.applyLearnedUsernames(manager, dto.learnedUsernames, validTeamIds, dto.seasonId);

      return savedGames;
    });

    return {
      matchId: dto.matchId,
      games: createdGames.map((g) => ({
        id: g.id,
        gameNumber: g.gameNumber,
        replayLink: g.replayLink,
      })),
    };
  }

  // ---------------------------------------------------------------------------
  // submitManual() — manual / forfeit write path (no replay required)
  // ---------------------------------------------------------------------------

  /**
   * Records a match result a moderator entered by hand, for matches that were
   * played without a saved replay or decided by forfeit. Produces real
   * Game/GameStat rows so standings read exactly as they do for replay results.
   *
   * Differs from submit() in three ways: the match winner/loser is stated
   * explicitly (a FORFEIT can have zero games), replayLink and stats are optional
   * per game, and gameNumber is assigned from array order rather than supplied.
   *
   * Throws 4xx errors directly. NEVER contacts Showdown.
   */
  async submitManual(
    leagueId: number,
    dto: ManualSubmitInputDto,
  ): Promise<{
    matchId: number;
    resultSource: MatchResultSource;
    winningTeamId: number;
    losingTeamId: number;
    games: Array<{ id: number; gameNumber: number; replayLink: string }>;
  }> {
    const isForfeit = dto.resultSource === MatchResultSource.FORFEIT;

    // ---- Load + league-scope the target match (CR-01: the route's :leagueId
    // only authorizes this league, so the match must resolve back to it) ----
    const { match, season } = await this.loadLeagueScopedMatch(leagueId, dto.matchId, {
      teams: true,
      week: true,
      games: true,
    });

    const validTeamIds = new Set((match.teams ?? []).map((t) => t.id));
    if (validTeamIds.size !== 2) {
      throw new ValidationError(
        `Match ${dto.matchId} does not have two participant teams — assign both teams before recording a result`,
      );
    }

    // ---- Top-level winner/loser must be the match's two teams ----
    if (dto.winningTeamId === dto.losingTeamId) {
      throw new ValidationError('winningTeamId and losingTeamId must be distinct');
    }
    if (!validTeamIds.has(dto.winningTeamId)) {
      throw new ValidationError(
        `winningTeamId ${dto.winningTeamId} is not a participant team in match ${dto.matchId}`,
      );
    }
    if (!validTeamIds.has(dto.losingTeamId)) {
      throw new ValidationError(
        `losingTeamId ${dto.losingTeamId} is not a participant team in match ${dto.matchId}`,
      );
    }

    // ---- Game-count sanity: gameNumber is positional, so the set can't exceed
    // the season's Bo-N length (mirrors submit()'s gameNumber range check) ----
    const numberOfGames = season.numberOfGames ?? 3;
    if (dto.games.length > numberOfGames) {
      throw new ValidationError(
        `games has ${dto.games.length} entries, more than the season's ${numberOfGames} game(s) per match`,
      );
    }

    // ---- Per-game structural checks ----
    for (let i = 0; i < dto.games.length; i++) {
      const game = dto.games[i];

      if (game.winningTeamId === game.losingTeamId) {
        throw new ValidationError(`games[${i}]: winningTeamId and losingTeamId must be distinct`);
      }
      if (!validTeamIds.has(game.winningTeamId)) {
        throw new ValidationError(
          `games[${i}].winningTeamId ${game.winningTeamId} is not a participant team in match ${dto.matchId}`,
        );
      }
      if (!validTeamIds.has(game.losingTeamId)) {
        throw new ValidationError(
          `games[${i}].losingTeamId ${game.losingTeamId} is not a participant team in match ${dto.matchId}`,
        );
      }
    }

    // ---- Mode-specific result validation ----
    if (isForfeit) {
      // A forfeit is a clean sweep — mixing real played games in is the MANUAL flow's job.
      const stray = dto.games.findIndex((g) => g.winningTeamId !== dto.winningTeamId);
      if (stray !== -1) {
        throw new ValidationError(
          `games[${stray}]: a FORFEIT must be a clean sweep — every game must be won by winningTeamId ${dto.winningTeamId}. Use resultSource MANUAL to record a mix of played and forfeited games.`,
        );
      }
    } else {
      if (dto.games.length === 0) {
        throw new ValidationError('resultSource MANUAL requires at least one game');
      }
      // Same strict-majority rule as submit(): there is no way to record a tied
      // or indecisive set in this flow.
      const impliedWinner = this.computeStrictMajorityWinner(dto.games);
      if (impliedWinner === null) {
        throw new ValidationError(
          `No team has a strict majority of the ${dto.games.length} submitted game win(s) — set is not decisive`,
        );
      }
      if (impliedWinner !== dto.winningTeamId) {
        throw new ValidationError(
          `Game results imply team ${impliedWinner} won, but winningTeamId is ${dto.winningTeamId}`,
        );
      }
    }

    // ---- Re-validate stat seasonPokemonIds against the live season pool (D-04) ----
    // Skipped for forfeits, whose placeholder games are written without stats.
    if (!isForfeit) {
      const seasonPokemons = await this.seasonPokemonRepo.find({
        where: { seasonId: season.id },
        select: ['id'],
      });
      const validSeasonPokemonIds = new Set(seasonPokemons.map((sp) => sp.id));

      for (let i = 0; i < dto.games.length; i++) {
        for (const stat of dto.games[i].stats ?? []) {
          if (!validSeasonPokemonIds.has(stat.seasonPokemonId)) {
            throw new NotFoundError('SeasonPokemon', stat.seasonPokemonId);
          }
        }
      }
    }

    // ---- Within-set duplicate-link pre-check (D-07), ignoring the no-replay rows ----
    if (!isForfeit) {
      const seenLinks = new Set<string>();
      const duplicateLinks: string[] = [];
      for (const game of dto.games) {
        const link = game.replayLink;
        if (!link) continue;
        if (seenLinks.has(link)) {
          duplicateLinks.push(link);
        }
        seenLinks.add(link);
      }

      if (duplicateLinks.length > 0) {
        throw new StructuredConflictError('Duplicate replay link in submission', {
          duplicateLinks,
        });
      }
    }

    // ---- Overwrite handling (D-02/D-03) — same 409 contract as submit() ----
    const existingGames = await this.assertOverwriteAllowed(match, dto.confirmOverwrite);

    // ---- Transactional write ----
    const createdGames = await AppDataSource.transaction(async (manager) => {
      const gameRepo = manager.getRepository(Game);
      const gameStatRepo = manager.getRepository(GameStat);
      const matchRepo = manager.getRepository(Match);

      if (existingGames.length > 0) {
        const existingGameIds = existingGames.map((g) => g.id);
        await gameStatRepo.delete({ gameId: In(existingGameIds) });
        await gameRepo.delete({ matchId: dto.matchId });
      }

      const savedGames: Game[] = [];

      for (let i = 0; i < dto.games.length; i++) {
        const gameDto = dto.games[i];

        // Forfeit rows are placeholders: no replay, no stats, differential 0.
        const newGame = gameRepo.create({
          matchId: dto.matchId,
          winningTeamId: gameDto.winningTeamId,
          losingTeamId: gameDto.losingTeamId,
          differential: isForfeit ? 0 : (gameDto.differential ?? 0),
          replayLink: isForfeit ? undefined : gameDto.replayLink,
          gameNumber: i + 1,
        });

        let savedGame: Game;
        try {
          savedGame = await gameRepo.save(newGame);
        } catch (err: any) {
          const isUniqueViolation =
            err?.code === '23505' ||
            (typeof err?.message === 'string' && err.message.toLowerCase().includes('duplicate'));
          if (isUniqueViolation && gameDto.replayLink) {
            throw new StructuredConflictError('Duplicate replay link', {
              duplicateLinks: [gameDto.replayLink],
            });
          }
          throw err;
        }

        if (!isForfeit) {
          for (const statDto of gameDto.stats ?? []) {
            const newStat = gameStatRepo.create({
              gameId: savedGame.id,
              seasonPokemonId: statDto.seasonPokemonId,
              directKills: statDto.directKills,
              indirectKills: statDto.indirectKills,
              deaths: statDto.deaths,
            });
            await gameStatRepo.save(newStat);
          }
        }

        savedGames.push(savedGame);
      }

      await matchRepo.update(dto.matchId, {
        winningTeamId: dto.winningTeamId,
        losingTeamId: dto.losingTeamId,
        resultSource: dto.resultSource,
      });

      await this.applyLearnedUsernames(manager, dto.learnedUsernames, validTeamIds, season.id);

      return savedGames;
    });

    return {
      matchId: dto.matchId,
      resultSource: dto.resultSource,
      winningTeamId: dto.winningTeamId,
      losingTeamId: dto.losingTeamId,
      games: createdGames.map((g) => ({
        id: g.id,
        gameNumber: g.gameNumber,
        replayLink: g.replayLink,
      })),
    };
  }

  // ---------------------------------------------------------------------------
  // Shared helpers (used by both the replay and manual paths)
  // ---------------------------------------------------------------------------

  /**
   * Creates the accumulate-don't-throw error sink used by the preview endpoints.
   */
  private makeErrorSink(): { errors: PreviewErrorDto[]; pushError: PushError } {
    const errors: PreviewErrorDto[] = [];

    const pushError: PushError = (field, code, message, candidates): void => {
      const err = new PreviewErrorDto();
      err.field = field;
      err.code = code;
      err.message = message;
      if (candidates !== undefined) {
        err.candidates = candidates;
      }
      errors.push(err);
    };

    return { errors, pushError };
  }

  /**
   * Loads a match and proves it belongs to :leagueId via week → season → league
   * (the enforceLeagueScope pattern). A league-A moderator must not be able to
   * touch a league-B match by passing its id in the body (threat T-04-07).
   */
  private async loadLeagueScopedMatch(
    leagueId: number,
    matchId: number,
    relations: FindOptionsRelations<Match>,
  ): Promise<{ match: Match; season: Season }> {
    const match = await this.matchRepo.findOne({
      where: { id: matchId },
      relations,
      // 'query' strategy avoids the teams × games Cartesian product (Neon egress).
      relationLoadStrategy: 'query',
    });

    if (!match) {
      throw new NotFoundError('Match', matchId);
    }

    const season = await this.seasonRepo.findOne({ where: { id: match.week.seasonId } });
    if (!season) {
      throw new NotFoundError('Season', match.week.seasonId);
    }

    if (season.leagueId !== leagueId) {
      throw new ForbiddenError(`Match ${matchId} does not belong to league ${leagueId}`);
    }

    return { match, season };
  }

  /**
   * Saves replay names the preview proposed (learnUsername) as team Showdown
   * usernames, inside the caller's submit transaction. Each entry is written only
   * when the team is in the match, has no username of its own, has no owner with
   * a username, and no other season team already uses that name. Anything else is
   * skipped silently — this never throws and never overwrites, so the match result
   * always saves.
   */
  private async applyLearnedUsernames(
    manager: EntityManager,
    entries: LearnedUsernameInputDto[] | undefined,
    validTeamIds: Set<number>,
    seasonId: number,
  ): Promise<void> {
    if (!entries?.length) return;

    const teamRepo = manager.getRepository(Team);
    const seasonTeams = await teamRepo.find({ where: { seasonId }, relations: { user: true } });

    for (const entry of entries) {
      const name = entry.showdownUsername?.trim();
      if (!name || !validTeamIds.has(entry.teamId)) continue;

      const team = seasonTeams.find((t) => t.id === entry.teamId);
      if (!team || team.showdownUsername?.trim() || team.user?.showdownUsername?.trim()) continue;
      if (findEffectiveUsernameConflict(seasonTeams, name, team.id)) continue;

      await teamRepo.update(team.id, { showdownUsername: name });
      // Keep the in-memory roster current so a later entry sees this write.
      team.showdownUsername = name;
    }
  }

  /**
   * A team wins the set only with STRICTLY MORE THAN HALF of the game wins.
   * Returns null for a tied/indecisive set.
   */
  private computeStrictMajorityWinner(games: Array<{ winningTeamId: number }>): number | null {
    const gameWins = new Map<number, number>();
    for (const game of games) {
      gameWins.set(game.winningTeamId, (gameWins.get(game.winningTeamId) ?? 0) + 1);
    }

    const majority = games.length / 2;
    for (const [teamId, wins] of gameWins.entries()) {
      if (wins > majority) {
        return teamId;
      }
    }

    return null;
  }

  /**
   * Overwrite protection (D-02/D-03), keyed off the presence of Game rows rather
   * than match.winningTeamId. Returns the existing games (empty when there are
   * none) so the caller's transaction can delete them; throws a structured 409
   * carrying their full contents when confirmOverwrite wasn't set.
   */
  private async assertOverwriteAllowed(match: Match, confirmOverwrite: boolean): Promise<Game[]> {
    const existingGames = match.games ?? [];

    if (existingGames.length === 0 || confirmOverwrite === true) {
      return existingGames;
    }

    const existingGameIds = existingGames.map((g) => g.id);
    const existingGameStats = await this.gameRepo
      .createQueryBuilder('game')
      .leftJoinAndSelect('game.gameStats', 'gameStat')
      .where('game.id IN (:...ids)', { ids: existingGameIds })
      .getMany();

    const existingGamesSummary: ExistingGameSummary[] = existingGameStats.map((g) => ({
      id: g.id,
      gameNumber: g.gameNumber,
      replayLink: g.replayLink,
      winningTeamId: g.winningTeamId,
      losingTeamId: g.losingTeamId,
      differential: g.differential,
      stats: (g.gameStats ?? []).map((gs) => ({
        seasonPokemonId: gs.seasonPokemonId,
        directKills: gs.directKills,
        indirectKills: gs.indirectKills,
        deaths: gs.deaths,
      })),
    }));

    throw new StructuredConflictError('Match already has results — confirm overwrite', {
      existingGames: existingGamesSummary,
    });
  }

  // ---------------------------------------------------------------------------
  // Stage 1: fetch and parse
  // ---------------------------------------------------------------------------

  private async fetchAndParse(
    replayUrls: string[],
    errors: PreviewErrorDto[],
  ): Promise<ParsedReplay[]> {
    const seenUrls = new Set<string>();
    const results: ParsedReplay[] = [];

    for (let i = 0; i < replayUrls.length; i++) {
      const url = replayUrls[i];

      // Duplicate detection (ERR-07)
      if (seenUrls.has(url)) {
        const err = new PreviewErrorDto();
        err.field = `replays[${i}]`;
        err.code = PreviewErrorCode.REPLAY_DUPLICATE;
        err.message = `Duplicate replay URL: ${url}`;
        errors.push(err);
        continue;
      }
      seenUrls.add(url);

      try {
        const json = await this.fetcherService.fetchReplay(url);
        const analysis = await this.parserService.parse(json.id, json.log);
        results.push({ url, index: i, json, analysis });
      } catch (err) {
        const code = this.mapFetchError(err);
        const message = err instanceof Error ? err.message : String(err);
        const errorDto = new PreviewErrorDto();
        errorDto.field = `replays[${i}]`;
        errorDto.code = code;
        errorDto.message = message;
        errors.push(errorDto);
      }
    }

    return results;
  }

  private mapFetchError(err: unknown): PreviewErrorCode {
    if (err instanceof ReplayNotFoundError) return PreviewErrorCode.REPLAY_NOT_FOUND;
    if (err instanceof ReplayPrivateError) return PreviewErrorCode.REPLAY_PRIVATE;
    if (err instanceof ReplayTimeoutError) return PreviewErrorCode.REPLAY_TIMEOUT;
    if (err instanceof ReplayUpstreamError) return PreviewErrorCode.REPLAY_UPSTREAM;
    if (err instanceof ReplayParseError) return PreviewErrorCode.REPLAY_PARSE;
    if (err instanceof ValidationError) return PreviewErrorCode.REPLAY_NOT_FOUND;
    return PreviewErrorCode.REPLAY_UPSTREAM;
  }

  // ---------------------------------------------------------------------------
  // Stage 2: set validation (count + player consistency)
  // ---------------------------------------------------------------------------

  private validateSet(
    parsed: ParsedReplay[],
    numberOfGames: number,
    replayUrls: string[],
    errors: PreviewErrorDto[],
    pushError: PushError,
  ): [string, string] | null {
    const parsedCount = parsed.length;
    const minCount = Math.ceil(numberOfGames / 2);
    const maxCount = numberOfGames;

    // Count validation (ANLZ-01)
    if (parsedCount < minCount || parsedCount > maxCount) {
      pushError(
        'set',
        PreviewErrorCode.COUNT_OUT_OF_RANGE,
        `Expected ${minCount}–${maxCount} replays for a Bo${numberOfGames}, got ${parsedCount} valid replay(s).`,
      );
    }

    if (parsed.length === 0) {
      return null;
    }

    // Player consistency (ERR-06): all replays must have the same unordered pair of players
    const canonical = this.normalizedPair(parsed[0].analysis.playerNames);
    let consistent = true;

    for (let i = 1; i < parsed.length; i++) {
      const pair = this.normalizedPair(parsed[i].analysis.playerNames);
      if (pair[0] !== canonical[0] || pair[1] !== canonical[1]) {
        consistent = false;
        break;
      }
    }

    if (!consistent) {
      pushError(
        'set',
        PreviewErrorCode.PLAYERS_INCONSISTENT,
        'Player names differ across replays in this set.',
      );
    }

    return [parsed[0].analysis.playerNames[0], parsed[0].analysis.playerNames[1]];
  }

  /** Returns a sorted tuple of toID-normalized player names. */
  private normalizedPair(playerNames: string[]): [string, string] {
    const ids = playerNames.map(toID).sort() as [string, string];
    return ids;
  }

  // ---------------------------------------------------------------------------
  // Stages 3 & 4: user/team resolution + match lookup
  // ---------------------------------------------------------------------------

  private async resolvePlayersAndMatch(
    seasonId: number,
    twoPlayerNames: [string, string],
    parsed: ParsedReplay[],
    errors: PreviewErrorDto[],
    pushError: PushError,
    playerOverrides: PlayerOverrideInputDto[],
  ): Promise<{
    players: PlayerPreviewDto[];
    matchPreview: { matchId: number | null; weekId: number | null; weekName: string | null };
  }> {
    // Load season roster once: all teams for this season with their users
    const seasonTeams: Team[] = await this.teamRepo.find({
      where: { seasonId },
      relations: { user: true },
    });

    // Stage 3: resolve each player name to a team — a moderator's direct
    // override, an effective-Showdown-username match, or roster detection
    const resolved = await this.resolvePlayers(
      seasonId,
      twoPlayerNames,
      seasonTeams,
      parsed,
      playerOverrides,
      pushError,
    );

    // Stage 4: map each resolved player to their team + find the match
    const players = this.buildPlayerDtos(resolved, seasonTeams);
    const matchPreview = await this.resolveTeamsAndMatch(seasonId, resolved, players, errors, pushError);

    return { players, matchPreview };
  }

  /**
   * Resolves the replay's two players to teams in `seasonTeams`, in order:
   * 1. a moderator's playerOverrides pick (OVERRIDE);
   * 2. a team whose effective Showdown username matches the replay name
   *    (OWNER_USERNAME / TEAM_USERNAME — see team-showdown.utils.ts);
   * 3. roster detection — the player's Pokémon across every parsed replay are
   *    scored against the draft pools of the remaining teams that have no
   *    effective username (ROSTER).
   * Anything still unresolved gets a PLAYER_UNRESOLVED error with candidates.
   *
   * Read-only, like the rest of the preview pipeline (ANLZ-10).
   */
  private async resolvePlayers(
    seasonId: number,
    twoPlayerNames: [string, string],
    seasonTeams: Team[],
    parsed: ParsedReplay[],
    playerOverrides: PlayerOverrideInputDto[],
    pushError: PushError,
    // What `seasonTeams` is scoped to, for the override error message — the whole
    // season roster for analyze(), just the two match teams for analyzeGame().
    scopeLabel: string = 'this season',
  ): Promise<ResolvedPlayer[]> {
    const usedTeamIds = new Set<number>();
    const resolved: ResolvedPlayer[] = twoPlayerNames.map((rawName) => ({
      rawShowdownName: rawName,
      user: null,
      team: null,
      resolvedBy: null,
      teamCandidates: null,
    }));
    // Players whose override was rejected already carry an error; they are not
    // retried by username or roster — the moderator's pick was explicit.
    const settled = new Set<number>();

    const assign = (i: number, team: Team, resolvedBy: PlayerResolution): void => {
      usedTeamIds.add(team.id);
      resolved[i].team = team;
      resolved[i].user = team.user ?? null;
      resolved[i].resolvedBy = resolvedBy;
      settled.add(i);
    };

    const buildTeamCandidates = (excludeTeamIds: Set<number>): TeamCandidate[] =>
      seasonTeams.filter((t) => !excludeTeamIds.has(t.id)).map((t) => this.toTeamCandidate(t));

    // Step 1: overrides
    for (let i = 0; i < 2; i++) {
      const override = playerOverrides.find((o) => o.playerIndex === i);
      if (!override) continue;

      const team = seasonTeams.find((t) => t.id === override.teamId);

      if (!team) {
        pushError(
          `players[${i}].user`,
          PreviewErrorCode.PLAYER_UNRESOLVED,
          `Selected team ${override.teamId} does not belong to ${scopeLabel}.`,
          buildTeamCandidates(usedTeamIds),
        );
        settled.add(i);
        continue;
      }

      if (usedTeamIds.has(team.id)) {
        pushError(
          `players[${i}].user`,
          PreviewErrorCode.PLAYER_UNRESOLVED,
          `Team "${team.name}" is already assigned to the other player in this match.`,
          buildTeamCandidates(usedTeamIds),
        );
        settled.add(i);
        continue;
      }

      assign(i, team, PlayerResolution.OVERRIDE);
    }

    // Step 2: effective-username match
    for (let i = 0; i < 2; i++) {
      if (settled.has(i)) continue;
      const normalizedName = toID(twoPlayerNames[i]);
      if (!normalizedName) continue;

      const hits = seasonTeams
        .filter((team) => !usedTeamIds.has(team.id))
        .map((team) => ({ team, effective: resolveEffectiveShowdownUsername(team) }))
        .filter(({ effective }) => effective && toID(effective.name) === normalizedName);

      if (hits.length > 1) {
        // Writes enforce per-season uniqueness, but data that predates it can still
        // collide. Never guess between them — let the moderator pick.
        pushError(
          `players[${i}].user`,
          PreviewErrorCode.PLAYER_UNRESOLVED,
          `Showdown username "${twoPlayerNames[i]}" matches more than one team in ${scopeLabel}: ${hits
            .map(({ team }) => `"${team.name}"`)
            .join(', ')}. Pick the right team.`,
          hits.map(({ team }) => this.toTeamCandidate(team)),
        );
        settled.add(i);
        continue;
      }

      if (hits.length === 1) {
        const { team, effective } = hits[0];
        assign(
          i,
          team,
          effective!.source === 'OWNER'
            ? PlayerResolution.OWNER_USERNAME
            : PlayerResolution.TEAM_USERNAME,
        );
      }
    }

    // Step 3: roster detection for whoever is left
    const pending = [0, 1].filter((i) => !settled.has(i));
    if (pending.length > 0) {
      const picks = await this.detectByRoster(
        seasonId,
        pending.map((i) => twoPlayerNames[i]),
        seasonTeams.filter(
          (t) => !usedTeamIds.has(t.id) && getEffectiveShowdownUsername(t) === null,
        ),
        parsed,
      );
      pending.forEach((i, k) => {
        const pick = picks[k];
        if (pick) assign(i, pick.team, PlayerResolution.ROSTER);
      });
    }

    // ROSTER players may switch to any in-scope team except the other player's.
    for (let i = 0; i < 2; i++) {
      if (resolved[i].resolvedBy !== PlayerResolution.ROSTER) continue;
      const otherTeamId = resolved[1 - i].team?.id;
      resolved[i].teamCandidates = buildTeamCandidates(
        new Set(otherTeamId !== undefined ? [otherTeamId] : []),
      );
    }

    // Step 4: anything not settled is unresolved. Candidates: every remaining
    // roster team (owned or unassigned), so a moderator can resolve the player
    // directly to a team — including teams with no assigned coach.
    for (let i = 0; i < 2; i++) {
      if (settled.has(i)) continue;
      pushError(
        `players[${i}].user`,
        PreviewErrorCode.PLAYER_UNRESOLVED,
        `No roster team found with a Showdown username matching "${twoPlayerNames[i]}", and no team's draft pool matched this player's Pokémon.`,
        buildTeamCandidates(usedTeamIds),
      );
    }

    return resolved;
  }

  private toTeamCandidate(t: Team): TeamCandidate {
    return {
      teamId: t.id,
      teamName: t.name,
      userId: t.user?.id ?? null,
      userDisplayName: t.user
        ? [t.user.firstName, t.user.lastName].filter(Boolean).join(' ') || t.user.showdownUsername
        : null,
    };
  }

  /**
   * Roster detection: scores each player's distinct Pokémon (kills ∪ deaths
   * across every parsed replay) against each candidate team's draft pool using
   * the forme-tolerant matcher. A team is picked only when its score is strictly
   * the best AND covers more than half of the player's Pokémon. When both players
   * best-match the same team, the strictly higher score keeps it and the other
   * re-scores without it; equal scores assign neither.
   *
   * Returns one pick (or null) per entry of `playerNames`.
   */
  private async detectByRoster(
    seasonId: number,
    playerNames: string[],
    candidateTeams: Team[],
    parsed: ParsedReplay[],
  ): Promise<(RosterPick | null)[]> {
    const none = playerNames.map(() => null);
    if (candidateTeams.length === 0) return none;

    const pokemonByPlayer = playerNames.map((name) => this.collectPlayerPokemon(parsed, name));
    if (pokemonByPlayer.every((list) => list.length === 0)) return none;

    const poolByTeamId = await this.loadCandidatePools(
      seasonId,
      candidateTeams.map((t) => t.id),
    );

    const pickFor = (k: number, excludeTeamId?: number): RosterPick | null => {
      const pokemon = pokemonByPlayer[k];
      const scored = candidateTeams
        .filter((t) => t.id !== excludeTeamId)
        .map((team) => {
          const pool = poolByTeamId.get(team.id) ?? [];
          const score = pokemon.filter(
            (name) => matchPokemonInPool(name, pool, (sp) => sp.pokemon.name).kind !== 'none',
          ).length;
          return { team, score };
        })
        .sort((a, b) => b.score - a.score);

      const [best, runnerUp] = scored;
      if (!best) return null;
      if (runnerUp && runnerUp.score === best.score) return null;
      if (best.score * 2 <= pokemon.length) return null;
      return best;
    };

    const picks = playerNames.map((_, k) => pickFor(k));

    if (picks.length === 2 && picks[0] && picks[1] && picks[0].team.id === picks[1].team.id) {
      if (picks[0].score === picks[1].score) return none;
      const winner = picks[0].score > picks[1].score ? 0 : 1;
      const loser = 1 - winner;
      picks[loser] = pickFor(loser, picks[winner]!.team.id);
    }

    return picks;
  }

  /** Distinct Pokémon a player brought (kills ∪ deaths keys) across every parsed replay. */
  private collectPlayerPokemon(parsed: ParsedReplay[], playerName: string): string[] {
    const key = toID(playerName);
    const names = new Set<string>();
    if (!key) return [];
    for (const replay of parsed) {
      for (const [rawPlayer, stats] of Object.entries(replay.analysis.players)) {
        if (toID(rawPlayer) !== key) continue;
        Object.keys(stats.kills).forEach((n) => names.add(n));
        Object.keys(stats.deaths).forEach((n) => names.add(n));
      }
    }
    return [...names];
  }

  /** Loads every candidate team's draft pool in ONE query, grouped by teamId. */
  private async loadCandidatePools(
    seasonId: number,
    teamIds: number[],
  ): Promise<Map<number, SeasonPokemon[]>> {
    const poolByTeamId = new Map<number, SeasonPokemon[]>();
    const wanted = new Set(teamIds);
    const pool = await this.seasonPokemonRepo.find({
      where: { seasonId, seasonPokemonTeams: { teamId: In(teamIds) } },
      relations: { pokemon: true, seasonPokemonTeams: true },
      // 'query' strategy, as for every draft-pool load here (Neon egress).
      relationLoadStrategy: 'query',
    });
    for (const sp of pool ?? []) {
      for (const spt of sp.seasonPokemonTeams ?? []) {
        if (!wanted.has(spt.teamId)) continue;
        if (!poolByTeamId.has(spt.teamId)) poolByTeamId.set(spt.teamId, []);
        poolByTeamId.get(spt.teamId)!.push(sp);
      }
    }
    return poolByTeamId;
  }

  private buildPlayerDtos(resolved: ResolvedPlayer[], seasonTeams: Team[]): PlayerPreviewDto[] {
    return resolved.map((r) => {
      const dto = new PlayerPreviewDto();
      dto.rawShowdownName = r.rawShowdownName;
      dto.userId = r.user?.id ?? null;
      dto.userDisplayName =
        r.user ? [r.user.firstName, r.user.lastName].filter(Boolean).join(' ') || null : null;
      dto.teamId = r.team?.id ?? null;
      dto.teamName = r.team?.name ?? null;
      dto.resolvedBy = r.resolvedBy;
      dto.teamCandidates = r.teamCandidates;
      // A team picked by roster or by hand learns the replay name on submit —
      // but only when it has no effective username to begin with.
      const learns =
        (r.resolvedBy === PlayerResolution.ROSTER || r.resolvedBy === PlayerResolution.OVERRIDE) &&
        r.team !== null &&
        getEffectiveShowdownUsername(r.team) === null &&
        toID(r.rawShowdownName) !== '';
      dto.learnUsername = learns ? r.rawShowdownName : null;
      return dto;
    });
  }

  private async resolveTeamsAndMatch(
    seasonId: number,
    resolved: ResolvedPlayer[],
    players: PlayerPreviewDto[],
    errors: PreviewErrorDto[],
    pushError: PushError,
  ): Promise<{ matchId: number | null; weekId: number | null; weekName: string | null }> {
    const teamA = resolved[0].team;
    const teamB = resolved[1].team;

    // If either player's team is unresolved we cannot look up the match
    if (!teamA || !teamB) {
      // Only emit MATCH_BLOCKED when BOTH are unresolved (single error, no MATCH_NOT_FOUND)
      if (!teamA && !teamB) {
        pushError('match', PreviewErrorCode.MATCH_BLOCKED, 'Cannot look up match — neither player resolved to a roster team.');
      }
      // If only one is unresolved, we still can't query — emit MATCH_BLOCKED as well
      // (spec says "unresolved players emit MATCH_BLOCKED")
      else {
        pushError('match', PreviewErrorCode.MATCH_BLOCKED, 'Cannot look up match — one or more players could not be resolved to a roster team.');
      }
      return { matchId: null, weekId: null, weekName: null };
    }

    // Load all matches in the season, then filter in-memory for both team ids (RESEARCH Pattern 5)
    const allSeasonMatches: Match[] = await this.matchRepo.find({
      where: { week: { seasonId } },
      relations: { teams: true, week: true, games: true },
      // 'query' strategy avoids the teams × games Cartesian product across all matches (Neon egress).
      relationLoadStrategy: 'query',
    });

    const teamAId = teamA.id;
    const teamBId = teamB.id;

    const matching = allSeasonMatches.filter(
      (m) => m.teams.some((t) => t.id === teamAId) && m.teams.some((t) => t.id === teamBId),
    );

    if (matching.length === 0) {
      pushError('match', PreviewErrorCode.MATCH_NOT_FOUND, `No scheduled match found between ${players[0].teamName} and ${players[1].teamName} in this season.`);
      return { matchId: null, weekId: null, weekName: null };
    }

    if (matching.length === 1) {
      const m = matching[0];
      return { matchId: m.id, weekId: m.weekId, weekName: m.week?.name ?? null };
    }

    // 2+ matches — ambiguous
    const candidates = matching.map((m) => ({
      matchId: m.id,
      weekName: m.week?.name ?? null,
      hasGames: (m.games?.length ?? 0) > 0,
    }));
    pushError(
      'match',
      PreviewErrorCode.MATCH_AMBIGUOUS,
      `Found ${matching.length} matches between these teams — please identify the correct one.`,
      candidates,
    );
    return { matchId: null, weekId: null, weekName: null };
  }

  // ---------------------------------------------------------------------------
  // Stage 5: Pokémon resolution + stat mapping + per-game winners + match winner
  // ---------------------------------------------------------------------------

  /**
   * Stage 5 entry point. Bulk-loads each team's draft pool once, builds a
   * GamePreviewDto per parsed replay, then derives match winner/loser/decisiveness.
   *
   * NEVER writes to the database (ANLZ-10).
   */
  private async resolveStats(
    seasonId: number,
    parsed: ParsedReplay[],
    players: PlayerPreviewDto[],
    preview: MatchPreviewDto,
    errors: PreviewErrorDto[],
    pushError: PushError,
  ): Promise<void> {
    const pools = await this.loadDraftPools(seasonId, players);

    // Process each parsed replay in submission order (1-indexed gameNumber)
    const games: GamePreviewDto[] = [];
    const gameWins = new Map<number, number>(); // teamId → win count

    for (let i = 0; i < parsed.length; i++) {
      const gameDto = await this.buildGamePreview(i, parsed[i], players, pools, errors, pushError);

      // Track game win for match winner computation
      if (gameDto.winnerTeamId !== null) {
        gameWins.set(gameDto.winnerTeamId, (gameWins.get(gameDto.winnerTeamId) ?? 0) + 1);
      }

      games.push(gameDto);
    }

    preview.games = games;

    // Match winner/loser/decisiveness
    this.computeMatchResult(games, gameWins, preview, errors, pushError);
  }

  /**
   * Bulk-loads each resolved team's draft pool ONCE (Pitfall 2 — avoid N+1), plus
   * a lazily-loaded full-season pool used as the candidate fallback when a
   * player's team is unresolved. The season pool is never fetched when every
   * player resolved to a team.
   */
  private async loadDraftPools(
    seasonId: number,
    players: PlayerPreviewDto[],
  ): Promise<DraftPools> {
    const poolByTeamId = new Map<number, SeasonPokemon[]>();
    for (const p of players) {
      if (p.teamId !== null && !poolByTeamId.has(p.teamId)) {
        const pool = await this.seasonPokemonRepo.find({
          where: { seasonId, seasonPokemonTeams: { teamId: p.teamId } },
          relations: { pokemon: true, seasonPokemonTeams: true },
          relationLoadStrategy: 'query',
        });
        poolByTeamId.set(p.teamId, pool);
      }
    }

    let seasonPool: SeasonPokemon[] | null = null;
    const loadSeasonPool = async (): Promise<SeasonPokemon[]> => {
      if (seasonPool === null) {
        seasonPool =
          (await this.seasonPokemonRepo.find({
            where: { seasonId },
            relations: { pokemon: true, seasonPokemonTeams: true },
            relationLoadStrategy: 'query',
          })) ?? [];
      }
      return seasonPool;
    };

    return { poolByTeamId, loadSeasonPool };
  }

  /**
   * Builds one game's preview from a parsed replay: per-Pokémon stats resolved
   * against each player's draft pool, plus the game's winner/loser/differential.
   * Shared by the full-set analyze() pipeline and the single-replay analyzeGame().
   */
  private async buildGamePreview(
    gameIndex: number,
    parsed: ParsedReplay,
    players: PlayerPreviewDto[],
    pools: DraftPools,
    errors: PreviewErrorDto[],
    pushError: PushError,
  ): Promise<GamePreviewDto> {
    // Build player-name → PlayerPreviewDto lookup (keyed by toID of raw showdown
    // name) so we can map parser player names → team IDs.
    const playerByIdKey = new Map<string, PlayerPreviewDto>();
    for (const p of players) {
      playerByIdKey.set(toID(p.rawShowdownName), p);
    }

    const { url, analysis } = parsed;
    const gameDto = new GamePreviewDto();
    gameDto.gameNumber = gameIndex + 1;
    gameDto.replayUrl = url;
    gameDto.stats = [];

    // Build stats for each player in this replay
    for (const [rawPlayerName, playerStats] of Object.entries(analysis.players)) {
      const playerIdKey = toID(rawPlayerName);
      const playerDto = playerByIdKey.get(playerIdKey);
      const teamId = playerDto?.teamId ?? null;
      const teamPool = teamId !== null ? (pools.poolByTeamId.get(teamId) ?? []) : [];

      // Collect all Pokémon names from kills + deaths for this player
      const allPokemonNames = new Set([
        ...Object.keys(playerStats.kills),
        ...Object.keys(playerStats.deaths),
      ]);

      for (const rawPokeName of allPokemonNames) {
        const statDto = new StatPreviewDto();
        statDto.rawName = rawPokeName;
        statDto.teamId = teamId;
        statDto.directKills = playerStats.kills[rawPokeName]?.direct ?? 0;
        statDto.indirectKills = playerStats.kills[rawPokeName]?.passive ?? 0;
        statDto.deaths = playerStats.deaths[rawPokeName] ?? 0;

        // Exact name first, then a hyphen-boundary forme prefix (Palafin ↔ Palafin-Hero)
        const poolMatch = matchPokemonInPool(rawPokeName, teamPool, (sp) => sp.pokemon.name);

        if (poolMatch.kind === 'resolved') {
          statDto.seasonPokemonId = poolMatch.match.id;
          statDto.name = poolMatch.match.pokemon.name;
        } else if (poolMatch.kind === 'ambiguous') {
          // Ambiguous — 2+ pool entries match this name
          const poolMatches = poolMatch.matches;
          statDto.seasonPokemonId = null;
          statDto.name = null;
          const candidates = poolMatches.map((sp) => ({
            seasonPokemonId: sp.id,
            name: sp.pokemon.name,
          }));
          pushError(
            `games[${gameIndex}].stats`,
            PreviewErrorCode.POKEMON_AMBIGUOUS,
            `Pokémon "${rawPokeName}" matches ${poolMatches.length} entries in the draft pool — cannot resolve uniquely.`,
            candidates,
          );
        } else {
          // Not found — emit with team pool candidates, or the full season pool
          // when the player's team is unresolved (teamId null) so the moderator
          // still gets an actionable override list.
          statDto.seasonPokemonId = null;
          statDto.name = null;
          const candidatePool = teamId !== null ? teamPool : await pools.loadSeasonPool();
          const candidates = candidatePool.map((sp) => ({
            seasonPokemonId: sp.id,
            name: sp.pokemon.name,
          }));
          pushError(
            `games[${gameIndex}].stats`,
            PreviewErrorCode.POKEMON_NOT_FOUND,
            teamId !== null
              ? `Pokémon "${rawPokeName}" was not found in the team's draft pool.`
              : `Pokémon "${rawPokeName}" was not found in the season pool.`,
            candidates,
          );
        }

        gameDto.stats.push(statDto);
      }
    }

    // Per-game winner/loser/differential
    this.computeGameResult(gameIndex, analysis, playerByIdKey, gameDto, errors, pushError);

    return gameDto;
  }

  /**
   * Derive per-game winner, loser, and differential from the parser's
   * info.winner / info.loser fields.
   */
  private computeGameResult(
    gameIndex: number,
    analysis: ReplayAnalysis,
    playerByIdKey: Map<string, PlayerPreviewDto>,
    gameDto: GamePreviewDto,
    errors: PreviewErrorDto[],
    pushError: PushError,
  ): void {
    const rawWinner = analysis.info.winner;
    const rawLoser = analysis.info.loser;

    if (!rawWinner) {
      // GAME_INDECISIVE (Pitfall 5)
      gameDto.winnerTeamId = null;
      gameDto.loserTeamId = null;
      gameDto.differential = null;
      pushError(
        `games[${gameIndex}]`,
        PreviewErrorCode.GAME_INDECISIVE,
        `Game ${gameIndex + 1} has no declared winner — may be a forfeit or tie.`,
      );
      return;
    }

    const winnerPlayer = playerByIdKey.get(toID(rawWinner));
    const loserPlayer = playerByIdKey.get(toID(rawLoser));

    gameDto.winnerTeamId = winnerPlayer?.teamId ?? null;
    gameDto.loserTeamId = loserPlayer?.teamId ?? null;

    // Differential: winner's brought Pokémon minus winner's dead Pokémon (Pitfall 6)
    const winnerStats = analysis.players[rawWinner];
    if (winnerStats) {
      const brought = Object.keys(winnerStats.kills).length; // all Pokémon in kills map = brought
      const dead = Object.values(winnerStats.deaths).filter((d) => d >= 1).length;
      gameDto.differential = brought - dead;
    } else {
      gameDto.differential = null;
    }
  }

  /**
   * Compute overall match winner/loser from game-win counts, and set isDecisive.
   * A team wins if it has STRICTLY MORE THAN HALF of the submitted (parsed) games.
   */
  private computeMatchResult(
    games: GamePreviewDto[],
    gameWins: Map<number, number>,
    preview: MatchPreviewDto,
    errors: PreviewErrorDto[],
    pushError: PushError,
  ): void {
    const totalGames = games.length;
    const majority = totalGames / 2; // strict majority = > half

    let winnerTeamId: number | null = null;
    let loserTeamId: number | null = null;

    for (const [teamId, wins] of gameWins.entries()) {
      if (wins > majority) {
        winnerTeamId = teamId;
        break;
      }
    }

    if (winnerTeamId !== null) {
      // Find the loser: the other resolved team
      for (const [teamId] of gameWins.entries()) {
        if (teamId !== winnerTeamId) {
          loserTeamId = teamId;
          break;
        }
      }
      // If only one team in gameWins (e.g. all wins by same team, other team 0),
      // find the loser from the preview.players list
      if (loserTeamId === null) {
        const winnerIdKey = winnerTeamId;
        for (const p of preview.players) {
          if (p.teamId !== null && p.teamId !== winnerIdKey) {
            loserTeamId = p.teamId;
            break;
          }
        }
      }
      preview.matchWinnerTeamId = winnerTeamId;
      preview.matchLoserTeamId = loserTeamId;
      preview.isDecisive = true;
    } else {
      // No majority
      preview.matchWinnerTeamId = null;
      preview.matchLoserTeamId = null;
      preview.isDecisive = false;

      // Only emit SET_NOT_DECISIVE if there are any games (not just zero games)
      if (totalGames > 0) {
        pushError(
          'set',
          PreviewErrorCode.SET_NOT_DECISIVE,
          `No team has a strict majority of game wins (total games: ${totalGames}) — set is not decisive.`,
        );
      }
    }
  }
}
