import { IsBoolean, IsEmail, IsOptional, IsString } from 'class-validator';

export class DevLoginInputDto {
  @IsEmail()
  email: string;

  @IsOptional()
  @IsBoolean()
  isAdmin?: boolean;

  // Identity simulation: like isAdmin, applied only when the user is created.
  @IsOptional()
  @IsString()
  googleId?: string;

  @IsOptional()
  @IsString()
  discordId?: string;

  @IsOptional()
  @IsString()
  discordUsername?: string;
}
