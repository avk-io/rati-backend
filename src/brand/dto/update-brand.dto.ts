import { IsNumber, IsOptional, IsString, Length, Max, MaxLength, Min } from "class-validator";

export class UpdateBrandSettingsDto {
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  returnUrl?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  webhookUrl?: string | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(10_000)
  codFee?: number;

  @IsOptional()
  @IsString()
  @Length(1, 100)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  tagline?: string | null;
}
