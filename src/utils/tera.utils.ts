import { TeraEligibility } from '../entities/season-pokemon.entity';
import { TeraEligibilityMode } from '../entities/season.entity';

/**
 * Pure Terastallization (Tera Captain) rules. The frontend mirrors the same
 * eligibility / forced-type logic in `src/lib/tera.ts`, adding pricing; the
 * backend only needs eligibility and assignment validation.
 */

export const TERA_GENERATION_NAMES = ['SV', 'Nat Dex'];

export const isTeraGeneration = (name: string | null | undefined): boolean =>
  !!name && TERA_GENERATION_NAMES.includes(name);

/**
 * Pokemon whose tera type is fixed by the game. Matched on the pokemon name,
 * case-insensitive: the exact base name, or the base name followed by
 * `-Tera` / `-Terastal` / `-Stellar` (so `Ogerpon-Teal-Tera` is listed
 * explicitly, since plain `Ogerpon-Teal` does not exist).
 */
export const FORCED_TERA_TYPES: { baseNames: string[]; type: string }[] = [
  { baseNames: ['Ogerpon', 'Ogerpon-Teal'], type: 'Grass' },
  { baseNames: ['Ogerpon-Wellspring'], type: 'Water' },
  { baseNames: ['Ogerpon-Hearthflame'], type: 'Fire' },
  { baseNames: ['Ogerpon-Cornerstone'], type: 'Rock' },
  { baseNames: ['Terapagos'], type: 'Stellar' },
];

const FORCED_SUFFIXES = ['', '-tera', '-terastal', '-stellar'];

export const getForcedTeraTypeName = (pokemonName: string | null | undefined): string | null => {
  if (!pokemonName) return null;
  const name = pokemonName.trim().toLowerCase();
  for (const entry of FORCED_TERA_TYPES) {
    for (const base of entry.baseNames) {
      if (FORCED_SUFFIXES.some((suffix) => name === base.toLowerCase() + suffix)) {
        return entry.type;
      }
    }
  }
  return null;
};

export interface TeraTypeLike {
  id: number;
  name: string;
}

export interface TeraEligibilitySeason {
  teraEnabled: boolean;
  teraEligibilityMode: TeraEligibilityMode;
  teraMaxPointValue: number | null;
  teraBannedTypes?: TeraTypeLike[] | null;
}

export interface TeraEligibilitySeasonPokemon {
  pointValue: number | null;
  teraEligibility?: TeraEligibility | null;
  pokemon?: { name: string } | null;
}

const isBannedTypeName = (season: TeraEligibilitySeason, typeName: string): boolean =>
  (season.teraBannedTypes ?? []).some((t) => t.name.toLowerCase() === typeName.toLowerCase());

export const resolveTeraEligibility = (
  season: TeraEligibilitySeason,
  seasonPokemon: TeraEligibilitySeasonPokemon,
): boolean => {
  if (!season.teraEnabled) return false;

  const forced = getForcedTeraTypeName(seasonPokemon.pokemon?.name);
  if (forced && isBannedTypeName(season, forced)) return false;

  const override = seasonPokemon.teraEligibility ?? TeraEligibility.DEFAULT;
  if (override === TeraEligibility.ALLOWED) return true;
  if (override === TeraEligibility.BANNED) return false;

  switch (season.teraEligibilityMode) {
    case TeraEligibilityMode.MAX_POINTS:
      return (seasonPokemon.pointValue ?? 0) <= (season.teraMaxPointValue ?? 0);
    case TeraEligibilityMode.CUSTOM_LIST:
      return false;
    case TeraEligibilityMode.OPEN:
    default:
      return true;
  }
};

export interface TeraAssignmentSeason extends TeraEligibilitySeason {
  teraMaxCaptains: number | null;
  teraMaxTypesPerCaptain: number | null;
}

export interface TeraAssignmentInput {
  season: TeraAssignmentSeason;
  seasonPokemon: TeraEligibilitySeasonPokemon;
  /** The requested tera type ids, as sent. */
  teraTypeIds: number[];
  /** Active `pokemon_type` rows whose id is in `teraTypeIds`. */
  foundTypes: TeraTypeLike[];
  /** Active captain rows on the same team, excluding the row being written. */
  otherActiveCaptainCount: number;
}

/**
 * Validates making a roster row an active Tera Captain with the given types.
 * Returns the first error message, or null when the assignment is valid.
 */
export const validateTeraAssignment = (input: TeraAssignmentInput): string | null => {
  const { season, seasonPokemon, teraTypeIds, foundTypes, otherActiveCaptainCount } = input;
  const pokemonName = seasonPokemon.pokemon?.name ?? 'This pokemon';

  // 1
  if (!season.teraEnabled) {
    return 'Terastallization is not enabled for this season.';
  }

  // 2
  if (!resolveTeraEligibility(season, seasonPokemon)) {
    return `${pokemonName} is not tera-eligible this season.`;
  }

  // 3
  if (season.teraMaxCaptains != null && otherActiveCaptainCount >= season.teraMaxCaptains) {
    return `This team already has the maximum of ${season.teraMaxCaptains} tera captain${
      season.teraMaxCaptains === 1 ? '' : 's'
    }.`;
  }

  // 4
  if (teraTypeIds.length === 0) {
    return 'A tera captain needs at least one tera type.';
  }
  if (season.teraMaxTypesPerCaptain != null && teraTypeIds.length > season.teraMaxTypesPerCaptain) {
    return `A tera captain can have at most ${season.teraMaxTypesPerCaptain} tera type${
      season.teraMaxTypesPerCaptain === 1 ? '' : 's'
    }.`;
  }

  // 5
  if (new Set(teraTypeIds).size !== teraTypeIds.length) {
    return 'A tera type is listed more than once.';
  }

  // 6
  const byId = new Map(foundTypes.map((t) => [t.id, t]));
  const unknown = teraTypeIds.filter((id) => !byId.has(id));
  if (unknown.length > 0) {
    return `Tera type id ${unknown.join(', ')} is not a valid type.`;
  }

  // 7
  const chosen = teraTypeIds.map((id) => byId.get(id) as TeraTypeLike);
  const banned = chosen.filter((t) => isBannedTypeName(season, t.name));
  if (banned.length > 0) {
    return `Tera type ${banned.map((t) => t.name).join(', ')} is banned this season.`;
  }

  // 8
  const forced = getForcedTeraTypeName(seasonPokemon.pokemon?.name);
  if (forced && (chosen.length !== 1 || chosen[0].name.toLowerCase() !== forced.toLowerCase())) {
    return `${pokemonName} must tera into ${forced} only.`;
  }

  return null;
};
