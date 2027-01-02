import { Expose, Type } from 'class-transformer';

export class AccountMergeSourceDto {
  @Expose() id: number;
  @Expose() firstName: string | null;
  @Expose() lastName: string | null;
  @Expose() email: string | null;
  @Expose() discordUsername: string | null;
  @Expose() showdownUsername: string | null;
  @Expose() avatarUrl: string | null;
}

export class AccountMergeLeagueDto {
  @Expose() leagueId: number;
  @Expose() leagueName: string;
  @Expose() isModerator: boolean;
}

export class AccountMergeTeamDto {
  @Expose() teamId: number;
  @Expose() teamName: string;
  @Expose() seasonId: number;
  @Expose() seasonName: string;
  @Expose() leagueName: string;
}

export class AccountMergeRenamedBuildDto {
  @Expose() from: string;
  @Expose() to: string;
}

export class AccountMergeBlockerDto {
  @Expose() code: 'same_season_team' | 'duplicate_provider' | 'showdown_username_conflict';
  @Expose() message: string;
}

/** What GET /api/auth/merge shows before the user confirms a merge. */
export class AccountMergePreviewDto {
  @Expose() provider: 'google' | 'discord';
  @Expose() providerUsername: string | null;

  @Expose()
  @Type(() => AccountMergeSourceDto)
  source: AccountMergeSourceDto;

  @Expose()
  @Type(() => AccountMergeLeagueDto)
  leagues: AccountMergeLeagueDto[];

  @Expose()
  @Type(() => AccountMergeTeamDto)
  teams: AccountMergeTeamDto[];

  @Expose() teamBuildCount: number;

  @Expose()
  @Type(() => AccountMergeRenamedBuildDto)
  renamedBuilds: AccountMergeRenamedBuildDto[];

  @Expose()
  @Type(() => AccountMergeBlockerDto)
  blockers: AccountMergeBlockerDto[];

  @Expose() canMerge: boolean;
  @Expose() expiresAt: string;
}
