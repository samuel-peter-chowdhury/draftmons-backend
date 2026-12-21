import { normalizePokemonName } from './pokemon-name.utils';
import { toID } from './showdown-id.utils';

export type PokemonMatchResult<T> =
  | { kind: 'resolved'; match: T }
  | { kind: 'ambiguous'; matches: T[] }
  | { kind: 'none' };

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

function toResult<T>(hits: T[]): PokemonMatchResult<T> {
  if (hits.length === 1) return { kind: 'resolved', match: hits[0] };
  return { kind: 'ambiguous', matches: hits };
}

/**
 * Matches a replay Pokémon name against a draft pool.
 *
 * 1. Exact key match — always wins when present.
 * 2. Hyphen-boundary prefix match in either direction, so a replay's 'Palafin'
 *    finds a drafted 'Palafin-Hero' and 'Lucario-Mega' finds 'Lucario'. Because
 *    the prefix must end at a hyphen, 'Mew' never matches 'Mewtwo'.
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
    .filter(({ key }) => key && (key.startsWith(`${r}-`) || r.startsWith(`${key}-`)))
    .map(({ item }) => item);
  if (prefix.length > 0) return toResult(prefix);

  return { kind: 'none' };
}
