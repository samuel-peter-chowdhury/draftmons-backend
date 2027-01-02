import { IsEmail, IsIn, IsOptional, IsString } from 'class-validator';

/** Dev-only: simulates a provider identity arriving at the link callback. */
export class DevLinkInputDto {
  @IsIn(['google', 'discord'])
  provider: 'google' | 'discord';

  @IsString()
  providerId: string;

  @IsOptional()
  @IsString()
  providerUsername?: string;

  @IsOptional()
  @IsEmail()
  email?: string;
}
