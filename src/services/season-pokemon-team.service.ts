import { SeasonPokemonTeam } from '../entities/season-pokemon-team.entity';
import { SeasonPokemon } from '../entities/season-pokemon.entity';
import { PokemonType } from '../entities/pokemon-type.entity';
import { BaseService } from './base.service';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { Service, Inject } from 'typedi';
import { FindOptionsRelations, FindOptionsWhere, In, Not, Repository } from 'typeorm';
import { SeasonPokemonTeamInputDto } from '../dtos/season-pokemon-team.dto';
import { DomainEventBus } from '../events/domain-event-bus';
import { NotFoundError, ValidationError as AppValidationError } from '../errors';
import { validateTeraAssignment } from '../utils/tera.utils';

@Service()
export class SeasonPokemonTeamService extends BaseService<SeasonPokemonTeam, SeasonPokemonTeamInputDto> {
  constructor(
    @Inject('SeasonPokemonTeamRepository')
    private seasonPokemonTeamRepository: Repository<SeasonPokemonTeam>,
    @Inject('SeasonPokemonRepository')
    private seasonPokemonRepository: Repository<SeasonPokemon>,
    @Inject('PokemonTypeRepository')
    private pokemonTypeRepository: Repository<PokemonType>,
    @Inject()
    private eventBus: DomainEventBus,
  ) {
    super(seasonPokemonTeamRepository, 'SeasonPokemonTeam');
  }

  async create(data: SeasonPokemonTeamInputDto): Promise<SeasonPokemonTeam> {
    const { teraTypeIds, ...scalars } = data;

    // Clearing rules: an inactive or non-captain row never carries tera types.
    let teraTypes: PokemonType[] = [];
    if (scalars.isTeraCaptain === true && scalars.isActive !== false) {
      teraTypes = await this.validateCaptain({
        seasonPokemonId: scalars.seasonPokemonId,
        teamId: scalars.teamId,
        teraTypeIds: teraTypeIds ?? [],
      });
    } else {
      scalars.isTeraCaptain = false;
    }

    const created = await super.create(scalars as SeasonPokemonTeamInputDto);
    if (teraTypes.length > 0) {
      created.teraTypes = teraTypes;
      await this.repository.save(created);
    } else {
      created.teraTypes = [];
    }

    const full = await this.findOne(
      { id: created.id },
      { seasonPokemon: { pokemon: true, season: { league: true } }, team: { user: true } },
    );
    this.eventBus.emitDraftPick({ seasonPokemonTeam: full });
    return created;
  }

  async update(
    where: FindOptionsWhere<SeasonPokemonTeam>,
    data: Partial<SeasonPokemonTeamInputDto>,
    relations?: FindOptionsRelations<SeasonPokemonTeam>,
  ): Promise<SeasonPokemonTeam> {
    const existing = await this.findOne(where, { teraTypes: true });
    const { teraTypeIds, ...scalars } = data;

    // undefined = leave the stored tera types alone.
    let nextTeraTypes: PokemonType[] | undefined;

    if (scalars.isTeraCaptain === false || scalars.isActive === false) {
      // Clearing rules: turning a captain off, or deactivating the row
      // (soft-unassign / trade-away), drops the flag and the types. Any
      // teraTypeIds in the same body is ignored.
      scalars.isTeraCaptain = false;
      nextTeraTypes = [];
    } else if (scalars.isTeraCaptain !== undefined || teraTypeIds !== undefined) {
      // A tera-changing PUT is validated against the merged row. An absent
      // isTeraCaptain / teraTypeIds key means "keep the stored value".
      const mergedCaptain = scalars.isTeraCaptain ?? existing.isTeraCaptain;
      const mergedActive = scalars.isActive ?? existing.isActive;
      if (mergedCaptain && mergedActive !== false) {
        nextTeraTypes = await this.validateCaptain({
          id: existing.id,
          seasonPokemonId: scalars.seasonPokemonId ?? existing.seasonPokemonId,
          teamId: scalars.teamId ?? existing.teamId,
          teraTypeIds: teraTypeIds ?? (existing.teraTypes ?? []).map((t) => t.id),
        });
      } else if (mergedActive === false) {
        // An inactive row is never a captain (as on create): otherwise a later
        // PUT { isActive: true } would resurrect an unvalidated captain.
        scalars.isTeraCaptain = false;
        nextTeraTypes = [];
      }
      // A non-captain write is never tera-validated, and its teraTypeIds are
      // ignored: only an active captain carries tera types.
    }

    // repository.update() cannot write M2M relations, so the scalars and the
    // teraTypes relation are persisted separately.
    if (Object.keys(scalars).length > 0) {
      await this.repository.update(where, scalars as QueryDeepPartialEntity<SeasonPokemonTeam>);
    }
    if (nextTeraTypes !== undefined) {
      const row = await this.repository.findOneOrFail({ where: { id: existing.id } });
      row.teraTypes = nextTeraTypes;
      await this.repository.save(row);
    }

    return this.findOne(where, relations);
  }

  /**
   * Loads what validateTeraAssignment needs and throws a 400 with its message
   * when the row may not be an active captain with these types. Returns the
   * resolved PokemonType rows on success.
   */
  private async validateCaptain(args: {
    id?: number;
    seasonPokemonId: number;
    teamId: number;
    teraTypeIds: number[];
  }): Promise<PokemonType[]> {
    const seasonPokemon = await this.seasonPokemonRepository.findOne({
      where: { id: args.seasonPokemonId },
      relations: { pokemon: true, season: { teraBannedTypes: true } },
    });
    if (!seasonPokemon) {
      throw new NotFoundError('SeasonPokemon', args.seasonPokemonId);
    }

    const otherActiveCaptainCount = await this.repository.count({
      where: {
        teamId: args.teamId,
        isActive: true,
        isTeraCaptain: true,
        ...(args.id !== undefined ? { id: Not(args.id) } : {}),
      },
    });

    const foundTypes = args.teraTypeIds.length
      ? await this.pokemonTypeRepository.find({
          where: { id: In(args.teraTypeIds), isActive: true },
        })
      : [];

    const error = validateTeraAssignment({
      season: seasonPokemon.season,
      seasonPokemon,
      teraTypeIds: args.teraTypeIds,
      foundTypes,
      otherActiveCaptainCount,
    });
    if (error) {
      throw new AppValidationError(error);
    }

    return foundTypes;
  }
}
