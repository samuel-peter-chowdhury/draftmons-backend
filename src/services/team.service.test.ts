import 'reflect-metadata';
import { ValidationError } from '../errors';
import { TeamService } from './team.service';

jest.mock('../utils/blob.utils', () => ({ deleteOwnedBlob: jest.fn() }));

// ---------------------------------------------------------------------------
// Fixtures — season 1 holds an unclaimed named team and a claimed team
// ---------------------------------------------------------------------------

const UNCLAIMED_NAMED = {
  id: 1,
  name: 'Team Unclaimed',
  seasonId: 1,
  userId: null,
  user: null,
  showdownUsername: 'AshKetchum',
};
const CLAIMED = {
  id: 2,
  name: 'Team Starmie',
  seasonId: 1,
  userId: 20,
  user: { id: 20, showdownUsername: 'MistyWaterflower' },
  showdownUsername: null,
};
const NAMELESS = { id: 3, name: 'Team Blank', seasonId: 1, userId: null, user: null, showdownUsername: null };
const ALL_TEAMS = [UNCLAIMED_NAMED, CLAIMED, NAMELESS];

function makeService() {
  const teamRepo = {
    find: jest.fn(async ({ where }: any) => ALL_TEAMS.filter((t) => t.seasonId === where.seasonId)),
    findOne: jest.fn(async ({ where }: any) => ALL_TEAMS.find((t) => t.id === where.id) ?? null),
    create: jest.fn((data: any) => ({ ...data })),
    save: jest.fn(async (data: any) => ({ id: 99, ...data })),
    update: jest.fn(async () => ({ affected: 1 })),
  };
  const userRepo = {
    findOne: jest.fn(async ({ where }: any) =>
      where.id === 30 ? { id: 30, showdownUsername: 'MistyWaterflower' } : null,
    ),
  };
  return { service: new TeamService(teamRepo as any, userRepo as any), teamRepo };
}

describe('TeamService — Showdown username uniqueness (DMS-10)', () => {
  it('rejects a name whose toID matches another team’s effective username in the season', async () => {
    const { service, teamRepo } = makeService();

    await expect(
      service.update({ id: NAMELESS.id }, { showdownUsername: 'misty waterflower' }),
    ).rejects.toThrow(
      new ValidationError(
        'Showdown username "misty waterflower" is already used by team "Team Starmie" in this season.',
      ),
    );
    expect(teamRepo.update).not.toHaveBeenCalled();
  });

  it('allows the same name in a different season', async () => {
    const { service, teamRepo } = makeService();

    await service.create({ name: 'Team New', seasonId: 2, showdownUsername: 'AshKetchum' } as any);

    expect(teamRepo.save).toHaveBeenCalled();
  });

  it('does not flag a team against its own name on update', async () => {
    const { service, teamRepo } = makeService();

    await service.update({ id: UNCLAIMED_NAMED.id }, { showdownUsername: 'AshKetchum' });

    expect(teamRepo.update).toHaveBeenCalled();
  });

  it('stores a blank name as null and trims the rest', async () => {
    const { service, teamRepo } = makeService();

    await service.update({ id: NAMELESS.id }, { showdownUsername: '   ' });
    expect(teamRepo.update).toHaveBeenLastCalledWith({ id: NAMELESS.id }, { showdownUsername: null });

    await service.update({ id: NAMELESS.id }, { showdownUsername: '  Brock ' });
    expect(teamRepo.update).toHaveBeenLastCalledWith({ id: NAMELESS.id }, { showdownUsername: 'Brock' });
  });

  it('checks the owner’s username when only userId changes', async () => {
    const { service } = makeService();

    // User 30's username collides with CLAIMED's owner
    await expect(service.update({ id: NAMELESS.id }, { userId: 30 })).rejects.toBeInstanceOf(
      ValidationError,
    );
  });

  it('checks uniqueness on create', async () => {
    const { service, teamRepo } = makeService();

    await expect(
      service.create({ name: 'Team New', seasonId: 1, showdownUsername: 'ashketchum' } as any),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(teamRepo.save).not.toHaveBeenCalled();
  });
});
