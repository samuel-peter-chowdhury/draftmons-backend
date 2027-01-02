import { Inject, Service } from 'typedi';
import { EntityManager, In, Repository } from 'typeorm';
import { plainToInstance } from 'class-transformer';
import AppDataSource from '../config/database.config';
import { User } from '../entities/user.entity';
import { LeagueUser } from '../entities/league-user.entity';
import { Team } from '../entities/team.entity';
import { TeamBuild } from '../entities/team-build.entity';
import { AccountMergePreviewDto } from '../dtos/account-merge.dto';
import { ConflictError, NotFoundError } from '../errors';
import {
  MergeContext,
  MergePlan,
  MergeUser,
  PendingMerge,
  planAccountMerge,
  providerIdKey,
} from '../utils/account-auth.utils';
import { deleteOwnedBlob } from '../utils/blob.utils';

const STALE_MERGE_MESSAGE = 'This merge is no longer valid, link again';

/** Thrown when a pending merge no longer matches the database; the caller clears it. */
export class StaleMergeError extends ConflictError {
  constructor() {
    super(STALE_MERGE_MESSAGE);
  }
}

interface LoadedMerge {
  target: User;
  source: User;
  context: MergeContext;
  sourceLeagueUsers: LeagueUser[];
  sourceTeams: Team[];
  sourceBuilds: TeamBuild[];
}

/**
 * Merges the account that owns a provider identity (the source) into the
 * session user's account (the target), when a link hits an identity that
 * belongs to someone else. Decisions live in planAccountMerge; this service
 * loads the rows and applies the plan in one transaction.
 */
@Service()
export class AccountMergeService {
  constructor(
    @Inject('UserRepository')
    private userRepository: Repository<User>,
    @Inject('LeagueUserRepository')
    private leagueUserRepository: Repository<LeagueUser>,
    @Inject('TeamRepository')
    private teamRepository: Repository<Team>,
    @Inject('TeamBuildRepository')
    private teamBuildRepository: Repository<TeamBuild>,
  ) {}

  async preview(targetId: number, pending: PendingMerge): Promise<AccountMergePreviewDto> {
    const loaded = await this.load(this.manager(), targetId, pending);
    const plan = planAccountMerge(toMergeUser(loaded.target), toMergeUser(loaded.source), loaded.context);

    const buildNames = new Map(loaded.sourceBuilds.map((b) => [b.id, b.name]));
    return plainToInstance(
      AccountMergePreviewDto,
      {
        provider: pending.provider,
        providerUsername: pending.providerUsername,
        source: loaded.source,
        leagues: loaded.sourceLeagueUsers.map((lu) => ({
          leagueId: lu.leagueId,
          leagueName: lu.league?.name ?? `League ${lu.leagueId}`,
          isModerator: lu.isModerator,
        })),
        teams: loaded.sourceTeams.map((t) => ({
          teamId: t.id,
          teamName: t.name,
          seasonId: t.seasonId,
          seasonName: t.season?.name ?? `Season ${t.seasonId}`,
          leagueName: t.season?.league?.name ?? '',
        })),
        teamBuildCount: loaded.sourceBuilds.length,
        renamedBuilds: plan.buildRenames.map((r) => ({ from: buildNames.get(r.id) ?? '', to: r.to })),
        blockers: plan.blockers,
        canMerge: plan.blockers.length === 0,
        expiresAt: pending.expiresAt,
      },
      { excludeExtraneousValues: true },
    );
  }

  /** Re-plans and applies the merge. Returns the refreshed target user. */
  async execute(targetId: number, pending: PendingMerge): Promise<User> {
    let sourceAvatarToDelete: string | null = null;

    await AppDataSource.transaction(async (m) => {
      const loaded = await this.load(m, targetId, pending, true);
      const { target, source } = loaded;
      const plan: MergePlan = planAccountMerge(toMergeUser(target), toMergeUser(source), loaded.context);
      if (plan.blockers.length > 0) {
        throw new ConflictError(plan.blockers.map((b) => b.message).join(' '));
      }

      // 1. Free the source's unique values first.
      await m.update(User, { id: source.id }, { email: null, googleId: null, discordId: null });

      // 2. League memberships, teams, builds.
      if (plan.leagueUserDeletes.length > 0) {
        await m.delete(LeagueUser, { id: In(plan.leagueUserDeletes) });
      }
      for (const u of plan.leagueUserUpdates) {
        await m.update(LeagueUser, { id: u.id }, { isModerator: u.isModerator });
      }
      if (plan.leagueUserReparents.length > 0) {
        await m.update(LeagueUser, { id: In(plan.leagueUserReparents) }, { userId: target.id });
      }
      if (plan.teamReparents.length > 0) {
        await m.update(Team, { id: In(plan.teamReparents) }, { userId: target.id });
      }
      for (const r of plan.buildRenames) {
        await m.update(TeamBuild, { id: r.id }, { name: r.to });
      }
      if (plan.buildReparents.length > 0) {
        await m.update(TeamBuild, { id: In(plan.buildReparents) }, { userId: target.id });
      }

      // 3. The target takes the merged profile.
      // The plan only copies non-empty source values, so no column is nulled here.
      const userPatch = { ...plan.userPatch } as Partial<User>;
      // Discord avatar, only when neither account has one.
      if (!target.avatarUrl && !source.avatarUrl && pending.avatarUrl) {
        userPatch.avatarUrl = pending.avatarUrl;
      }
      await m.update(User, { id: target.id }, userPatch);

      // 4. Nothing references the source now; a leftover RESTRICT row fails loudly.
      await m.delete(User, { id: source.id });

      const keptAvatar = plan.userPatch.avatarUrl ?? target.avatarUrl;
      if (source.avatarUrl && source.avatarUrl !== keptAvatar) {
        sourceAvatarToDelete = source.avatarUrl;
      }
    });

    // Blob deletes are not transactional; only after the commit.
    if (sourceAvatarToDelete) {
      await deleteOwnedBlob(sourceAvatarToDelete);
    }

    const merged = await this.userRepository.findOne({
      where: { id: targetId },
      relations: { leagueUsers: true },
    });
    if (!merged) throw new NotFoundError('User', String(targetId));
    return merged;
  }

  private manager(): EntityManager {
    return this.userRepository.manager;
  }

  private async load(
    m: EntityManager,
    targetId: number,
    pending: PendingMerge,
    lockUsers = false,
  ): Promise<LoadedMerge> {
    const key = providerIdKey(pending.provider);
    // Inside the execute transaction, lock both user rows so nothing is
    // re-parented to the source between this read and its delete.
    const lock = lockUsers ? ({ mode: 'pessimistic_write' } as const) : undefined;
    const target = await m.findOne(User, { where: { id: targetId }, lock });
    const source = await m.findOne(User, { where: { id: pending.sourceUserId }, lock });
    if (!target) throw new NotFoundError('User', String(targetId));
    // Stale: the source is gone, no longer owns the identity, or the target
    // gained its own id for this provider since the merge was staged.
    if (!source || source[key] !== pending.providerId || target[key]) {
      throw new StaleMergeError();
    }

    const [targetLeagueUsers, sourceLeagueUsers] = await Promise.all([
      m.find(LeagueUser, { where: { userId: target.id } }),
      m.find(LeagueUser, { where: { userId: source.id }, relations: { league: true } }),
    ]);
    const [targetTeams, sourceTeams] = await Promise.all([
      m.find(Team, { where: { userId: target.id } }),
      m.find(Team, { where: { userId: source.id }, relations: { season: { league: true } } }),
    ]);
    const [targetBuilds, sourceBuilds] = await Promise.all([
      m.find(TeamBuild, { where: { userId: target.id } }),
      m.find(TeamBuild, { where: { userId: source.id } }),
    ]);

    const seasonIds = [...new Set([...targetTeams, ...sourceTeams].map((t) => t.seasonId))];
    const seasonTeams =
      seasonIds.length > 0
        ? await m.find(Team, { where: { seasonId: In(seasonIds) }, relations: { user: true } })
        : [];

    return {
      target,
      source,
      sourceLeagueUsers,
      sourceTeams,
      sourceBuilds,
      context: {
        provider: pending.provider,
        providerId: pending.providerId,
        targetLeagueUsers: targetLeagueUsers.map(pickLeagueUser),
        sourceLeagueUsers: sourceLeagueUsers.map(pickLeagueUser),
        targetTeams: targetTeams.map(pickTeam),
        sourceTeams: sourceTeams.map(pickTeam),
        targetBuildNames: targetBuilds.map((b) => b.name),
        sourceBuilds: sourceBuilds.map((b) => ({ id: b.id, name: b.name })),
        seasonTeams: seasonTeams.map((t) => ({
          id: t.id,
          seasonId: t.seasonId,
          name: t.name,
          userId: t.userId,
          showdownUsername: t.showdownUsername,
          userShowdownUsername: t.user?.showdownUsername ?? null,
        })),
      },
    };
  }
}

const pickLeagueUser = (lu: LeagueUser) => ({
  id: lu.id,
  leagueId: lu.leagueId,
  isModerator: lu.isModerator,
});

const pickTeam = (t: Team) => ({ id: t.id, name: t.name, seasonId: t.seasonId });

const toMergeUser = (u: User): MergeUser => ({
  id: u.id,
  email: u.email,
  firstName: u.firstName,
  lastName: u.lastName,
  isAdmin: u.isAdmin,
  googleId: u.googleId,
  discordId: u.discordId,
  discordUsername: u.discordUsername,
  showdownUsername: u.showdownUsername ?? null,
  timezone: u.timezone ?? null,
  avatarUrl: u.avatarUrl,
});
