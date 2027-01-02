import { findEffectiveUsernameConflict, getEffectiveShowdownUsername } from './team-showdown.utils';

/**
 * Pure decision logic for OAuth sign-in, account linking and account merge.
 * No I/O: callers load the rows, these functions decide, callers apply.
 */

export type OAuthProvider = 'google' | 'discord';
export type OAuthMode = 'login' | 'link';

export const PROVIDER_LABEL: Record<OAuthProvider, string> = {
  google: 'Google',
  discord: 'Discord',
};

export interface ResolveOAuthIdentityInput {
  mode: OAuthMode;
  provider: OAuthProvider;
  providerId: string;
  /** google: always verified; discord: only when `verified === true`, else null. */
  verifiedEmail: string | null;
  /** Required for mode 'link'. */
  sessionUserId: number | null;
  /** The session user's current id for this provider (link mode). */
  sessionUserProviderId: string | null;
  /** The user whose googleId/discordId equals providerId. */
  ownerOfProviderId: { id: number } | null;
  /**
   * The user whose email equals verifiedEmail (case-insensitive, lowest id wins).
   * `hasProvider` is true when that user already has an id for this provider.
   */
  ownerOfEmail: { id: number; hasProvider: boolean } | null;
}

export type Resolution =
  | { action: 'login'; userId: number }
  | { action: 'link_then_login'; userId: number }
  | { action: 'create' }
  | { action: 'link'; userId: number }
  | { action: 'already_linked' }
  | { action: 'merge_required'; sourceUserId: number; targetUserId: number }
  | { action: 'error'; code: 'not_authenticated' | 'provider_already_set' };

export function resolveOAuthIdentity(input: ResolveOAuthIdentityInput): Resolution {
  const { mode, providerId, verifiedEmail, sessionUserId, ownerOfProviderId, ownerOfEmail } =
    input;

  if (mode === 'login') {
    if (ownerOfProviderId) return { action: 'login', userId: ownerOfProviderId.id };
    // An unverified (null) email never matches; neither does an owner who already
    // holds a different id for this provider — never link over an identity.
    if (verifiedEmail && ownerOfEmail && !ownerOfEmail.hasProvider) {
      return { action: 'link_then_login', userId: ownerOfEmail.id };
    }
    return { action: 'create' };
  }

  if (sessionUserId === null) return { action: 'error', code: 'not_authenticated' };
  if (ownerOfProviderId && ownerOfProviderId.id === sessionUserId) {
    return { action: 'already_linked' };
  }
  if (input.sessionUserProviderId && input.sessionUserProviderId !== providerId) {
    return { action: 'error', code: 'provider_already_set' };
  }
  if (ownerOfProviderId) {
    return {
      action: 'merge_required',
      sourceUserId: ownerOfProviderId.id,
      targetUserId: sessionUserId,
    };
  }
  return { action: 'link', userId: sessionUserId };
}

// ---------------------------------------------------------------------------
// Account merge
// ---------------------------------------------------------------------------

export interface MergeUser {
  id: number;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  isAdmin: boolean;
  googleId: string | null;
  discordId: string | null;
  discordUsername: string | null;
  showdownUsername: string | null;
  timezone: string | null;
  avatarUrl: string | null;
}

export interface MergeContext {
  provider: OAuthProvider;
  providerId: string;
  targetLeagueUsers: { id: number; leagueId: number; isModerator: boolean }[];
  sourceLeagueUsers: { id: number; leagueId: number; isModerator: boolean }[];
  targetTeams: { id: number; name: string; seasonId: number }[];
  sourceTeams: { id: number; name: string; seasonId: number }[];
  targetBuildNames: string[];
  sourceBuilds: { id: number; name: string }[];
  /** Every team in every season either user has a team in. */
  seasonTeams: {
    id: number;
    seasonId: number;
    name: string;
    userId: number | null;
    showdownUsername: string | null;
    userShowdownUsername: string | null;
  }[];
}

export type MergeBlockerCode = 'same_season_team' | 'duplicate_provider' | 'showdown_username_conflict';

export interface MergeBlocker {
  code: MergeBlockerCode;
  message: string;
}

export type MergeUserPatch = Partial<
  Pick<
    MergeUser,
    | 'email'
    | 'firstName'
    | 'lastName'
    | 'isAdmin'
    | 'googleId'
    | 'discordId'
    | 'discordUsername'
    | 'showdownUsername'
    | 'timezone'
    | 'avatarUrl'
  >
>;

export interface MergePlan {
  blockers: MergeBlocker[];
  userPatch: MergeUserPatch;
  leagueUserUpdates: { id: number; isModerator: boolean }[];
  leagueUserDeletes: number[];
  leagueUserReparents: number[];
  teamReparents: number[];
  buildRenames: { id: number; to: string }[];
  buildReparents: number[];
}

const isBlank = (value: string | null | undefined): boolean =>
  value === null || value === undefined || value.trim() === '';

const FILLABLE_FIELDS = [
  'email',
  'firstName',
  'lastName',
  'showdownUsername',
  'timezone',
  'avatarUrl',
  'discordUsername',
] as const;

export function planAccountMerge(
  target: MergeUser,
  source: MergeUser,
  context: MergeContext,
): MergePlan {
  const blockers: MergeBlocker[] = [];

  // --- same_season_team ---
  for (const sourceTeam of context.sourceTeams) {
    const targetTeam = context.targetTeams.find((t) => t.seasonId === sourceTeam.seasonId);
    if (targetTeam) {
      blockers.push({
        code: 'same_season_team',
        message: `Both accounts have a team in season ${sourceTeam.seasonId} ("${targetTeam.name}" and "${sourceTeam.name}"). A league moderator must reassign one of them first.`,
      });
    }
  }

  // --- duplicate_provider ---
  for (const provider of ['google', 'discord'] as const) {
    const key = provider === 'google' ? 'googleId' : 'discordId';
    if (target[key] && source[key]) {
      blockers.push({
        code: 'duplicate_provider',
        message: `This account also has its own ${PROVIDER_LABEL[provider]} login; merging would lose it.`,
      });
    }
  }

  // --- userPatch ---
  const userPatch: MergeUserPatch = {};
  for (const field of FILLABLE_FIELDS) {
    if (isBlank(target[field]) && !isBlank(source[field])) {
      userPatch[field] = source[field];
    }
  }
  if (context.provider === 'discord' && !isBlank(source.discordUsername)) {
    userPatch.discordUsername = source.discordUsername;
  }
  userPatch.isAdmin = target.isAdmin || source.isAdmin;
  if (context.provider === 'google') {
    userPatch.googleId = source.googleId ?? context.providerId;
    if (!target.discordId && source.discordId) userPatch.discordId = source.discordId;
  } else {
    userPatch.discordId = source.discordId ?? context.providerId;
    if (!target.googleId && source.googleId) userPatch.googleId = source.googleId;
  }

  // --- showdown_username_conflict ---
  const mergedShowdown = isBlank(target.showdownUsername)
    ? source.showdownUsername
    : target.showdownUsername;
  const projected = context.seasonTeams.map((t) => {
    const owned = t.userId === target.id || t.userId === source.id;
    return {
      id: t.id,
      name: t.name,
      seasonId: t.seasonId,
      owned,
      showdownUsername: t.showdownUsername,
      user: owned
        ? { showdownUsername: mergedShowdown }
        : t.userId !== null
          ? { showdownUsername: t.userShowdownUsername }
          : null,
    };
  });
  const seenConflicts = new Set<string>();
  for (const team of projected.filter((t) => t.owned)) {
    const candidate = getEffectiveShowdownUsername(team);
    if (candidate === null) continue;
    const sameSeason = projected.filter((t) => t.seasonId === team.seasonId);
    const conflict = findEffectiveUsernameConflict(sameSeason, candidate, team.id);
    if (conflict) {
      const key = [team.id, conflict.id].sort((a, b) => a - b).join('-');
      if (seenConflicts.has(key)) continue;
      seenConflicts.add(key);
      blockers.push({
        code: 'showdown_username_conflict',
        message: `Showdown username "${candidate}" would be used by both "${team.name}" and "${conflict.name}" in season ${team.seasonId}.`,
      });
    }
  }

  // --- league users ---
  const leagueUserUpdates: { id: number; isModerator: boolean }[] = [];
  const leagueUserDeletes: number[] = [];
  const leagueUserReparents: number[] = [];
  for (const sourceRow of context.sourceLeagueUsers) {
    const targetRow = context.targetLeagueUsers.find((t) => t.leagueId === sourceRow.leagueId);
    if (targetRow) {
      leagueUserDeletes.push(sourceRow.id);
      const isModerator = targetRow.isModerator || sourceRow.isModerator;
      if (isModerator !== targetRow.isModerator) {
        leagueUserUpdates.push({ id: targetRow.id, isModerator });
      }
    } else {
      leagueUserReparents.push(sourceRow.id);
    }
  }

  // --- builds ---
  const targetNames = new Set(context.targetBuildNames);
  const taken = new Set<string>(context.targetBuildNames);
  for (const build of context.sourceBuilds) {
    if (!targetNames.has(build.name)) taken.add(build.name);
  }
  const buildRenames: { id: number; to: string }[] = [];
  for (const build of context.sourceBuilds) {
    if (!targetNames.has(build.name)) continue;
    let n = 1;
    let candidate = `${build.name} (merged)`;
    while (taken.has(candidate)) {
      n += 1;
      candidate = `${build.name} (merged ${n})`;
    }
    taken.add(candidate);
    buildRenames.push({ id: build.id, to: candidate });
  }

  const blocked = blockers.length > 0;
  return {
    blockers,
    userPatch,
    leagueUserUpdates,
    leagueUserDeletes,
    leagueUserReparents,
    teamReparents: blocked ? [] : context.sourceTeams.map((t) => t.id),
    buildRenames,
    buildReparents: context.sourceBuilds.map((b) => b.id),
  };
}

// ---------------------------------------------------------------------------
// Shapes shared by the controller and services
// ---------------------------------------------------------------------------

/** A provider identity once OAuth (or dev-link) has produced it. */
export interface OAuthIdentity {
  provider: OAuthProvider;
  providerId: string;
  /** Verified email, lowercased, or null. */
  email: string | null;
  /** Discord display name, or the Google email. */
  providerUsername: string | null;
  firstName: string | null;
  lastName: string | null;
  /** Discord CDN avatar URL when the identity has an avatar hash. */
  avatarUrl: string | null;
}

/** A merge staged in the session between the link callback and POST /merge. */
export interface PendingMerge {
  provider: OAuthProvider;
  providerId: string;
  providerUsername: string | null;
  email: string | null;
  avatarUrl: string | null;
  sourceUserId: number;
  targetUserId: number;
  /** ISO timestamp. */
  expiresAt: string;
}

export const providerIdKey = (provider: OAuthProvider): 'googleId' | 'discordId' =>
  provider === 'google' ? 'googleId' : 'discordId';

export const discordAvatarUrl = (id: string, avatarHash: string | null | undefined): string | null =>
  avatarHash ? `https://cdn.discordapp.com/avatars/${id}/${avatarHash}.png` : null;
