import 'reflect-metadata';
import { ValidationError } from '../errors';
import { User } from '../entities/user.entity';
import { Team } from '../entities/team.entity';
import { Repository } from 'typeorm';
import { UserService } from './user.service';

jest.mock('../utils/blob.utils', () => ({ deleteOwnedBlob: jest.fn() }));

// ---------------------------------------------------------------------------
// Fixtures
//   Season 1: user 10 owns Team Pikachu; Team Onix is unclaimed and named
//             'Brock'; user 20 owns Team Starmie.
//   Season 2: user 10 owns Team Pidgeot.
//   Season 3: user 30 (no Showdown name) owns two teams, named 'GaryA' and
//             'GaryB' — legal today because each falls back to its own name.
// ---------------------------------------------------------------------------

type UserFixture = { id: number; showdownUsername: string | null };
type TeamFixture = Pick<Team, 'id' | 'name' | 'seasonId' | 'userId' | 'showdownUsername'> & {
  user: UserFixture | null;
};

const USER_10: UserFixture = { id: 10, showdownUsername: 'AshKetchum' };
const USER_20: UserFixture = { id: 20, showdownUsername: 'MistyWaterflower' };
const USER_30: UserFixture = { id: 30, showdownUsername: null };
const USERS = [USER_10, USER_20, USER_30];

const TEAMS: TeamFixture[] = [
  { id: 1, name: 'Team Pikachu', seasonId: 1, userId: 10, user: USER_10, showdownUsername: null },
  { id: 2, name: 'Team Onix', seasonId: 1, userId: null, user: null, showdownUsername: 'Brock' },
  { id: 3, name: 'Team Starmie', seasonId: 1, userId: 20, user: USER_20, showdownUsername: null },
  { id: 4, name: 'Team Pidgeot', seasonId: 2, userId: 10, user: USER_10, showdownUsername: null },
  { id: 5, name: 'Team Eevee', seasonId: 3, userId: 30, user: USER_30, showdownUsername: 'GaryA' },
  {
    id: 6,
    name: 'Team Umbreon',
    seasonId: 3,
    userId: 30,
    user: USER_30,
    showdownUsername: 'GaryB',
  },
];

function makeService() {
  const userRepo = {
    findOne: jest.fn(async ({ where }: { where: { id: number } }) =>
      USERS.find((u) => u.id === where.id),
    ),
    update: jest.fn(async () => ({ affected: 1 })),
  };
  const teamRepo = {
    find: jest.fn(async ({ where }: { where: { userId?: number; seasonId?: number } }) =>
      TEAMS.filter((t) =>
        where.userId !== undefined ? t.userId === where.userId : t.seasonId === where.seasonId,
      ),
    ),
  };
  const service = new UserService(
    userRepo as unknown as Repository<User>,
    teamRepo as unknown as Repository<Team>,
  );
  return { service, userRepo, teamRepo };
}

describe('UserService — Showdown username uniqueness across owned teams (DMS-10)', () => {
  it('rejects a name that collides with an unclaimed team’s name in an owned team’s season', async () => {
    const { service, userRepo } = makeService();

    await expect(service.update({ id: 10 }, { showdownUsername: 'brock' })).rejects.toThrow(
      new ValidationError(
        'Showdown username "brock" would be used by both "Team Pikachu" and "Team Onix" in that season.',
      ),
    );
    expect(userRepo.update).not.toHaveBeenCalled();
  });

  it('rejects a name that collides with another owner’s username', async () => {
    const { service } = makeService();

    await expect(
      service.update({ id: 10 }, { showdownUsername: 'Misty Waterflower' }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('rejects a name that would make two of the user’s own teams in one season identical', async () => {
    const { service, userRepo } = makeService();

    await expect(service.update({ id: 30 }, { showdownUsername: 'Gary' })).rejects.toThrow(
      new ValidationError(
        'Showdown username "Gary" would be used by both "Team Eevee" and "Team Umbreon" in that season.',
      ),
    );
    expect(userRepo.update).not.toHaveBeenCalled();
  });

  it('re-checks the teams’ own fallback names when the user clears their name', async () => {
    const { service } = makeService();
    // Clearing USER_10's name drops Team Pikachu to no name at all — nothing to collide.
    await service.update({ id: 10 }, { showdownUsername: '' });

    // But a season where a cleared owner's two teams fall back to one name is caught.
    TEAMS[5].showdownUsername = 'GaryA';
    try {
      USER_30.showdownUsername = 'Gary';
      await expect(service.update({ id: 30 }, { showdownUsername: '' })).rejects.toBeInstanceOf(
        ValidationError,
      );
    } finally {
      TEAMS[5].showdownUsername = 'GaryB';
      USER_30.showdownUsername = null;
    }
  });

  it('allows a free name, and skips the check (and its queries) when the name is unchanged', async () => {
    const { service, userRepo, teamRepo } = makeService();

    await service.update({ id: 10 }, { showdownUsername: 'Gary' });
    expect(teamRepo.find).toHaveBeenCalled();

    teamRepo.find.mockClear();
    await service.update({ id: 10 }, { showdownUsername: ' ash ketchum ' });
    expect(teamRepo.find).not.toHaveBeenCalled();

    expect(userRepo.update).toHaveBeenCalledTimes(2);
  });

  it('loads each season’s roster once, however many teams the user owns in it', async () => {
    const { service, teamRepo } = makeService();

    // Rejected (both of user 30's season-3 teams would take 'Blue'), but only after
    // a single roster query for the season.
    await expect(service.update({ id: 30 }, { showdownUsername: 'Blue' })).rejects.toBeInstanceOf(
      ValidationError,
    );

    const seasonQueries = teamRepo.find.mock.calls.filter(([arg]) => arg.where.seasonId === 3);
    expect(seasonQueries).toHaveLength(1);
  });

  it('skips the check when showdownUsername is not in the payload', async () => {
    const { service, userRepo, teamRepo } = makeService();

    await service.update({ id: 10 }, { firstName: 'Ash' });

    expect(teamRepo.find).not.toHaveBeenCalled();
    expect(userRepo.update).toHaveBeenCalled();
  });
});
