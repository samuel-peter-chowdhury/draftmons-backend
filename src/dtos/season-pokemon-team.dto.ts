import { Expose, Type } from 'class-transformer';
import { BaseOutputDto, BaseInputDto } from './base.dto';
import { IsArray, IsBoolean, IsInt, IsNumber, IsOptional } from 'class-validator';
import { SeasonPokemonOutputDto } from './season-pokemon.dto';
import { TeamOutputDto } from './team.dto';
import { PokemonTypeOutputDto } from './pokemon-type.dto';

export class SeasonPokemonTeamOutputDto extends BaseOutputDto {
  @Expose()
  seasonPokemonId: number;

  @Expose()
  teamId: number;

  @Expose()
  isTeraCaptain: boolean;

  @Expose()
  @Type(() => PokemonTypeOutputDto)
  teraTypes: PokemonTypeOutputDto[];

  @Expose({ groups: ['seasonPokemonTeam.full', 'team.full'] })
  @Type(() => SeasonPokemonOutputDto)
  seasonPokemon: SeasonPokemonOutputDto;

  @Expose({ groups: ['seasonPokemonTeam.full', 'seasonPokemon.full'] })
  @Type(() => TeamOutputDto)
  team: TeamOutputDto;
}

export class SeasonPokemonTeamInputDto extends BaseInputDto {
  @Expose()
  @IsNumber()
  seasonPokemonId: number;

  @Expose()
  @IsNumber()
  teamId: number;

  @Expose()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @Expose()
  @IsOptional()
  @IsBoolean()
  isTeraCaptain?: boolean;

  // Not @Expose()d: getWhere() builds a TypeORM filter from this DTO with
  // excludeExtraneousValues, and a non-column key there throws even when
  // undefined. Duplicates are rejected by the service (one consistent message).
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  teraTypeIds?: number[];
}
