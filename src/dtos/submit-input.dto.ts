import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { BaseInputDto } from './base.dto';

// ---------------------------------------------------------------------------
// Nested DTOs — plain classes (not extending BaseInputDto), mirroring the
// plain nested DTO pattern in match-analysis.dto.ts (StatPreviewDto, etc.)
// ---------------------------------------------------------------------------

export class SubmitStatInputDto {
  @IsNumber()
  seasonPokemonId: number;

  @IsNumber()
  @Min(0)
  directKills: number;

  @IsNumber()
  @Min(0)
  indirectKills: number;

  @IsNumber()
  @Min(0)
  deaths: number;
}

export class SubmitGameInputDto {
  @IsInt()
  @Min(1)
  gameNumber: number;

  @IsUrl()
  replayLink: string;

  @IsNumber()
  winningTeamId: number;

  @IsNumber()
  losingTeamId: number;

  @IsNumber()
  @Min(0)
  differential: number;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => SubmitStatInputDto)
  stats: SubmitStatInputDto[];
}

/**
 * A replay name the preview proposed saving as a team's Showdown username (the
 * team was matched by roster or a manual pick and had no username yet). Shared
 * with ManualSubmitInputDto. The service re-checks every condition and skips
 * silently when one fails — it never overwrites an existing name.
 */
export class LearnedUsernameInputDto {
  @IsNumber()
  teamId: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(18)
  showdownUsername: string;
}

// ---------------------------------------------------------------------------
// Top-level DTO — extends BaseInputDto (slim resolved-IDs submit contract D-01)
// ---------------------------------------------------------------------------

export class SubmitInputDto extends BaseInputDto {
  @IsNumber()
  seasonId: number;

  @IsNumber()
  matchId: number;

  @IsBoolean()
  confirmOverwrite: boolean;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => SubmitGameInputDto)
  games: SubmitGameInputDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => LearnedUsernameInputDto)
  learnedUsernames?: LearnedUsernameInputDto[];
}
