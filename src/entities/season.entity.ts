import {
  Column,
  Entity,
  JoinColumn,
  JoinTable,
  ManyToMany,
  ManyToOne,
  OneToMany,
  Unique,
} from 'typeorm';
import { League } from './league.entity';
import { SeasonPokemon } from './season-pokemon.entity';
import { Week } from './week.entity';
import { Team } from './team.entity';
import { BaseApplicationEntity } from './base-application.entity';
import { Generation } from './generation.entity';
import { TeamBuild } from './team-build.entity';
import { PokemonType } from './pokemon-type.entity';

export enum SeasonStatus {
  PRE_DRAFT = 'PRE_DRAFT',
  DRAFT = 'DRAFT',
  PRE_SEASON = 'PRE_SEASON',
  REGULAR_SEASON = 'REGULAR_SEASON',
  POST_SEASON = 'POST_SEASON',
  PLAYOFFS = 'PLAYOFFS',
}

export enum TeraEligibilityMode {
  OPEN = 'OPEN',
  MAX_POINTS = 'MAX_POINTS',
  CUSTOM_LIST = 'CUSTOM_LIST',
}

export enum TeraCostMode {
  NONE = 'NONE',
  MULTIPLIER = 'MULTIPLIER',
  FLAT_ADD = 'FLAT_ADD',
}

@Entity('season')
@Unique(['name', 'leagueId'])
export class Season extends BaseApplicationEntity {
  @Column()
  name: string;

  @Column({
    type: 'enum',
    enum: SeasonStatus,
    default: SeasonStatus.PRE_DRAFT,
  })
  status: SeasonStatus;

  @Column({ nullable: true })
  rules: string;

  @Column()
  pointLimit: number;

  @Column()
  maxPointValue: number;

  @Column({ default: 3 })
  numberOfGames: number;

  @Column({ default: 10 })
  numberOfWeeks: number;

  @Column()
  minRosterSize: number;

  @Column()
  maxRosterSize: number;

  @Column({ default: false })
  allowMultiTeamPokemon: boolean;

  @Column({ default: false })
  teraEnabled: boolean;

  @Column({
    type: 'enum',
    enum: TeraEligibilityMode,
    default: TeraEligibilityMode.OPEN,
  })
  teraEligibilityMode: TeraEligibilityMode;

  @Column({ type: 'int', nullable: true })
  teraMaxPointValue: number | null;

  @Column({ type: 'int', nullable: true })
  teraMaxCaptains: number | null;

  @Column({ type: 'int', nullable: true, default: 1 })
  teraMaxTypesPerCaptain: number | null;

  @Column({
    type: 'enum',
    enum: TeraCostMode,
    default: TeraCostMode.NONE,
  })
  teraCostMode: TeraCostMode;

  // pg returns numeric columns as strings; read them back as numbers.
  @Column({
    type: 'numeric',
    precision: 6,
    scale: 2,
    nullable: true,
    transformer: {
      to: (v?: number | null) => v,
      from: (v: string | null) => (v == null ? null : Number(v)),
    },
  })
  teraCostValue: number | null;

  @Column({ type: 'int', default: 0 })
  teraExtraTypeCost: number;

  @Column()
  leagueId: number;

  @Column()
  generationId: number;

  @ManyToOne(() => League, (league) => league.seasons, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'league_id' })
  league: League;

  @ManyToOne(() => Generation, (generation) => generation.seasons, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'generation_id' })
  generation: Generation;

  @OneToMany(() => Team, (team) => team.season)
  teams: Team[];

  @OneToMany(() => Week, (week) => week.season)
  weeks: Week[];

  @OneToMany(() => SeasonPokemon, (seasonPokemon) => seasonPokemon.season)
  seasonPokemon: SeasonPokemon[];

  @OneToMany(() => TeamBuild, (teamBuild) => teamBuild.season)
  teamBuilds: TeamBuild[];

  @ManyToMany(() => PokemonType)
  @JoinTable({
    name: 'season_tera_banned_types',
    joinColumn: { name: 'season_id' },
    inverseJoinColumn: { name: 'pokemon_type_id' },
  })
  teraBannedTypes: PokemonType[];
}
