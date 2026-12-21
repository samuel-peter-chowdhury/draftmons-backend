import { Expose, Type } from 'class-transformer';
import { BaseOutputDto, BaseInputDto } from './base.dto';
import { IsInt, IsNumber, IsOptional, IsString, IsUrl, Max, MaxLength, Min } from 'class-validator';
import { SeasonOutputDto } from './season.dto';
import { SeasonPokemonTeamOutputDto } from './season-pokemon-team.dto';
import { GameOutputDto } from './game.dto';
import { UserOutputDto } from './user.dto';
import { MatchOutputDto } from './match.dto';

export class TeamOutputDto extends BaseOutputDto {
  @Expose()
  name: string;

  @Expose()
  seasonId: number;

  @Expose()
  userId: number | null;

  @Expose()
  skillLevel: number | null;

  @Expose()
  logoUrl: string | null;

  @Expose()
  showdownUsername: string | null;

  @Expose({ groups: ['team.full'] })
  @Type(() => SeasonOutputDto)
  season: SeasonOutputDto;

  @Expose({ groups: ['team.full', 'season.full'] })
  @Type(() => UserOutputDto)
  user: UserOutputDto | null;

  @Expose({ groups: ['team.full'] })
  @Type(() => SeasonPokemonTeamOutputDto)
  seasonPokemonTeams: SeasonPokemonTeamOutputDto[];

  @Expose({ groups: ['team.full'] })
  @Type(() => GameOutputDto)
  lostGames: GameOutputDto[];

  @Expose({ groups: ['team.full'] })
  @Type(() => GameOutputDto)
  wonGames: GameOutputDto[];

  @Expose({ groups: ['team.full'] })
  @Type(() => MatchOutputDto)
  matches: MatchOutputDto[];

  @Expose({ groups: ['team.full'] })
  @Type(() => MatchOutputDto)
  lostMatches: MatchOutputDto[];

  @Expose({ groups: ['team.full'] })
  @Type(() => MatchOutputDto)
  wonMatches: MatchOutputDto[];
}

export class TeamInputDto extends BaseInputDto {
  @Expose()
  @IsString()
  name: string;

  @Expose()
  @IsNumber()
  seasonId: number;

  @Expose()
  @IsOptional()
  @IsNumber()
  userId?: number | null;

  @Expose()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  skillLevel?: number;

  @Expose()
  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true })
  logoUrl?: string | null;

  @Expose()
  @IsOptional()
  @IsString()
  @MaxLength(18)
  showdownUsername?: string | null;
}
