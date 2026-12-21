import { Brackets, FindOptionsRelations, FindOptionsWhere, Repository } from 'typeorm';
import { User } from '../entities/user.entity';
import { Team } from '../entities/team.entity';
import { BaseService } from './base.service';
import { Service, Inject } from 'typedi';
import { UserInputDto } from '../dtos/user.dto';
import { deleteOwnedBlob } from '../utils/blob.utils';
import { PaginatedResponse, PaginationOptions, SortOptions } from '../utils/pagination.utils';
import { hydrateRelations } from '../utils/relation-hydration.utils';
import { Request } from 'express';
import { ValidationError } from '../errors';
import {
  findEffectiveUsernameConflict,
  getEffectiveShowdownUsername,
} from '../utils/team-showdown.utils';

@Service()
export class UserService extends BaseService<User, UserInputDto> {
  private static readonly ALLOWED_SORT_FIELDS = new Set([
    'id', 'firstName', 'lastName', 'email', 'createdAt', 'updatedAt',
  ]);

  constructor(
    @Inject('UserRepository')
    private userRepository: Repository<User>,
    @Inject('TeamRepository')
    private teamRepository: Repository<Team>,
  ) {
    super(userRepository, 'User');
  }

  async update(
    where: FindOptionsWhere<User>,
    data: Partial<UserInputDto>,
    relations?: FindOptionsRelations<User>,
  ): Promise<User> {
    if (data.showdownUsername !== undefined) {
      await this.assertOwnedTeamsKeepUniqueUsernames((await this.findOne(where)).id, data);
    }
    const oldAvatarUrl =
      data.avatarUrl !== undefined ? (await this.findOne(where)).avatarUrl : undefined;
    const updated = await super.update(where, data, relations);
    if (oldAvatarUrl && oldAvatarUrl !== updated.avatarUrl) {
      await deleteOwnedBlob(oldAvatarUrl);
    }
    return updated;
  }

  /**
   * A user's Showdown username is the effective username of every team they own
   * (see team-showdown.utils), so changing it must respect the same per-season
   * uniqueness TeamService enforces on team writes — otherwise two teams in a
   * season resolve to one replay name and match analysis cannot tell them apart.
   */
  private async assertOwnedTeamsKeepUniqueUsernames(
    userId: number,
    data: Partial<UserInputDto>,
  ): Promise<void> {
    const ownedTeams = await this.teamRepository.find({ where: { userId } });
    for (const team of ownedTeams) {
      const candidate = getEffectiveShowdownUsername({
        id: team.id,
        name: team.name,
        showdownUsername: team.showdownUsername,
        user: { showdownUsername: data.showdownUsername },
      });
      if (candidate === null) continue;

      const seasonTeams = await this.teamRepository.find({
        where: { seasonId: team.seasonId },
        relations: { user: true },
      });
      // Only other owners' teams can conflict: this user's teams all move to the new name.
      const others = seasonTeams.filter((t) => t.userId !== userId);
      const conflict = findEffectiveUsernameConflict(others, candidate);
      if (conflict) {
        throw new ValidationError(
          `Showdown username "${candidate}" is already used by team "${conflict.name}" in that team's season.`,
        );
      }
    }
  }

  async search(
    req: Request,
    relations?: FindOptionsRelations<User>,
    paginationOptions?: PaginationOptions,
    sortOptions?: SortOptions,
  ): Promise<PaginatedResponse<User>> {
    const nameLike = req.query.nameLike as string | undefined;

    const { page, pageSize } = paginationOptions ? paginationOptions : { page: 1, pageSize: 25 };
    const skip = (page - 1) * pageSize;

    // Phase 1: filter/sort/paginate for the page's ids only — no hydration joins
    // (they multiply rows). Phase 2 hydrates relations via separate queries below.
    let queryBuilder = this.repository.createQueryBuilder('user');

    // Add the name and email search conditions only if nameLike is provided
    if (nameLike) {
      queryBuilder = queryBuilder.where(
        new Brackets((qb) => {
          qb.where('user.firstName ILIKE :nameLike', { nameLike: `%${nameLike}%` })
            .orWhere('user.lastName ILIKE :nameLike', { nameLike: `%${nameLike}%` })
            .orWhere("CONCAT(user.firstName, ' ', user.lastName) ILIKE :nameLike", {
              nameLike: `%${nameLike}%`,
            })
            .orWhere('user.email ILIKE :nameLike', { nameLike: `%${nameLike}%` });
        }),
      );
    }

    // Add sorting if provided (validate against allowlist)
    if (sortOptions) {
      if (!UserService.ALLOWED_SORT_FIELDS.has(sortOptions.sortBy)) {
        throw new Error(`Invalid sort field: ${sortOptions.sortBy}`);
      }
      queryBuilder = queryBuilder.orderBy(
        `user.${sortOptions.sortBy}`,
        sortOptions.sortOrder as 'ASC' | 'DESC',
      );
    }

    queryBuilder = queryBuilder.skip(skip).take(pageSize);

    const [rows, total] = await queryBuilder.getManyAndCount();

    const data = relations
      ? await hydrateRelations(
          this.repository,
          rows.map((r) => r.id),
          relations,
        )
      : rows;

    return {
      data,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }
}
