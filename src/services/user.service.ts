import { Brackets, FindOptionsRelations, FindOptionsWhere, IsNull, Not, Repository } from 'typeorm';
import { User } from '../entities/user.entity';
import { Team } from '../entities/team.entity';
import { BaseService } from './base.service';
import { Service, Inject } from 'typedi';
import { UserInputDto } from '../dtos/user.dto';
import { deleteOwnedBlob } from '../utils/blob.utils';
import { PaginatedResponse, PaginationOptions, SortOptions } from '../utils/pagination.utils';
import { hydrateRelations } from '../utils/relation-hydration.utils';
import { Request } from 'express';
import { ConflictError, ValidationError } from '../errors';
import { toID } from '../utils/showdown-id.utils';
import {
  findEffectiveUsernameConflict,
  getEffectiveShowdownUsername,
} from '../utils/team-showdown.utils';
import { OAuthIdentity, OAuthProvider, providerIdKey } from '../utils/account-auth.utils';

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
      const current = await this.findOne(where);
      // Same Showdown identity (case/spacing/punctuation aside) → nothing to re-check.
      if (toID(data.showdownUsername ?? '') !== toID(current.showdownUsername ?? '')) {
        await this.assertOwnedTeamsKeepUniqueUsernames(current.id, data.showdownUsername);
      }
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
    nextUsername: string | null | undefined,
  ): Promise<void> {
    const ownedTeams = await this.teamRepository.find({ where: { userId } });
    const seasonIds = [...new Set(ownedTeams.map((t) => t.seasonId))];

    for (const seasonId of seasonIds) {
      const seasonTeams = await this.teamRepository.find({
        where: { seasonId },
        relations: { user: true },
      });
      // Every team this user owns takes the new name (or, when it is cleared, falls
      // back to its own) — so judge the whole season as it will be after the save,
      // including this user's teams against each other.
      const projected = seasonTeams.map((t) =>
        t.userId === userId ? { ...t, user: { showdownUsername: nextUsername ?? null } } : t,
      );
      for (const team of projected.filter((t) => t.userId === userId)) {
        const candidate = getEffectiveShowdownUsername(team);
        if (candidate === null) continue;
        const conflict = findEffectiveUsernameConflict(projected, candidate, team.id);
        if (conflict) {
          throw new ValidationError(
            `Showdown username "${candidate}" would be used by both "${team.name}" and "${conflict.name}" in that season.`,
          );
        }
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
            .orWhere('user.email ILIKE :nameLike', { nameLike: `%${nameLike}%` })
            .orWhere('user.discordUsername ILIKE :nameLike', { nameLike: `%${nameLike}%` });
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
  // -------------------------------------------------------------------------
  // OAuth identities
  // -------------------------------------------------------------------------

  /** The user whose googleId/discordId equals `providerId`, or null. */
  async findByProviderId(provider: OAuthProvider, providerId: string): Promise<User | null> {
    return this.userRepository.findOne({ where: { [providerIdKey(provider)]: providerId } });
  }

  /** Case-insensitive email lookup; the lowest id wins when several rows match. */
  async findByEmailInsensitive(email: string): Promise<User | null> {
    return this.userRepository
      .createQueryBuilder('user')
      .where('LOWER(user.email) = LOWER(:email)', { email })
      .orderBy('user.id', 'ASC')
      .getOne();
  }

  /**
   * Executes a login-mode resolution: logs in a known identity (refreshing the
   * Discord name), links it onto an email match, or creates a new user.
   */
  async findOrCreateFromOAuth(
    identity: OAuthIdentity,
    resolution: { action: 'login' | 'link_then_login'; userId: number } | { action: 'create' },
  ): Promise<User> {
    const key = providerIdKey(identity.provider);

    if (resolution.action === 'create') {
      // The email is unique: when another user already holds it (an owner with a
      // different id for this provider), the new user gets none.
      const emailTaken = identity.email
        ? (await this.findByEmailInsensitive(identity.email)) !== null
        : false;
      const isDiscord = identity.provider === 'discord';
      const entity = this.userRepository.create({
        [key]: identity.providerId,
        email: emailTaken ? null : identity.email,
        firstName: identity.firstName,
        lastName: identity.lastName,
        discordUsername: isDiscord ? identity.providerUsername : null,
        avatarUrl: identity.avatarUrl,
      });
      return this.userRepository.save(entity);
    }

    const user = await this.findOne({ id: resolution.userId });
    const patch: Partial<User> = {};
    if (resolution.action === 'link_then_login') {
      patch[key] = identity.providerId;
    }
    if (
      identity.provider === 'discord' &&
      identity.providerUsername &&
      identity.providerUsername !== user.discordUsername
    ) {
      patch.discordUsername = identity.providerUsername;
    }
    if (!user.avatarUrl && identity.avatarUrl) {
      patch.avatarUrl = identity.avatarUrl;
    }
    if (Object.keys(patch).length > 0) {
      await this.userRepository.update({ id: user.id }, patch);
    }
    return this.findOne({ id: user.id });
  }

  /**
   * Attaches an unclaimed identity to `userId` (a plain link). Copies the
   * verified email only when the user has none and nobody else holds it, and the
   * Discord avatar only when the user has none.
   */
  async linkIdentity(userId: number, identity: OAuthIdentity): Promise<User> {
    const user = await this.findOne({ id: userId });
    const patch: Partial<User> = { [providerIdKey(identity.provider)]: identity.providerId };
    if (identity.provider === 'discord') {
      patch.discordUsername = identity.providerUsername;
    }
    if (!user.email && identity.email) {
      const holder = await this.findByEmailInsensitive(identity.email);
      if (!holder) patch.email = identity.email;
    }
    if (!user.avatarUrl && identity.avatarUrl) {
      patch.avatarUrl = identity.avatarUrl;
    }
    await this.userRepository.update({ id: userId }, patch);
    return this.findOne({ id: userId });
  }

  /**
   * Clears one provider id. The update is conditional on the other provider
   * still being linked, so two concurrent unlinks cannot leave the account
   * with no sign-in method.
   */
  async unlinkProvider(userId: number, provider: OAuthProvider): Promise<User> {
    const patch: Partial<User> =
      provider === 'discord'
        ? { discordId: null, discordUsername: null }
        : { googleId: null };
    const other = provider === 'discord' ? 'googleId' : 'discordId';
    const result = await this.userRepository.update({ id: userId, [other]: Not(IsNull()) }, patch);
    if (!result.affected) {
      throw new ConflictError(
        `${provider === 'discord' ? 'Discord' : 'Google'} is this account's only sign-in method`,
      );
    }
    return this.findOne({ id: userId });
  }
}
