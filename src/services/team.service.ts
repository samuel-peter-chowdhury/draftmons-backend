import { Team } from '../entities/team.entity';
import { User } from '../entities/user.entity';
import { BaseService } from './base.service';
import { Service, Inject } from 'typedi';
import { FindOptionsRelations, FindOptionsWhere, Repository } from 'typeorm';
import { TeamInputDto } from '../dtos/team.dto';
import { ConflictError, ValidationError } from '../errors';
import { deleteOwnedBlob } from '../utils/blob.utils';
import {
  findEffectiveUsernameConflict,
  getEffectiveShowdownUsername,
} from '../utils/team-showdown.utils';
import { toID } from '../utils/showdown-id.utils';

interface TeamIdentity {
  teamId?: number;
  seasonId: number;
  userId: number | null;
  showdownUsername: string | null;
}

@Service()
export class TeamService extends BaseService<Team, TeamInputDto> {
  constructor(
    @Inject('TeamRepository')
    private TeamRepository: Repository<Team>,
    @Inject('UserRepository')
    private UserRepository: Repository<User>,
  ) {
    super(TeamRepository, 'Team');
  }

  async create(data: TeamInputDto): Promise<Team> {
    this.normalizeShowdownUsername(data);
    if (data.showdownUsername !== undefined || data.userId !== undefined) {
      await this.assertUniqueShowdownUsername({
        seasonId: data.seasonId,
        userId: data.userId ?? null,
        showdownUsername: data.showdownUsername ?? null,
      });
    }
    return super.create(data);
  }

  async update(
    where: FindOptionsWhere<Team>,
    data: Partial<TeamInputDto>,
    relations?: FindOptionsRelations<Team>,
  ): Promise<Team> {
    this.normalizeShowdownUsername(data);
    // A season move changes which teams the effective username must be unique among.
    const identityChanged =
      data.showdownUsername !== undefined ||
      data.userId !== undefined ||
      data.seasonId !== undefined;
    const existing =
      data.logoUrl !== undefined || identityChanged
        ? await this.findOne(where, { user: true })
        : undefined;

    if (existing && identityChanged) {
      // Post-save values: a key in the payload wins (an explicit null included).
      const next = {
        teamId: existing.id,
        seasonId: data.seasonId !== undefined ? data.seasonId : existing.seasonId,
        userId: data.userId !== undefined ? data.userId : existing.userId,
        showdownUsername:
          data.showdownUsername !== undefined ? data.showdownUsername : existing.showdownUsername,
      };
      // Forms resend every field, so a key being present doesn't mean the identity
      // moved. Only re-check when the effective username (by toID) or the season
      // actually changes — otherwise a plain rename of a team that already shares a
      // name (an owner with two teams in the season, legacy duplicates) would 400.
      const currentName = getEffectiveShowdownUsername(existing);
      const nextName = await this.effectiveShowdownUsername(next, existing);
      const unchanged =
        next.seasonId === existing.seasonId && toID(nextName ?? '') === toID(currentName ?? '');
      if (!unchanged) await this.assertUniqueShowdownUsername(next, nextName);
    }

    const oldLogoUrl = data.logoUrl !== undefined ? existing?.logoUrl : undefined;
    const updated = await super.update(where, data, relations);
    if (oldLogoUrl && oldLogoUrl !== updated.logoUrl) {
      await deleteOwnedBlob(oldLogoUrl);
    }
    return updated;
  }

  async delete(where: FindOptionsWhere<Team>): Promise<boolean> {
    const entity = await this.findOne(where, {
      seasonPokemonTeams: true,
      wonGames: true,
      lostGames: true,
    });
    const children: string[] = [];
    if (entity.seasonPokemonTeams?.length) children.push('drafted pokemon');
    if (entity.wonGames?.length || entity.lostGames?.length) children.push('games');
    if (children.length > 0) {
      throw new ConflictError(
        `Cannot delete Team: it still has ${children.join(' and ')}. Remove them first.`,
      );
    }
    return super.delete(where);
  }

  /** Trims a supplied showdownUsername in place; blank becomes null. */
  private normalizeShowdownUsername(data: Partial<TeamInputDto>): void {
    if (typeof data.showdownUsername === 'string') {
      data.showdownUsername = data.showdownUsername.trim() || null;
    }
  }

  /**
   * The effective username `next` would resolve to after the save. Reuses the
   * already-loaded owner when `userId` is unchanged, else loads the new owner.
   */
  private async effectiveShowdownUsername(
    next: TeamIdentity,
    existing?: Team,
  ): Promise<string | null> {
    const owner =
      existing && next.userId === existing.userId
        ? existing.user
        : next.userId
          ? await this.UserRepository.findOne({ where: { id: next.userId } })
          : null;
    return getEffectiveShowdownUsername({
      id: next.teamId ?? 0,
      name: '',
      showdownUsername: next.showdownUsername,
      user: owner,
    });
  }

  /**
   * Per-season uniqueness of effective Showdown usernames (owner's name, else the
   * team's own). The rule spans team and user, so it lives here rather than in a
   * DB constraint. Throws 400 when another team in the season already resolves to
   * the same toID.
   */
  private async assertUniqueShowdownUsername(
    next: TeamIdentity,
    effective?: string | null,
  ): Promise<void> {
    const candidate =
      effective !== undefined ? effective : await this.effectiveShowdownUsername(next);
    if (candidate === null) return;

    const seasonTeams = await this.TeamRepository.find({
      where: { seasonId: next.seasonId },
      relations: { user: true },
    });
    const conflict = findEffectiveUsernameConflict(seasonTeams, candidate, next.teamId);
    if (conflict) {
      throw new ValidationError(
        `Showdown username "${candidate}" is already used by team "${conflict.name}" in this season.`,
      );
    }
  }
}
