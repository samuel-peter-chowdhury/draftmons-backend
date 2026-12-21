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
      data.logoUrl !== undefined || identityChanged ? await this.findOne(where) : undefined;

    if (existing && identityChanged) {
      // Post-save values: a key in the payload wins (an explicit null included).
      await this.assertUniqueShowdownUsername({
        teamId: existing.id,
        seasonId: data.seasonId !== undefined ? data.seasonId : existing.seasonId,
        userId: data.userId !== undefined ? data.userId : existing.userId,
        showdownUsername:
          data.showdownUsername !== undefined ? data.showdownUsername : existing.showdownUsername,
      });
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
   * Per-season uniqueness of effective Showdown usernames (owner's name, else the
   * team's own). The rule spans team and user, so it lives here rather than in a
   * DB constraint. Throws 400 when another team in the season already resolves to
   * the same toID.
   */
  private async assertUniqueShowdownUsername(next: {
    teamId?: number;
    seasonId: number;
    userId: number | null;
    showdownUsername: string | null;
  }): Promise<void> {
    const owner = next.userId
      ? await this.UserRepository.findOne({ where: { id: next.userId } })
      : null;
    const candidate = getEffectiveShowdownUsername({
      id: next.teamId ?? 0,
      name: '',
      showdownUsername: next.showdownUsername,
      user: owner,
    });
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
