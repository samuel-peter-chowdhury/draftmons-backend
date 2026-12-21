import { Expose, Type } from 'class-transformer';
import { IsArray, IsInt, IsNumber, IsOptional, IsUrl, ValidateNested } from 'class-validator';
import { BaseInputDto } from './base.dto';

// ---------------------------------------------------------------------------
// Input DTO (controller in Phase 4 will validateDto this)
// ---------------------------------------------------------------------------

// A moderator's direct team pick for an unresolved player, keyed by the
// player's index (0 or 1) in the canonical pair derived from the first
// successful replay. Lets the pipeline resolve a player straight to a team
// (including an unassigned/ownerless one) instead of via showdownUsername
// matching.
export class PlayerOverrideInputDto {
  @IsInt()
  playerIndex: number;

  @IsInt()
  teamId: number;
}

export class AnalyzeInputDto extends BaseInputDto {
  @IsNumber()
  seasonId: number;

  @IsArray()
  @IsUrl({}, { each: true })
  replayUrls: string[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PlayerOverrideInputDto)
  playerOverrides?: PlayerOverrideInputDto[];
}

// Single-replay analysis for the manual-entry flow. Unlike AnalyzeInputDto the
// target match is already known, so the pipeline resolves players against that
// match's two teams instead of the whole season roster.
export class AnalyzeGameInputDto extends BaseInputDto {
  @IsNumber()
  matchId: number;

  @IsUrl()
  replayUrl: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PlayerOverrideInputDto)
  playerOverrides?: PlayerOverrideInputDto[];
}

// ---------------------------------------------------------------------------
// Error codes — string-valued so serialized JSON carries readable codes
// ---------------------------------------------------------------------------

export enum PreviewErrorCode {
  // Stage 1: fetch/parse errors (per-replay)
  REPLAY_NOT_FOUND = 'REPLAY_NOT_FOUND',
  REPLAY_PRIVATE = 'REPLAY_PRIVATE',
  REPLAY_TIMEOUT = 'REPLAY_TIMEOUT',
  REPLAY_UPSTREAM = 'REPLAY_UPSTREAM',
  REPLAY_PARSE = 'REPLAY_PARSE',
  REPLAY_DUPLICATE = 'REPLAY_DUPLICATE',

  // Stage 2: set-level validation errors
  COUNT_OUT_OF_RANGE = 'COUNT_OUT_OF_RANGE',
  PLAYERS_INCONSISTENT = 'PLAYERS_INCONSISTENT',

  // Stage 3: player/team resolution errors
  PLAYER_UNRESOLVED = 'PLAYER_UNRESOLVED',

  // Stage 4: match lookup errors
  MATCH_NOT_FOUND = 'MATCH_NOT_FOUND',
  MATCH_AMBIGUOUS = 'MATCH_AMBIGUOUS',
  MATCH_BLOCKED = 'MATCH_BLOCKED',

  // Stage 5 (03-02): Pokémon resolution + stat/winner computation
  POKEMON_NOT_FOUND = 'POKEMON_NOT_FOUND',
  POKEMON_AMBIGUOUS = 'POKEMON_AMBIGUOUS',
  GAME_INDECISIVE = 'GAME_INDECISIVE',
  SET_NOT_DECISIVE = 'SET_NOT_DECISIVE',
}

// ---------------------------------------------------------------------------
// Error DTO — field-level, accumulated (not thrown)
// ---------------------------------------------------------------------------

export class PreviewErrorDto {
  @Expose() field: string; // e.g. 'set', 'players[0].user', 'match', 'replays[1]'
  @Expose() code: string; // PreviewErrorCode value
  @Expose() message: string;
  @Expose() candidates?: unknown[]; // shape varies by code (team/pokemon/match lists)
}

// ---------------------------------------------------------------------------
// Player preview
// ---------------------------------------------------------------------------

/** How a replay player was tied to a season team. */
export enum PlayerResolution {
  OWNER_USERNAME = 'OWNER_USERNAME', // the team owner's user.showdownUsername
  TEAM_USERNAME = 'TEAM_USERNAME', // the team's own showdownUsername (fallback)
  ROSTER = 'ROSTER', // the player's Pokémon matched this team's draft pool
  OVERRIDE = 'OVERRIDE', // a moderator's playerOverrides pick
}

/**
 * A team a moderator can pick for a player — carried as PLAYER_UNRESOLVED
 * candidates and, for ROSTER players, as `teamCandidates` to correct the guess.
 */
export class TeamCandidate {
  @Expose() teamId: number;
  @Expose() teamName: string;
  @Expose() userId: number | null;
  @Expose() userDisplayName: string | null;
}

export class PlayerPreviewDto {
  @Expose() rawShowdownName: string;
  @Expose() userId: number | null;
  @Expose() userDisplayName: string | null;
  @Expose() teamId: number | null;
  @Expose() teamName: string | null;
  @Expose() resolvedBy: PlayerResolution | null; // null when unresolved
  @Expose() learnUsername: string | null; // replay name submit will save onto the team, else null
  @Expose() teamCandidates: TeamCandidate[] | null; // only when resolvedBy === ROSTER
}

// ---------------------------------------------------------------------------
// Per-Pokémon stat preview (populated in 03-02)
// ---------------------------------------------------------------------------

export class StatPreviewDto {
  @Expose() rawName: string;
  @Expose() seasonPokemonId: number | null;
  @Expose() name: string | null;
  @Expose() teamId: number | null;
  @Expose() directKills: number;
  @Expose() indirectKills: number;
  @Expose() deaths: number;
}

// ---------------------------------------------------------------------------
// Per-game preview (populated in 03-02)
// ---------------------------------------------------------------------------

export class GamePreviewDto {
  @Expose() gameNumber: number;
  @Expose() replayUrl: string;
  @Expose() winnerTeamId: number | null;
  @Expose() loserTeamId: number | null;
  @Expose() differential: number | null;
  @Expose() stats: StatPreviewDto[];
}

// ---------------------------------------------------------------------------
// Top-level match preview — the cross-phase contract (Phases 4 and 5 consume this)
// ---------------------------------------------------------------------------

export class MatchPreviewDto {
  @Expose() seasonId: number;
  @Expose() replayUrls: string[];
  @Expose() matchId: number | null;
  @Expose() weekId: number | null;
  @Expose() weekName: string | null;
  @Expose() players: PlayerPreviewDto[]; // always length 2
  @Expose() games: GamePreviewDto[]; // populated in 03-02
  @Expose() matchWinnerTeamId: number | null;
  @Expose() matchLoserTeamId: number | null;
  @Expose() isDecisive: boolean;
  @Expose() errors: PreviewErrorDto[];
}

// ---------------------------------------------------------------------------
// Single-game preview — the analyze-game response. Same preview-only,
// never-throwing contract as MatchPreviewDto: failures land in errors[] and
// `game` is null when the replay could not be fetched/parsed at all.
// ---------------------------------------------------------------------------

export class GameAnalysisPreviewDto {
  @Expose() matchId: number;
  @Expose() replayUrl: string;
  @Expose() players: PlayerPreviewDto[]; // the replay's two players, in replay order
  @Expose() game: GamePreviewDto | null;
  @Expose() errors: PreviewErrorDto[];
}
