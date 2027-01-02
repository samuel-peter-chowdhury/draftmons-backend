import { Entity, Column, OneToMany } from 'typeorm';
import { BaseApplicationEntity } from './base-application.entity';
import { LeagueUser } from './league-user.entity';
import { Team } from './team.entity';
import { TeamBuild } from './team-build.entity';

@Entity('user')
export class User extends BaseApplicationEntity {
  @Column({ type: 'varchar', nullable: true })
  firstName: string | null;

  @Column({ type: 'varchar', nullable: true })
  lastName: string | null;

  @Column({ type: 'varchar', unique: true, nullable: true })
  email: string | null;

  @Column({ default: false })
  isAdmin: boolean;

  @Column({ type: 'varchar', nullable: true, unique: true })
  googleId: string | null;

  @Column({ nullable: true })
  showdownUsername: string;

  @Column({ type: 'varchar', nullable: true })
  discordUsername: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true, unique: true })
  discordId: string | null;

  @Column({ nullable: true })
  timezone: string;

  @Column({ type: 'varchar', nullable: true })
  avatarUrl: string | null;

  @OneToMany(() => LeagueUser, (leagueUser) => leagueUser.user)
  leagueUsers: LeagueUser[];

  @OneToMany(() => Team, (team) => team.user)
  teams: Team[];

  @OneToMany(() => TeamBuild, (teamBuild) => teamBuild.user)
  teamBuilds: TeamBuild[];
}
