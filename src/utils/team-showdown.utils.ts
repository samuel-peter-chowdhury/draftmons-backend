import { toID } from './showdown-id.utils';

/** The minimum a team needs loaded to resolve its effective Showdown username. */
export interface TeamShowdownIdentity {
  id: number;
  name: string;
  showdownUsername?: string | null;
  // User.showdownUsername is typed string but the column is nullable.
  user?: { showdownUsername?: string | null } | null;
}

export interface EffectiveShowdownUsername {
  name: string;
  source: 'OWNER' | 'TEAM';
}

/**
 * The single source of truth for which Showdown username identifies a team:
 * the owner's username when the team is claimed and the owner has one,
 * otherwise the team's own fallback username, otherwise none.
 *
 * Callers must load `team.user` — an unloaded relation reads as "no owner".
 */
export function resolveEffectiveShowdownUsername(
  team: TeamShowdownIdentity,
): EffectiveShowdownUsername | null {
  const owner = team.user?.showdownUsername?.trim();
  if (owner) return { name: owner, source: 'OWNER' };
  const own = team.showdownUsername?.trim();
  if (own) return { name: own, source: 'TEAM' };
  return null;
}

export function getEffectiveShowdownUsername(team: TeamShowdownIdentity): string | null {
  return resolveEffectiveShowdownUsername(team)?.name ?? null;
}

/**
 * Returns the first team (other than `excludeTeamId`) whose effective username
 * has the same toID as `candidate`, or undefined. Enforces per-season
 * uniqueness in TeamService and in the learned-username write on submit.
 */
export function findEffectiveUsernameConflict<T extends TeamShowdownIdentity>(
  teams: T[],
  candidate: string,
  excludeTeamId?: number,
): T | undefined {
  const key = toID(candidate);
  if (!key) return undefined;
  return teams.find((t) => {
    if (t.id === excludeTeamId) return false;
    const effective = getEffectiveShowdownUsername(t);
    return effective !== null && toID(effective) === key;
  });
}
