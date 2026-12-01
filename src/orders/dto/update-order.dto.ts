import { IsBoolean, IsIn, IsOptional, IsString, MaxLength } from "class-validator";

export class UpdateOrderDto {
  @IsOptional()
  @IsIn(["New", "Ready to Ship"])
  status?: "New" | "Ready to Ship";

  @IsOptional()
  @IsBoolean()
  isOnHold?: boolean;

  @IsOptional()
  @IsBoolean()
  incompleteAddress?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  ndrReason?: string;
}
