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
    const result = match('Necrozma', ['Necrozma-Dawn-Wings', 'Necrozma-Dusk-Mane']);
    expect(result.kind).toBe('ambiguous');
    expect(result.kind === 'ambiguous' && result.matches).toHaveLength(2);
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
