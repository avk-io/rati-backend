import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";

export class UpdateReturnDto {
  @IsOptional()
  @IsIn(["pending", "in_transit", "returned"])
  status?: "pending" | "in_transit" | "returned";

  @IsOptional()
  @IsString()
  @MaxLength(40)
  expectedReturnDate?: string;
}
