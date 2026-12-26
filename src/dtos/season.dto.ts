import { Expose, Type } from 'class-transformer';
import { BaseOutputDto, BaseInputDto } from './base.dto';
import {
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { IsOdd } from '../validators/is-odd.validator';
import { LeagueOutputDto } from './league.dto';
import { SeasonPokemonOutputDto } from './season-pokemon.dto';
import { TeamOutputDto } from './team.dto';
import { WeekOutputDto } from './week.dto';
import { SeasonStatus, TeraCostMode, TeraEligibilityMode } from '../entities/season.entity';
import { GenerationOutputDto } from './generation.dto';
import { PokemonTypeOutputDto } from './pokemon-type.dto';

export class SeasonOutputDto extends BaseOutputDto {
  @Expose()
  name: string;

  @Expose()
  status: SeasonStatus;

  @Expose()
  rules: string;

  @Expose()
  pointLimit: number;

  @Expose()
  maxPointValue: number;

  @Expose()
  numberOfGames: number;

  @Expose()
  numberOfWeeks: number;

  @Expose()
  minRosterSize: number;

  @Expose()
  maxRosterSize: number;

  @Expose()
  allowMultiTeamPokemon: boolean;

  @Expose()
  teraEnabled: boolean;

  @Expose()
  teraEligibilityMode: TeraEligibilityMode;

  @Expose()
  teraMaxPointValue: number | null;

  @Expose()
  teraMaxCaptains: number | null;

  @Expose()
  teraMaxTypesPerCaptain: number | null;

  @Expose()
  teraCostMode: TeraCostMode;

  @Expose()
  teraCostValue: number | null;

  @Expose()
  teraExtraTypeCost: number;

  @Expose()
  leagueId: number;

  @Expose()
  generationId: number;

  @Expose()
  @Type(() => PokemonTypeOutputDto)
  teraBannedTypes: PokemonTypeOutputDto[];

  @Expose({ groups: ['season.full'] })
  @Type(() => LeagueOutputDto)
  league: LeagueOutputDto;

  @Expose()
  @Type(() => GenerationOutputDto)
  generation: GenerationOutputDto;

  @Expose({ groups: ['season.full'] })
  @Type(() => TeamOutputDto)
  teams: TeamOutputDto[];

  @Expose({ groups: ['season.full'] })
  @Type(() => WeekOutputDto)
  weeks: WeekOutputDto[];

  @Expose({ groups: ['season.full'] })
  @Type(() => SeasonPokemonOutputDto)
  seasonPokemon: SeasonPokemonOutputDto[];
}

export class SeasonInputDto extends BaseInputDto {
  @Expose()
  @IsString()
  name: string;

  @Expose()
  @IsEnum(SeasonStatus)
  status: SeasonStatus;

  @Expose()
  @IsOptional()
  @IsString()
  rules: string;

  @Expose()
  @IsNumber()
  pointLimit: number;

  @Expose()
  @IsNumber()
  maxPointValue: number;

  @Expose()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(9)
  @IsOdd()
  numberOfGames?: number;

  @Expose()
  @IsInt()
  @Min(1)
  numberOfWeeks: number;

  @Expose()
  @IsInt()
  @Min(1)
  minRosterSize: number;

  @Expose()
  @IsInt()
  @Min(1)
  maxRosterSize: number;

  @Expose()
  @IsBoolean()
  allowMultiTeamPokemon: boolean;

  @Expose()
  @IsOptional()
  @IsBoolean()
  teraEnabled?: boolean;

  @Expose()
  @IsOptional()
  @IsEnum(TeraEligibilityMode)
  teraEligibilityMode?: TeraEligibilityMode;

  // @IsOptional() skips validation for both null and undefined, so null
  // ("no limit" / "not set") is accepted on every nullable tera field.
  @Expose()
  @IsOptional()
  @IsInt()
  @Min(1)
  teraMaxPointValue?: number | null;

  @Expose()
  @IsOptional()
  @IsInt()
  @Min(1)
  teraMaxCaptains?: number | null;

  @Expose()
  @IsOptional()
  @IsInt()
  @Min(1)
  teraMaxTypesPerCaptain?: number | null;

  @Expose()
  @IsOptional()
  @IsEnum(TeraCostMode)
  teraCostMode?: TeraCostMode;

  @Expose()
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  teraCostValue?: number | null;

  @Expose()
  @IsOptional()
  @IsInt()
  @Min(0)
  teraExtraTypeCost?: number;

  // Not @Expose()d: getWhere() builds a TypeORM filter from this DTO with
  // excludeExtraneousValues, and a non-column key there throws even when
  // undefined. The validation middleware does not rely on @Expose.
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  @ArrayUnique()
  teraBannedTypeIds?: number[];

  @Expose()
  @IsNumber()
  leagueId: number;

  @Expose()
  @IsNumber()
  generationId: number;
}
