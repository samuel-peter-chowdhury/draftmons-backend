import 'reflect-metadata';
import { ValidationError } from '../errors';
import { Repository } from 'typeorm';
import { Team } from '../entities/team.entity';
import { User } from '../entities/user.entity';
import { TeamInputDto } from '../dtos/team.dto';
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
const NAMELESS = {
  id: 3,
  name: 'Team Blank',
  seasonId: 1,
  userId: null,
  user: null,
  showdownUsername: null,
};
const ALL_TEAMS = [UNCLAIMED_NAMED, CLAIMED, NAMELESS];

type WhereArg = { where: { id?: number; seasonId?: number } };
type TeamFixture = (typeof ALL_TEAMS)[number] | Record<string, unknown>;

function makeService() {
  const teamRepo = {
    find: jest.fn(async ({ where }: WhereArg) =>
      ALL_TEAMS.filter((t) => t.seasonId === where.seasonId),
    ),
    findOne: jest.fn(
      async ({ where }: WhereArg): Promise<TeamFixture | null> =>
        ALL_TEAMS.find((t) => t.id === where.id) ?? null,
    ),
    create: jest.fn((data: Partial<TeamInputDto>) => ({ ...data })),
    save: jest.fn(async (data: Partial<TeamInputDto>) => ({ id: 99, ...data })),
    update: jest.fn(async () => ({ affected: 1 })),
  };
  const userRepo = {
    findOne: jest.fn(async ({ where }: WhereArg) =>
      where.id === 30 ? { id: 30, showdownUsername: 'MistyWaterflower' } : null,
    ),
  };
  const service = new TeamService(
    teamRepo as unknown as Repository<Team>,
    userRepo as unknown as Repository<User>,
  );
  return { service, teamRepo };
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

    await service.create({
      name: 'Team New',
      seasonId: 2,
      showdownUsername: 'AshKetchum',
    } as TeamInputDto);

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
    expect(teamRepo.update).toHaveBeenLastCalledWith(
      { id: NAMELESS.id },
      { showdownUsername: null },
    );

    await service.update({ id: NAMELESS.id }, { showdownUsername: '  Brock ' });
    expect(teamRepo.update).toHaveBeenLastCalledWith(
      { id: NAMELESS.id },
      { showdownUsername: 'Brock' },
    );
  });

  it('checks the owner’s username when only userId changes', async () => {
    const { service } = makeService();

    // User 30's username collides with CLAIMED's owner
    await expect(service.update({ id: NAMELESS.id }, { userId: 30 })).rejects.toBeInstanceOf(
      ValidationError,
    );
  });

  it('checks uniqueness when only seasonId changes', async () => {
    const { service, teamRepo } = makeService();
    // A season-2 team named like CLAIMED's owner, moved into season 1.
    teamRepo.findOne.mockResolvedValueOnce({
      id: 7,
      name: 'Team Mover',
      seasonId: 2,
      userId: null,
      user: null,
      showdownUsername: 'MistyWaterflower',
    });

    await expect(service.update({ id: 7 }, { seasonId: 1 })).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(teamRepo.update).not.toHaveBeenCalled();
  });

  it('allows a rename of a team whose effective username is already shared (owner with two teams)', async () => {
    const { service, teamRepo } = makeService();
    // A second season-1 team owned by CLAIMED's owner — same effective username.
    // User 30 shares CLAIMED's owner's username (the mock user repo resolves it), standing in
    // for one coach owning both teams.
    const SECOND = {
      ...CLAIMED,
      id: 8,
      name: 'Team Psyduck',
      userId: 30,
      user: { id: 30, showdownUsername: 'MistyWaterflower' },
    };
    teamRepo.find.mockResolvedValueOnce([...ALL_TEAMS, SECOND]);
    teamRepo.findOne.mockResolvedValue(SECOND);

    // The details form resends userId and showdownUsername with the new name.
    await service.update(
      { id: SECOND.id },
      { name: 'Team Golduck', userId: SECOND.userId, showdownUsername: null },
    );

    expect(teamRepo.update).toHaveBeenCalled();
  });

  it('treats a case/punctuation-only change as the same identity', async () => {
    const { service, teamRepo } = makeService();

    await service.update({ id: UNCLAIMED_NAMED.id }, { showdownUsername: 'ash ketchum' });

    expect(teamRepo.find).not.toHaveBeenCalled();
    expect(teamRepo.update).toHaveBeenCalled();
  });

  it('still rejects a real change to a colliding name', async () => {
    const { service } = makeService();

    await expect(
      service.update(
        { id: NAMELESS.id },
        { name: 'x', userId: null, showdownUsername: 'ashketchum' },
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('checks uniqueness on create', async () => {
    const { service, teamRepo } = makeService();

    await expect(
      service.create({
        name: 'Team New',
        seasonId: 1,
        showdownUsername: 'ashketchum',
      } as TeamInputDto),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(teamRepo.save).not.toHaveBeenCalled();
  });
});
