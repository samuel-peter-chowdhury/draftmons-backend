import {
  MergeContext,
  MergeUser,
  planAccountMerge,
  resolveOAuthIdentity,
  ResolveOAuthIdentityInput,
} from './account-auth.utils';

// ---------------------------------------------------------------------------
// resolveOAuthIdentity
// ---------------------------------------------------------------------------

const identity = (overrides: Partial<ResolveOAuthIdentityInput> = {}): ResolveOAuthIdentityInput => ({
  mode: 'login',
  provider: 'discord',
  providerId: '111',
  verifiedEmail: null,
  sessionUserId: null,
  sessionUserProviderId: null,
  ownerOfProviderId: null,
  ownerOfEmail: null,
  ...overrides,
});

describe('resolveOAuthIdentity', () => {
  describe('login', () => {
    it('logs in the owner of a known provider id', () => {
      expect(resolveOAuthIdentity(identity({ ownerOfProviderId: { id: 7 } }))).toEqual({
        action: 'login',
        userId: 7,
      });
    });

    it('creates a user for an unknown id with no email', () => {
      expect(resolveOAuthIdentity(identity())).toEqual({ action: 'create' });
    });

    it('links then logs in when the email matches a user without this provider', () => {
      expect(
        resolveOAuthIdentity(
          identity({
            provider: 'google',
            verifiedEmail: 'ash@pokemon.com',
            ownerOfEmail: { id: 3, hasProvider: false },
          }),
        ),
      ).toEqual({ action: 'link_then_login', userId: 3 });
    });

    it('matches email case-insensitively (the caller looks the owner up with LOWER())', () => {
      // The lookup is the caller's; the function must accept a differently cased email.
      expect(
        resolveOAuthIdentity(
          identity({
            verifiedEmail: 'Ash@Pokemon.COM',
            ownerOfEmail: { id: 3, hasProvider: false },
          }),
        ),
      ).toEqual({ action: 'link_then_login', userId: 3 });
    });

    it('creates (never links over) when the email owner already has a different id', () => {
      expect(
        resolveOAuthIdentity(
          identity({
            verifiedEmail: 'ash@pokemon.com',
            ownerOfEmail: { id: 3, hasProvider: true },
          }),
        ),
      ).toEqual({ action: 'create' });
    });

    it('never email-matches an unverified Discord email', () => {
      expect(
        resolveOAuthIdentity(
          identity({ verifiedEmail: null, ownerOfEmail: { id: 3, hasProvider: false } }),
        ),
      ).toEqual({ action: 'create' });
    });
  });

  describe('link', () => {
    const link = (overrides: Partial<ResolveOAuthIdentityInput> = {}) =>
      identity({ mode: 'link', sessionUserId: 1, ...overrides });

    it('links an unclaimed id to the session user', () => {
      expect(resolveOAuthIdentity(link())).toEqual({ action: 'link', userId: 1 });
    });

    it('reports an id already on the session user', () => {
      expect(
        resolveOAuthIdentity(
          link({ ownerOfProviderId: { id: 1 }, sessionUserProviderId: '111' }),
        ),
      ).toEqual({ action: 'already_linked' });
    });

    it('requires a merge when the id belongs to another user', () => {
      expect(resolveOAuthIdentity(link({ ownerOfProviderId: { id: 9 } }))).toEqual({
        action: 'merge_required',
        sourceUserId: 9,
        targetUserId: 1,
      });
    });

    it('errors without a session user', () => {
      expect(resolveOAuthIdentity(link({ sessionUserId: null }))).toEqual({
        action: 'error',
        code: 'not_authenticated',
      });
    });

    it('errors when the session user already has a different id for this provider', () => {
      expect(resolveOAuthIdentity(link({ sessionUserProviderId: '222' }))).toEqual({
        action: 'error',
        code: 'provider_already_set',
      });
    });
  });
});

// ---------------------------------------------------------------------------
// planAccountMerge
// ---------------------------------------------------------------------------

const user = (overrides: Partial<MergeUser>): MergeUser => ({
  id: 0,
  email: null,
  firstName: null,
  lastName: null,
  isAdmin: false,
  googleId: null,
  discordId: null,
  discordUsername: null,
  showdownUsername: null,
  timezone: null,
  avatarUrl: null,
  ...overrides,
});

// A: Google user 1. B: Discord-only user 2, whose discordId is being linked.
const TARGET = user({
  id: 1,
  email: 'ash@pokemon.com',
  firstName: 'Ash',
  googleId: 'g-ash',
  showdownUsername: 'AshKetchum',
});
const SOURCE = user({
  id: 2,
  firstName: 'Satoshi',
  lastName: 'Ketchum',
  discordId: 'd-ash',
  discordUsername: 'ash_discord',
  timezone: 'Asia/Tokyo',
  avatarUrl: 'https://cdn.discordapp.com/avatars/d-ash/abc.png',
});

const context = (overrides: Partial<MergeContext> = {}): MergeContext => ({
  provider: 'discord',
  providerId: 'd-ash',
  targetLeagueUsers: [{ id: 10, leagueId: 100, isModerator: false }],
  sourceLeagueUsers: [{ id: 20, leagueId: 200, isModerator: true }],
  targetTeams: [{ id: 11, name: 'Team Pikachu', seasonId: 1000 }],
  sourceTeams: [{ id: 21, name: 'Team Greninja', seasonId: 2000 }],
  targetBuildNames: ['Rain'],
  sourceBuilds: [{ id: 31, name: 'Sun' }],
  seasonTeams: [
    { id: 11, seasonId: 1000, name: 'Team Pikachu', userId: 1, showdownUsername: null, userShowdownUsername: 'AshKetchum' },
    { id: 21, seasonId: 2000, name: 'Team Greninja', userId: 2, showdownUsername: null, userShowdownUsername: null },
    { id: 22, seasonId: 2000, name: 'Team Onix', userId: 5, showdownUsername: null, userShowdownUsername: 'Brock' },
  ],
  ...overrides,
});

describe('planAccountMerge', () => {
  it('re-parents every source row when nothing collides', () => {
    const plan = planAccountMerge(TARGET, SOURCE, context());

    expect(plan.blockers).toEqual([]);
    expect(plan.leagueUserReparents).toEqual([20]);
    expect(plan.leagueUserDeletes).toEqual([]);
    expect(plan.leagueUserUpdates).toEqual([]);
    expect(plan.teamReparents).toEqual([21]);
    expect(plan.buildRenames).toEqual([]);
    expect(plan.buildReparents).toEqual([31]);
    expect(plan.userPatch).toEqual({
      // provider id set
      discordId: 'd-ash',
      // the target's null fields filled from the source
      lastName: 'Ketchum',
      timezone: 'Asia/Tokyo',
      avatarUrl: 'https://cdn.discordapp.com/avatars/d-ash/abc.png',
      discordUsername: 'ash_discord',
      isAdmin: false,
    });
    // the target's non-null fields are kept
    expect(plan.userPatch.firstName).toBeUndefined();
    expect(plan.userPatch.email).toBeUndefined();
    expect(plan.userPatch.showdownUsername).toBeUndefined();
  });

  it('ORs isAdmin', () => {
    const plan = planAccountMerge(TARGET, { ...SOURCE, isAdmin: true }, context());
    expect(plan.userPatch.isAdmin).toBe(true);
  });

  it.each([
    [false, true],
    [true, false],
  ])('deletes a shared-league source row and ORs isModerator (target %s, source %s)', (t, s) => {
    const plan = planAccountMerge(
      TARGET,
      SOURCE,
      context({
        targetLeagueUsers: [{ id: 10, leagueId: 100, isModerator: t }],
        sourceLeagueUsers: [{ id: 20, leagueId: 100, isModerator: s }],
      }),
    );
    expect(plan.leagueUserDeletes).toEqual([20]);
    expect(plan.leagueUserReparents).toEqual([]);
    // The target row ends up a moderator either way; only a change is written.
    const finalIsModerator = plan.leagueUserUpdates.find((u) => u.id === 10)?.isModerator ?? t;
    expect(finalIsModerator).toBe(true);
  });

  it('renames a colliding build to "X (merged)"', () => {
    const plan = planAccountMerge(
      TARGET,
      SOURCE,
      context({ targetBuildNames: ['X'], sourceBuilds: [{ id: 31, name: 'X' }] }),
    );
    expect(plan.buildRenames).toEqual([{ id: 31, to: 'X (merged)' }]);
    expect(plan.buildReparents).toEqual([31]);
  });

  it('skips to "X (merged 2)" when "X (merged)" is taken by the target', () => {
    const plan = planAccountMerge(
      TARGET,
      SOURCE,
      context({ targetBuildNames: ['X', 'X (merged)'], sourceBuilds: [{ id: 31, name: 'X' }] }),
    );
    expect(plan.buildRenames).toEqual([{ id: 31, to: 'X (merged 2)' }]);
  });

  it('skips to "X (merged 2)" when the source keeps a build named "X (merged)"', () => {
    const plan = planAccountMerge(
      TARGET,
      SOURCE,
      context({
        targetBuildNames: ['X'],
        sourceBuilds: [
          { id: 31, name: 'X' },
          { id: 32, name: 'X (merged)' },
        ],
      }),
    );
    expect(plan.buildRenames).toEqual([{ id: 31, to: 'X (merged 2)' }]);
    expect(plan.buildReparents).toEqual([31, 32]);
  });

  it('copies the source id for the other provider when the target has none', () => {
    // Linking Google into a Discord-only target: only the Google id moves.
    const discordOnlyTarget = user({ id: 1, discordId: 'd-a' });
    const googleSource = user({ id: 2, googleId: 'g-b' });
    const plan = planAccountMerge(
      discordOnlyTarget,
      googleSource,
      context({ provider: 'google', providerId: 'g-b' }),
    );
    expect(plan.userPatch.googleId).toBe('g-b');
    expect(plan.userPatch.discordId).toBeUndefined();

    // Linking Discord into a target with no Google id: the source's Google id comes too.
    const bareTarget = user({ id: 1, email: 'a@x.com', discordId: null, googleId: null });
    const bothSource = user({ id: 2, discordId: 'd-b', googleId: 'g-b' });
    const plan2 = planAccountMerge(
      bareTarget,
      bothSource,
      context({ provider: 'discord', providerId: 'd-b' }),
    );
    expect(plan2.userPatch.discordId).toBe('d-b');
    expect(plan2.userPatch.googleId).toBe('g-b');
    expect(plan2.blockers).toEqual([]);
  });

  describe('blockers', () => {
    it('same_season_team', () => {
      const plan = planAccountMerge(
        TARGET,
        SOURCE,
        context({ sourceTeams: [{ id: 21, name: 'Team Greninja', seasonId: 1000 }] }),
      );
      expect(plan.blockers.map((b) => b.code)).toEqual(['same_season_team']);
      expect(plan.blockers[0].message).toContain('1000');
      expect(plan.blockers[0].message).toContain('Team Pikachu');
      expect(plan.blockers[0].message).toContain('Team Greninja');
      expect(plan.teamReparents).toEqual([]);
    });

    it('duplicate_provider: both have a googleId', () => {
      const plan = planAccountMerge(TARGET, { ...SOURCE, googleId: 'g-other' }, context());
      expect(plan.blockers).toEqual([
        {
          code: 'duplicate_provider',
          message: 'This account also has its own Google login; merging would lose it.',
        },
      ]);
    });

    it('duplicate_provider: both have a discordId', () => {
      const plan = planAccountMerge(
        { ...TARGET, discordId: 'd-target' },
        SOURCE,
        context(),
      );
      expect(plan.blockers.map((b) => b.code)).toEqual(['duplicate_provider']);
      expect(plan.blockers[0].message).toContain('Discord');
    });

    it('showdown_username_conflict: the target name collides in a season the source plays in', () => {
      const plan = planAccountMerge(
        { ...TARGET, showdownUsername: 'Brock' },
        SOURCE,
        context(),
      );
      expect(plan.blockers.map((b) => b.code)).toEqual(['showdown_username_conflict']);
      expect(plan.blockers[0].message).toContain('Brock');
      expect(plan.teamReparents).toEqual([]);
    });

    it('reports every blocker, not just the first', () => {
      const plan = planAccountMerge(
        { ...TARGET, showdownUsername: 'Brock', discordId: 'd-target' },
        { ...SOURCE, googleId: 'g-other' },
        context({
          sourceTeams: [
            { id: 21, name: 'Team Greninja', seasonId: 2000 },
            { id: 23, name: 'Team Pidgeot', seasonId: 1000 },
          ],
        }),
      );
      expect(plan.blockers.map((b) => b.code).sort()).toEqual([
        'duplicate_provider',
        'duplicate_provider',
        'same_season_team',
        'showdown_username_conflict',
      ]);
    });
  });
});
