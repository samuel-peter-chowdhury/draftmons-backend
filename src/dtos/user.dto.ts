import { Expose, Transform, Type } from 'class-transformer';
import { BaseOutputDto, BaseInputDto } from './base.dto';
import { IsBoolean, IsOptional, IsString, IsUrl } from 'class-validator';
import { LeagueUserOutputDto } from './league-user.dto';
import { TeamOutputDto } from './team.dto';

export class UserOutputDto extends BaseOutputDto {
  @Expose()
  firstName: string;

  @Expose()
  lastName: string;

  @Expose()
  email: string | null;

  @Expose()
  isAdmin: boolean;

  @Expose({ groups: ['user.private'] })
  googleId: string;

  @Expose()
  showdownUsername: string;

  @Expose()
  discordUsername: string;

  @Expose({ groups: ['user.private'] })
  discordId: string;

  @Expose()
  @Transform(({ obj }) => !!obj.discordId)
  hasDiscordLinked: boolean;

  @Expose()
  @Transform(({ obj }) => !!obj.googleId)
  hasGoogleLinked: boolean;

  @Expose()
  timezone: string;

  @Expose()
  avatarUrl: string | null;

  @Expose({ groups: ['user.full'] })
  @Type(() => LeagueUserOutputDto)
  leagueUsers: LeagueUserOutputDto[];

  @Expose({ groups: ['user.full'] })
  @Type(() => TeamOutputDto)
  teams: TeamOutputDto[];
}

export class UserInputDto extends BaseInputDto {
  @Expose()
  @IsOptional()
  @IsString()
  firstName: string;

  @Expose()
  @IsOptional()
  @IsString()
  lastName: string;

  @Expose()
  @IsOptional()
  @IsString()
  email: string | null;

  @Expose()
  @IsOptional()
  @IsString()
  googleId: string;

  @Expose()
  @IsOptional()
  @IsString()
  showdownUsername: string;

  @Expose()
  @IsOptional()
  @IsString()
  discordUsername: string;

  @Expose()
  @IsOptional()
  @IsString()
  discordId: string;

  @Expose()
  @IsOptional()
  @IsString()
  timezone: string;

  @Expose()
  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true })
  avatarUrl?: string | null;
}

export class AdminUserRoleDto {
  @IsBoolean()
  isAdmin: boolean;
}
