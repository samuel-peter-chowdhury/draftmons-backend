import { normalizePokemonName } from './pokemon-name.utils';
import { toID } from './showdown-id.utils';

export type PokemonMatchResult<T> =
  { kind: 'resolved'; match: T } | { kind: 'ambiguous'; matches: T[] } | { kind: 'none' };

/**
 * Normalizes a Pokémon name into a hyphen-delimited match key: the Tera suffix
 * is stripped, then each hyphen segment is toID()'d on its own so the forme
 * boundaries survive ('Palafin-Hero' → 'palafin-hero', 'Mr. Mime' → 'mrmime').
 * Plain toID() would erase the hyphens and with them the prefix boundary rule.
 */
export function pokemonMatchKey(name: string): string {
  return normalizePokemonName(name)
    .split('-')
    .map(toID)
    .filter((segment) => segment.length > 0)
    .join('-');
}

/**
 * Formes a Pokémon only takes on *during* a battle — the replay can show them
 * even though the team drafted the base species, or vice versa. Matched against
 * the first hyphen segment of the extra suffix, so 'mega' covers Mega-X/-Y too.
 *
 * Deliberately excludes regional and other out-of-battle formes (Alola, Galar,
 * Hisui, Paldea, Therian, Dawn-Wings, Crowned…): leagues draft those as
 * separate picks, so Ninetales-Alola must never resolve to a drafted Ninetales.
 */
export const BATTLE_ONLY_FORME_SUFFIXES: ReadonlySet<string> = new Set([
  'mega', // Mega Evolution, incl. -X / -Y
  'primal', // Groudon / Kyogre
  'gmax',
  'eternamax',
  'hero', // Palafin
  'ultra', // Necrozma
  'complete', // Zygarde
  'school', // Wishiwashi
  'busted', // Mimikyu
  'blade', // Aegislash
  'zen', // Darmanitan (incl. Darmanitan-Galar-Zen vs drafted Darmanitan-Galar)
  'meteor', // Minior
  'pirouette', // Meloetta
  'sunshine', // Cherrim
  'sunny', // Castform
  'rainy',
  'snowy',
  'noice', // Eiscue
  'hangry', // Morpeko
  'gulping', // Cramorant
  'gorging',
  'terastal', // Terapagos
  'stellar',
  'tera', // Ogerpon-<Mask>-Tera
]);

/**
 * True when `longer` is `shorter` plus a hyphenated suffix that begins with a
 * battle-only forme. The hyphen boundary keeps 'Mew' from matching 'Mewtwo'.
 */
function isBattleFormeOf(longer: string, shorter: string): boolean {
  if (!longer.startsWith(`${shorter}-`)) return false;
  const firstSuffixSegment = longer.slice(shorter.length + 1).split('-')[0];
  return BATTLE_ONLY_FORME_SUFFIXES.has(firstSuffixSegment);
}

function toResult<T>(hits: T[]): PokemonMatchResult<T> {
  if (hits.length === 1) return { kind: 'resolved', match: hits[0] };
  return { kind: 'ambiguous', matches: hits };
}

/**
 * Matches a replay Pokémon name against a draft pool.
 *
 * 1. Exact key match — always wins when present.
 * 2. Battle-only forme match in either direction, so a replay's 'Palafin'
 *    finds a drafted 'Palafin-Hero' and 'Lucario-Mega' finds 'Lucario'. The
 *    suffix must start with a BATTLE_ONLY_FORME_SUFFIXES entry, so a regional
 *    forme ('Ninetales-Alola' vs 'Ninetales') never matches, and the prefix
 *    must end at a hyphen, so 'Mew' never matches 'Mewtwo'.
 *
 * One hit is 'resolved', two or more are 'ambiguous', zero is 'none'.
 */
export function matchPokemonInPool<T>(
  rawName: string,
  pool: T[],
  getName: (item: T) => string,
): PokemonMatchResult<T> {
  const r = pokemonMatchKey(rawName);
  if (!r) return { kind: 'none' };

  const keyed = pool.map((item) => ({ item, key: pokemonMatchKey(getName(item)) }));

  const exact = keyed.filter(({ key }) => key === r).map(({ item }) => item);
  if (exact.length > 0) return toResult(exact);

  const prefix = keyed
    .filter(({ key }) => key && (isBattleFormeOf(key, r) || isBattleFormeOf(r, key)))
    .map(({ item }) => item);
  if (prefix.length > 0) return toResult(prefix);

  return { kind: 'none' };
}
