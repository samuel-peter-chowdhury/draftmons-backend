import { Expose, Type } from 'class-transformer';
import { BaseOutputDto, BaseInputDto } from './base.dto';
import { IsEnum, IsInt, IsNumber, IsOptional, IsString, Min } from 'class-validator';
import { PokemonOutputDto } from './pokemon.dto';
import { GameStatOutputDto } from './game-stat.dto';
import { SeasonOutputDto } from './season.dto';
import { SeasonPokemonTeamOutputDto } from './season-pokemon-team.dto';
import { TeraEligibility } from '../entities/season-pokemon.entity';

export class SeasonPokemonOutputDto extends BaseOutputDto {
  @Expose()
  seasonId: number;

  @Expose()
  pokemonId: number;

  @Expose()
  condition: string;

  @Expose()
  pointValue: number;

  @Expose()
  teraEligibility: TeraEligibility;

  @Expose()
  teraPointValue: number | null;

  @Expose({ groups: ['seasonPokemon.full'] })
  @Type(() => SeasonOutputDto)
  season: SeasonOutputDto;

  @Expose({ groups: ['seasonPokemon.full', 'team.full', 'seasonPokemonTeam.full'] })
  @Type(() => PokemonOutputDto)
  pokemon: PokemonOutputDto;

  @Expose({ groups: ['seasonPokemon.full'] })
  @Type(() => SeasonPokemonTeamOutputDto)
  seasonPokemonTeams: SeasonPokemonTeamOutputDto[];

  @Expose({ groups: ['seasonPokemon.full'] })
  @Type(() => GameStatOutputDto)
  gameStats: GameStatOutputDto[];
}

export class SeasonPokemonInputDto extends BaseInputDto {
  @Expose()
  @IsNumber()
  seasonId: number;

  @Expose()
  @IsNumber()
  pokemonId: number;

  @Expose()
  @IsOptional()
  @IsString()
  condition: string;

  @Expose()
  @IsOptional()
  @IsNumber()
  pointValue: number;

  @Expose()
  @IsOptional()
  @IsEnum(TeraEligibility)
  teraEligibility?: TeraEligibility;

  // Custom captain price (the captain's full price). null clears it.
  @Expose()
  @IsOptional()
  @IsInt()
  @Min(0)
  teraPointValue?: number | null;
}
