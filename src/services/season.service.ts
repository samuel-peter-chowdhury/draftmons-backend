import { Season, TeraCostMode, TeraEligibilityMode } from '../entities/season.entity';
import { Generation } from '../entities/generation.entity';
import { PokemonType } from '../entities/pokemon-type.entity';
import { BaseService } from './base.service';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { Service, Inject } from 'typedi';
import { FindOptionsRelations, FindOptionsWhere, In, Repository } from 'typeorm';
import { SeasonInputDto } from '../dtos/season.dto';
import { ConflictError, ValidationError as AppValidationError } from '../errors';
import { isTeraGeneration, TERA_GENERATION_NAMES } from '../utils/tera.utils';

type TeraMergedFields = Pick<
  Season,
  'teraEnabled' | 'teraEligibilityMode' | 'teraMaxPointValue' | 'teraCostMode' | 'teraCostValue'
> & { generationId: number };

@Service()
export class SeasonService extends BaseService<Season, SeasonInputDto> {
  constructor(
    @Inject('SeasonRepository')
    private SeasonRepository: Repository<Season>,
    @Inject('GenerationRepository')
    private generationRepository: Repository<Generation>,
    @Inject('PokemonTypeRepository')
    private pokemonTypeRepository: Repository<PokemonType>,
  ) {
    super(SeasonRepository, 'Season');
  }

  async create(data: SeasonInputDto): Promise<Season> {
    const { teraBannedTypeIds, ...scalars } = data;
    await this.assertTeraConfig({
      teraEnabled: scalars.teraEnabled ?? false,
      teraEligibilityMode: scalars.teraEligibilityMode ?? TeraEligibilityMode.OPEN,
      teraMaxPointValue: scalars.teraMaxPointValue ?? null,
      teraCostMode: scalars.teraCostMode ?? TeraCostMode.NONE,
      teraCostValue: scalars.teraCostValue ?? null,
      generationId: scalars.generationId,
    });

    // Resolve the banned types before writing anything, so a bad id fails the
    // request without leaving a half-created season behind.
    const bannedTypes =
      teraBannedTypeIds !== undefined ? await this.resolveTypes(teraBannedTypeIds) : undefined;
    const created = await super.create(scalars as SeasonInputDto);
    if (bannedTypes !== undefined) {
      await this.saveBannedTypes(created.id, bannedTypes);
      created.teraBannedTypes = bannedTypes;
    }
    return created;
  }

  async update(
    where: FindOptionsWhere<Season>,
    data: Partial<SeasonInputDto>,
    relations?: FindOptionsRelations<Season>,
  ): Promise<Season> {
    const existing = await this.findOne(where);
    const { teraBannedTypeIds, ...scalars } = data;

    // Cross-field checks run on the merged season (stored values overlaid with
    // the body), so e.g. a generation-only change on a tera season is checked.
    await this.assertTeraConfig({
      teraEnabled: scalars.teraEnabled ?? existing.teraEnabled,
      teraEligibilityMode: scalars.teraEligibilityMode ?? existing.teraEligibilityMode,
      teraMaxPointValue:
        scalars.teraMaxPointValue !== undefined
          ? scalars.teraMaxPointValue
          : existing.teraMaxPointValue,
      teraCostMode: scalars.teraCostMode ?? existing.teraCostMode,
      teraCostValue:
        scalars.teraCostValue !== undefined ? scalars.teraCostValue : existing.teraCostValue,
      generationId: scalars.generationId ?? existing.generationId,
    });

    const bannedTypes =
      teraBannedTypeIds !== undefined ? await this.resolveTypes(teraBannedTypeIds) : undefined;

    // repository.update() cannot write M2M relations (and rejects the unknown
    // teraBannedTypeIds key), so scalars and the relation are persisted apart.
    if (Object.keys(scalars).length > 0) {
      await this.repository.update(where, scalars as QueryDeepPartialEntity<Season>);
    }
    if (bannedTypes !== undefined) {
      await this.saveBannedTypes(existing.id, bannedTypes);
    }
    return this.findOne(where, relations);
  }

  private async assertTeraConfig(merged: TeraMergedFields): Promise<void> {
    // With tera off, the other tera fields save without cross-checks.
    if (!merged.teraEnabled) {
      return;
    }

    const generation = await this.generationRepository.findOne({
      where: { id: merged.generationId },
    });
    if (!generation || !isTeraGeneration(generation.name)) {
      throw new AppValidationError(
        `Terastallization can only be enabled for ${TERA_GENERATION_NAMES.join(' or ')} seasons.`,
      );
    }
    if (merged.teraEligibilityMode === TeraEligibilityMode.MAX_POINTS && merged.teraMaxPointValue == null) {
      throw new AppValidationError(
        'A max tera point value is required when tera eligibility is by max points.',
      );
    }
    if (merged.teraCostMode !== TeraCostMode.NONE && merged.teraCostValue == null) {
      throw new AppValidationError('A captain price value is required for this captain price mode.');
    }
  }

  private async resolveTypes(typeIds: number[]): Promise<PokemonType[]> {
    const types = typeIds.length
      ? await this.pokemonTypeRepository.find({ where: { id: In(typeIds), isActive: true } })
      : [];
    if (types.length !== new Set(typeIds).size) {
      const found = new Set(types.map((t) => t.id));
      const missing = typeIds.filter((id) => !found.has(id));
      throw new AppValidationError(`Unknown pokemon type id ${missing.join(', ')}.`);
    }
    return types;
  }

  private async saveBannedTypes(seasonId: number, types: PokemonType[]): Promise<void> {
    const season = await this.repository.findOneOrFail({ where: { id: seasonId } });
    season.teraBannedTypes = types;
    await this.repository.save(season);
  }

  async delete(where: FindOptionsWhere<Season>): Promise<boolean> {
    const entity = await this.findOne(where, { teams: true, weeks: true, seasonPokemon: true });
    const children: string[] = [];
    if (entity.teams?.length) children.push('teams');
    if (entity.weeks?.length) children.push('weeks');
    if (entity.seasonPokemon?.length) children.push('season pokemon');
    if (children.length > 0) {
      throw new ConflictError(
        `Cannot delete Season: it still has ${children.join(', ')}. Remove them first.`,
      );
    }
    return super.delete(where);
  }
}
