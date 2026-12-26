import {
  getForcedTeraTypeName,
  isTeraGeneration,
  resolveTeraEligibility,
  TeraAssignmentInput,
  TeraEligibilitySeason,
  validateTeraAssignment,
} from './tera.utils';
import { TeraEligibility } from '../entities/season-pokemon.entity';
import { TeraEligibilityMode } from '../entities/season.entity';

const TYPES = {
  Grass: { id: 5, name: 'Grass' },
  Water: { id: 3, name: 'Water' },
  Fire: { id: 2, name: 'Fire' },
  Rock: { id: 13, name: 'Rock' },
  Dragon: { id: 15, name: 'Dragon' },
  Steel: { id: 17, name: 'Steel' },
  Fairy: { id: 18, name: 'Fairy' },
  Ghost: { id: 14, name: 'Ghost' },
  Stellar: { id: 19, name: 'Stellar' },
};

const season = (overrides: Partial<TeraEligibilitySeason> = {}): TeraEligibilitySeason => ({
  teraEnabled: true,
  teraEligibilityMode: TeraEligibilityMode.OPEN,
  teraMaxPointValue: null,
  teraBannedTypes: [],
  ...overrides,
});

const sp = (
  name: string,
  pointValue: number | null,
  teraEligibility: TeraEligibility = TeraEligibility.DEFAULT,
) => ({ pointValue, teraEligibility, pokemon: { name } });

describe('isTeraGeneration', () => {
  it.each(['SV', 'Nat Dex'])('%s is tera-capable', (name) => {
    expect(isTeraGeneration(name)).toBe(true);
  });

  it.each(['Champions', 'SS', 'RB'])('%s is not tera-capable', (name) => {
    expect(isTeraGeneration(name)).toBe(false);
  });

  it('treats a missing name as not tera-capable', () => {
    expect(isTeraGeneration(undefined)).toBe(false);
  });
});

describe('getForcedTeraTypeName', () => {
  it.each([
    ['Ogerpon', 'Grass'],
    ['Ogerpon-Teal-Tera', 'Grass'],
    ['ogerpon-wellspring', 'Water'],
    ['Ogerpon-Wellspring-Tera', 'Water'],
    ['Ogerpon-Hearthflame-Tera', 'Fire'],
    ['Ogerpon-Cornerstone', 'Rock'],
    ['Terapagos', 'Stellar'],
    ['Terapagos-Terastal', 'Stellar'],
    ['Terapagos-Stellar', 'Stellar'],
  ])('%s is forced to %s', (name, type) => {
    expect(getForcedTeraTypeName(name)).toBe(type);
  });

  it.each(['Pikachu', 'Ogerponx'])('%s has no forced type', (name) => {
    expect(getForcedTeraTypeName(name)).toBeNull();
  });
});

describe('resolveTeraEligibility', () => {
  it('nothing is eligible when tera is disabled', () => {
    const s = season({ teraEnabled: false });
    for (const override of Object.values(TeraEligibility)) {
      expect(resolveTeraEligibility(s, sp('Pikachu', 5, override))).toBe(false);
    }
  });

  describe('OPEN', () => {
    const s = season();
    it('DEFAULT is eligible', () => expect(resolveTeraEligibility(s, sp('Pikachu', 5))).toBe(true));
    it('BANNED is not', () =>
      expect(resolveTeraEligibility(s, sp('Pikachu', 5, TeraEligibility.BANNED))).toBe(false));
    it('ALLOWED is eligible', () =>
      expect(resolveTeraEligibility(s, sp('Pikachu', 5, TeraEligibility.ALLOWED))).toBe(true));
  });

  describe('MAX_POINTS (max 10)', () => {
    const s = season({ teraEligibilityMode: TeraEligibilityMode.MAX_POINTS, teraMaxPointValue: 10 });
    it('pointValue 10 is eligible', () => expect(resolveTeraEligibility(s, sp('A', 10))).toBe(true));
    it('pointValue 11 is not', () => expect(resolveTeraEligibility(s, sp('A', 11))).toBe(false));
    it('pointValue 11 + ALLOWED is eligible', () =>
      expect(resolveTeraEligibility(s, sp('A', 11, TeraEligibility.ALLOWED))).toBe(true));
    it('pointValue 5 + BANNED is not', () =>
      expect(resolveTeraEligibility(s, sp('A', 5, TeraEligibility.BANNED))).toBe(false));
    it('null pointValue counts as 0', () =>
      expect(resolveTeraEligibility(s, sp('A', null))).toBe(true));
  });

  describe('CUSTOM_LIST', () => {
    const s = season({ teraEligibilityMode: TeraEligibilityMode.CUSTOM_LIST });
    it('DEFAULT is not eligible', () => expect(resolveTeraEligibility(s, sp('A', 5))).toBe(false));
    it('ALLOWED is eligible', () =>
      expect(resolveTeraEligibility(s, sp('A', 5, TeraEligibility.ALLOWED))).toBe(true));
  });

  it('Terapagos ALLOWED but Stellar banned is not eligible', () => {
    const s = season({ teraBannedTypes: [TYPES.Stellar] });
    expect(resolveTeraEligibility(s, sp('Terapagos', 10, TeraEligibility.ALLOWED))).toBe(false);
  });

  it('Ogerpon in OPEN mode with Grass banned is not eligible', () => {
    const s = season({ teraBannedTypes: [TYPES.Grass] });
    expect(resolveTeraEligibility(s, sp('Ogerpon', 10))).toBe(false);
  });
});

describe('validateTeraAssignment', () => {
  const allTypes = Object.values(TYPES);

  const input = (overrides: Partial<TeraAssignmentInput> = {}): TeraAssignmentInput => {
    const teraTypeIds = overrides.teraTypeIds ?? [TYPES.Fairy.id];
    return {
      season: {
        ...season(),
        teraMaxCaptains: 2,
        teraMaxTypesPerCaptain: 1,
      },
      seasonPokemon: sp('Garchomp', 12),
      teraTypeIds,
      foundTypes: allTypes.filter((t) => teraTypeIds.includes(t.id)),
      otherActiveCaptainCount: 0,
      ...overrides,
    };
  };

  it('accepts a valid one-type captain', () => {
    expect(validateTeraAssignment(input())).toBeNull();
  });

  it('rule 1: tera disabled', () => {
    const base = input();
    expect(validateTeraAssignment({ ...base, season: { ...base.season, teraEnabled: false } })).toBe(
      'Terastallization is not enabled for this season.',
    );
  });

  it('rule 2: ineligible pokemon', () => {
    expect(
      validateTeraAssignment(input({ seasonPokemon: sp('Garchomp', 12, TeraEligibility.BANNED) })),
    ).toMatch(/not tera-eligible/);
  });

  it('rule 3: over the captain cap', () => {
    expect(validateTeraAssignment(input({ otherActiveCaptainCount: 2 }))).toMatch(/captain/i);
  });

  it('rule 3: at cap but editing an existing captain (excluded from count) is fine', () => {
    expect(validateTeraAssignment(input({ otherActiveCaptainCount: 1 }))).toBeNull();
  });

  it('rule 3: a null cap allows 20 captains', () => {
    const base = input({ otherActiveCaptainCount: 20 });
    expect(
      validateTeraAssignment({ ...base, season: { ...base.season, teraMaxCaptains: null } }),
    ).toBeNull();
  });

  it('rule 4: zero types', () => {
    expect(validateTeraAssignment(input({ teraTypeIds: [] }))).toMatch(/at least one/);
  });

  it('rule 4: too many types', () => {
    expect(validateTeraAssignment(input({ teraTypeIds: [TYPES.Fairy.id, TYPES.Steel.id] }))).toMatch(
      /at most 1/,
    );
  });

  it('rule 4: a null type cap allows 5 types', () => {
    const ids = [TYPES.Fairy.id, TYPES.Steel.id, TYPES.Dragon.id, TYPES.Ghost.id, TYPES.Fire.id];
    const base = input({ teraTypeIds: ids });
    expect(
      validateTeraAssignment({ ...base, season: { ...base.season, teraMaxTypesPerCaptain: null } }),
    ).toBeNull();
  });

  it('rule 5: duplicate type ids', () => {
    const base = input({ teraTypeIds: [TYPES.Fairy.id, TYPES.Fairy.id] });
    expect(
      validateTeraAssignment({ ...base, season: { ...base.season, teraMaxTypesPerCaptain: null } }),
    ).toMatch(/more than once/);
  });

  it('rule 6: unknown type id', () => {
    expect(validateTeraAssignment(input({ teraTypeIds: [999], foundTypes: [] }))).toMatch(
      /not a valid/,
    );
  });

  it('rule 7: banned type', () => {
    const base = input();
    expect(
      validateTeraAssignment({
        ...base,
        season: { ...base.season, teraBannedTypes: [TYPES.Fairy] },
      }),
    ).toMatch(/banned/);
  });

  describe('rule 8: forced types', () => {
    const wellspring = sp('Ogerpon-Wellspring', 14);
    it('Ogerpon-Wellspring with [Water] is fine', () => {
      expect(
        validateTeraAssignment(input({ seasonPokemon: wellspring, teraTypeIds: [TYPES.Water.id] })),
      ).toBeNull();
    });
    it('Ogerpon-Wellspring with [Grass] is rejected', () => {
      expect(
        validateTeraAssignment(input({ seasonPokemon: wellspring, teraTypeIds: [TYPES.Grass.id] })),
      ).toMatch(/must tera into Water/);
    });
    it('Ogerpon-Wellspring with [Water, Fire] is rejected', () => {
      const base = input({ seasonPokemon: wellspring, teraTypeIds: [TYPES.Water.id, TYPES.Fire.id] });
      expect(
        validateTeraAssignment({ ...base, season: { ...base.season, teraMaxTypesPerCaptain: null } }),
      ).toMatch(/must tera into Water/);
    });
  });
});
