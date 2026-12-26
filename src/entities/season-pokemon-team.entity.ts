import { Column, Entity, JoinColumn, JoinTable, ManyToMany, ManyToOne, Unique } from 'typeorm';
import { SeasonPokemon } from './season-pokemon.entity';
import { Team } from './team.entity';
import { BaseApplicationEntity } from './base-application.entity';
import { PokemonType } from './pokemon-type.entity';

@Entity('season_pokemon_team')
@Unique(['seasonPokemonId', 'teamId'])
export class SeasonPokemonTeam extends BaseApplicationEntity {
  @Column()
  seasonPokemonId: number;

  @Column()
  teamId: number;

  @Column({ default: false })
  isTeraCaptain: boolean;

  @ManyToOne(() => SeasonPokemon, (seasonPokemon) => seasonPokemon.seasonPokemonTeams, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'season_pokemon_id' })
  seasonPokemon: SeasonPokemon;

  @ManyToOne(() => Team, (team) => team.seasonPokemonTeams, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'team_id' })
  team: Team;

  @ManyToMany(() => PokemonType)
  @JoinTable({
    name: 'season_pokemon_team_tera_types',
    joinColumn: { name: 'season_pokemon_team_id' },
    inverseJoinColumn: { name: 'pokemon_type_id' },
  })
  teraTypes: PokemonType[];
}
