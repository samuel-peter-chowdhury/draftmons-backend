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
 * Deliberately excludes formes leagues draft as separate picks: regional and
 * other out-of-battle formes (Alola, Galar, Hisui, Paldea, Therian,
 * Dawn-Wings…) and Zacian/Zamazenta-Crowned, which is item-triggered in battle
 * but priced as its own pick. Ninetales-Alola must never resolve to Ninetales.
 */
export const BATTLE_ONLY_FORME_SUFFIXES: ReadonlySet<string> = new Set([
  'mega', // Mega Evolution, incl. -X / -Y
  'primal', // Groudon / Kyogre
  'gmax',
  'eternamax',
  'hero', // Palafin
  'complete', // Zygarde (50% with Power Construct)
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
 * Purely cosmetic formes — same stats, typing and abilities as the base species —
 * that the replay parser's `misnomers` list does not already fold away. Leagues
 * draft these as the base species (or vice versa), so they match either way.
 *
 * Keyed per species on purpose: a global suffix list would be unsafe, since
 * 'white' must not match Kyurem-White and 'alola' must not match Ninetales-Alola
 * (Pikachu-Alola, by contrast, is just a cap).
 */
const COSMETIC_FORMES: [species: string, suffixes: string[]][] = [
  ['Tatsugiri', ['Droopy', 'Stretchy']],
  ['Sinistea', ['Antique']],
  ['Polteageist', ['Antique']],
  ['Poltchageist', ['Artisan']],
  ['Sinistcha', ['Masterpiece']],
  ['Magearna', ['Original']],
  ['Maushold', ['Four']],
  ['Dudunsparce', ['Three-Segment']],
  ['Zarude', ['Dada']],
  ['Shellos', ['East']],
  ['Deerling', ['Summer', 'Autumn', 'Winter']],
  ['Sawsbuck', ['Summer', 'Autumn', 'Winter']],
  ['Flabébé', ['Blue', 'Orange', 'White', 'Yellow']],
  ['Floette', ['Blue', 'Orange', 'White', 'Yellow']],
  ['Minior', ['Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Indigo', 'Violet']],
  ['Pikachu', ['Original', 'Hoenn', 'Sinnoh', 'Unova', 'Kalos', 'Alola', 'Partner', 'World']],
];

/** Match keys: species key → the full suffix keys that are cosmetic for it. */
const COSMETIC_SUFFIXES_BY_SPECIES: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  COSMETIC_FORMES.map(([species, suffixes]) => [
    pokemonMatchKey(species),
    new Set(suffixes.map(pokemonMatchKey)),
  ]),
);

/**
 * True when `longer` is `shorter` plus a hyphenated suffix naming a forme that
 * is the same draft pick: a battle-only forme (first suffix segment), or a
 * cosmetic forme of that exact species. The hyphen boundary keeps 'Mew' from
 * matching 'Mewtwo'.
 */
function isSamePickFormeOf(longer: string, shorter: string): boolean {
  if (!longer.startsWith(`${shorter}-`)) return false;
  const suffix = longer.slice(shorter.length + 1);
  if (BATTLE_ONLY_FORME_SUFFIXES.has(suffix.split('-')[0])) return true;
  return COSMETIC_SUFFIXES_BY_SPECIES.get(shorter)?.has(suffix) ?? false;
}

function toResult<T>(hits: T[]): PokemonMatchResult<T> {
  if (hits.length === 1) return { kind: 'resolved', match: hits[0] };
  return { kind: 'ambiguous', matches: hits };
}

/**
 * Matches a replay Pokémon name against a draft pool.
 *
 * 1. Exact key match — always wins when present.
 * 2. Same-pick forme match in either direction, so a replay's 'Palafin' finds a
 *    drafted 'Palafin-Hero', 'Lucario-Mega' finds 'Lucario', and
 *    'Tatsugiri-Droopy' finds 'Tatsugiri'. The suffix must be a battle-only
 *    forme or a cosmetic forme of that species, so a regional forme
 *    ('Ninetales-Alola' vs 'Ninetales') never matches, and the prefix must end
 *    at a hyphen, so 'Mew' never matches 'Mewtwo'.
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
    .filter(({ key }) => key && (isSamePickFormeOf(key, r) || isSamePickFormeOf(r, key)))
    .map(({ item }) => item);
  if (prefix.length > 0) return toResult(prefix);

  return { kind: 'none' };
}
