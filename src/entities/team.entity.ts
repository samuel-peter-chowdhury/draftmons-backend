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
import { Season } from './season.entity';
import { User } from './user.entity';
import { Game } from './game.entity';
import { BaseApplicationEntity } from './base-application.entity';
import { Match } from './match.entity';
import { SeasonPokemonTeam } from './season-pokemon-team.entity';

@Entity('team')
@Unique(['name', 'seasonId'])
export class Team extends BaseApplicationEntity {
  @Column()
  name: string;

  @Column()
  seasonId: number;

  @Column({ nullable: true })
  userId: number | null;

  @Column({ type: 'int', nullable: true })
  skillLevel: number | null;

  @Column({ type: 'varchar', nullable: true })
  logoUrl: string | null;

  // Fallback identity for replay matching when the team has no owner, or the owner
  // has no Showdown username. 18 = Showdown's maximum username length.
  @Column({ type: 'varchar', length: 18, nullable: true })
  showdownUsername: string | null;

  @ManyToOne(() => Season, (season) => season.teams, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'season_id' })
  season: Season;

  @ManyToOne(() => User, (user) => user.teams, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'user_id' })
  user: User | null;

  @OneToMany(() => SeasonPokemonTeam, (seasonPokemonTeam) => seasonPokemonTeam.team)
  seasonPokemonTeams: SeasonPokemonTeam[];

  @OneToMany(() => Game, (game) => game.losingTeam)
  lostGames: Game[];

  @OneToMany(() => Game, (game) => game.winningTeam)
  wonGames: Game[];

  @ManyToMany(() => Match, (match) => match.teams)
  @JoinTable({
    name: 'team_matches',
    joinColumn: {
      name: 'team_id',
      referencedColumnName: 'id',
    },
    inverseJoinColumn: {
      name: 'match_id',
      referencedColumnName: 'id',
    },
  })
  matches: Match[];

  @OneToMany(() => Match, (match) => match.losingTeam)
  lostMatches: Match[];

  @OneToMany(() => Match, (match) => match.winningTeam)
  wonMatches: Match[];
}
