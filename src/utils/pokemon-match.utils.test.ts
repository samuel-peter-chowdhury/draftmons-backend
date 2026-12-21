import { matchPokemonInPool, pokemonMatchKey } from './pokemon-match.utils';

const match = (raw: string, pool: string[]) => matchPokemonInPool(raw, pool, (n) => n);

describe('pokemonMatchKey', () => {
  it('keeps hyphen boundaries between toID-normalized segments', () => {
    expect(pokemonMatchKey('Palafin-Hero')).toBe('palafin-hero');
    expect(pokemonMatchKey('Porygon-Z')).toBe('porygon-z');
  });

  it('strips punctuation and spaces inside a segment', () => {
    expect(pokemonMatchKey('Mr. Mime')).toBe('mrmime');
  });

  it('drops the cosmetic Tera suffix', () => {
    expect(pokemonMatchKey('Charizard-Tera-Fire')).toBe('charizard');
  });
});

describe('matchPokemonInPool', () => {
  it('resolves an exact name', () => {
    expect(match('Garchomp', ['Garchomp'])).toEqual({ kind: 'resolved', match: 'Garchomp' });
  });

  it('resolves a shorter replay name to a drafted forme (prefix)', () => {
    expect(match('Palafin', ['Palafin-Hero'])).toEqual({ kind: 'resolved', match: 'Palafin-Hero' });
    expect(match('Lucario', ['Lucario-Mega', 'Garchomp'])).toEqual({
      kind: 'resolved',
      match: 'Lucario-Mega',
    });
  });

  it('resolves a longer replay name to a drafted base forme (prefix)', () => {
    expect(match('Lucario-Mega', ['Lucario'])).toEqual({ kind: 'resolved', match: 'Lucario' });
    expect(match('Palafin-Hero', ['Palafin'])).toEqual({ kind: 'resolved', match: 'Palafin' });
  });

  it('prefers an exact hit over a prefix hit', () => {
    expect(match('Lucario', ['Lucario', 'Lucario-Mega'])).toEqual({
      kind: 'resolved',
      match: 'Lucario',
    });
  });

  it('only prefix-matches at a hyphen boundary', () => {
    expect(match('Mew', ['Mewtwo'])).toEqual({ kind: 'none' });
    expect(match('Porygon', ['Porygon2'])).toEqual({ kind: 'none' });
    expect(match('Porygon2', ['Porygon'])).toEqual({ kind: 'none' });
  });

  it('reports every prefix hit when more than one forme matches', () => {
    const result = match('Charizard', ['Charizard-Mega-X', 'Charizard-Mega-Y']);
    expect(result.kind).toBe('ambiguous');
    expect(result.kind === 'ambiguous' && result.matches).toHaveLength(2);
  });

  it('matches every battle-only forme family, including multi-segment suffixes', () => {
    expect(match('Charizard-Mega-X', ['Charizard'])).toEqual({
      kind: 'resolved',
      match: 'Charizard',
    });
    expect(match('Darmanitan-Galar-Zen', ['Darmanitan-Galar'])).toEqual({
      kind: 'resolved',
      match: 'Darmanitan-Galar',
    });
    expect(match('Ogerpon-Wellspring-Tera', ['Ogerpon-Wellspring'])).toEqual({
      kind: 'resolved',
      match: 'Ogerpon-Wellspring',
    });
    expect(match('Mimikyu-Busted', ['Mimikyu'])).toEqual({ kind: 'resolved', match: 'Mimikyu' });
  });

  it('never matches a regional or other out-of-battle forme to its base species', () => {
    expect(match('Ninetales-Alola', ['Ninetales'])).toEqual({ kind: 'none' });
    expect(match('Ninetales', ['Ninetales-Alola'])).toEqual({ kind: 'none' });
    expect(match('Tauros-Paldea-Aqua', ['Tauros'])).toEqual({ kind: 'none' });
    expect(match('Typhlosion-Hisui', ['Typhlosion'])).toEqual({ kind: 'none' });
    expect(match('Landorus-Therian', ['Landorus'])).toEqual({ kind: 'none' });
    expect(match('Necrozma', ['Necrozma-Dawn-Wings'])).toEqual({ kind: 'none' });
  });

  it('matches cosmetic formes of their own species, in either direction', () => {
    expect(match('Tatsugiri-Droopy', ['Tatsugiri'])).toEqual({
      kind: 'resolved',
      match: 'Tatsugiri',
    });
    expect(match('Tatsugiri', ['Tatsugiri-Stretchy'])).toEqual({
      kind: 'resolved',
      match: 'Tatsugiri-Stretchy',
    });
    expect(match('Polteageist-Antique', ['Polteageist'])).toEqual({
      kind: 'resolved',
      match: 'Polteageist',
    });
    expect(match('Dudunsparce-Three-Segment', ['Dudunsparce'])).toEqual({
      kind: 'resolved',
      match: 'Dudunsparce',
    });
    expect(match('Flabébé-Blue', ['Flabébé'])).toEqual({ kind: 'resolved', match: 'Flabébé' });
    expect(match('Pikachu-Alola', ['Pikachu'])).toEqual({ kind: 'resolved', match: 'Pikachu' });
  });

  it('keeps cosmetic suffixes scoped to their species', () => {
    // 'White' is cosmetic for Flabébé, not Kyurem; 'Alola' is a Pikachu cap, not a regional pass.
    expect(match('Kyurem-White', ['Kyurem'])).toEqual({ kind: 'none' });
    expect(match('Raichu-Alola', ['Raichu'])).toEqual({ kind: 'none' });
    // 'Original' is cosmetic for Magearna and Pikachu only.
    expect(match('Magearna-Original', ['Magearna'])).toEqual({
      kind: 'resolved',
      match: 'Magearna',
    });
    expect(match('Necrozma-Ultra', ['Necrozma'])).toEqual({ kind: 'none' });
  });

  it('does not let a battle forme bridge a regional forme to the base species', () => {
    expect(match('Darmanitan-Galar-Zen', ['Darmanitan'])).toEqual({ kind: 'none' });
  });

  it('reports every exact hit when the pool holds duplicates', () => {
    const result = match('Garchomp', ['Garchomp', 'Garchomp']);
    expect(result.kind).toBe('ambiguous');
  });

  it('ignores the Tera suffix when matching', () => {
    expect(match('Charizard-Tera-Fire', ['Charizard'])).toEqual({
      kind: 'resolved',
      match: 'Charizard',
    });
  });

  it('returns none for an empty raw name', () => {
    expect(match('', ['Garchomp'])).toEqual({ kind: 'none' });
  });
});
