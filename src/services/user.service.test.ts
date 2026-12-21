import 'reflect-metadata';
import { ValidationError } from '../errors';
import { User } from '../entities/user.entity';
import { Team } from '../entities/team.entity';
import { Repository } from 'typeorm';
import { UserService } from './user.service';

jest.mock('../utils/blob.utils', () => ({ deleteOwnedBlob: jest.fn() }));

// ---------------------------------------------------------------------------
// Fixtures — user 10 owns a team in seasons 1 and 2; season 1 also holds an
// unclaimed team named 'Brock' and a team owned by user 20 ('MistyWaterflower').
// ---------------------------------------------------------------------------

type TeamFixture = Pick<Team, 'id' | 'name' | 'seasonId' | 'userId' | 'showdownUsername'> & {
  user: { id: number; showdownUsername: string | null } | null;
};

const USER_10 = { id: 10, showdownUsername: 'AshKetchum' };
const USER_20 = { id: 20, showdownUsername: 'MistyWaterflower' };

const TEAMS: TeamFixture[] = [
  { id: 1, name: 'Team Pikachu', seasonId: 1, userId: 10, user: USER_10, showdownUsername: null },
  { id: 2, name: 'Team Onix', seasonId: 1, userId: null, user: null, showdownUsername: 'Brock' },
  { id: 3, name: 'Team Starmie', seasonId: 1, userId: 20, user: USER_20, showdownUsername: null },
  { id: 4, name: 'Team Pidgeot', seasonId: 2, userId: 10, user: USER_10, showdownUsername: null },
];

function makeService() {
  const userRepo = {
    findOne: jest.fn(async () => USER_10),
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
  return { service, userRepo };
}

describe('UserService — Showdown username uniqueness across owned teams (DMS-10)', () => {
  it('rejects a name that collides with an unclaimed team’s name in an owned team’s season', async () => {
    const { service, userRepo } = makeService();

    await expect(service.update({ id: 10 }, { showdownUsername: 'brock' })).rejects.toThrow(
      new ValidationError(
        'Showdown username "brock" is already used by team "Team Onix" in that team\'s season.',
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

  it('allows a free name, and does not flag the user against their own teams', async () => {
    const { service, userRepo } = makeService();

    await service.update({ id: 10 }, { showdownUsername: 'AshKetchum' });
    await service.update({ id: 10 }, { showdownUsername: 'Gary' });

    expect(userRepo.update).toHaveBeenCalledTimes(2);
  });

  it('skips the check when showdownUsername is not in the payload', async () => {
    const { service, userRepo } = makeService();

    await service.update({ id: 10 }, { firstName: 'Ash' });

    expect(userRepo.update).toHaveBeenCalled();
  });
});
