import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from "class-validator";

export class NdrAddressDto {
  @IsOptional()
  @IsString()
  @Length(3, 200)
  house?: string;

  @IsOptional()
  @IsString()
  @Length(2, 80)
  city?: string;

  @IsOptional()
  @Matches(/^\d{6}$/, { message: "pincode must be a 6-digit Indian pincode" })
  pincode?: string;
}

export class UpdateNdrDto {
  @IsOptional()
  @IsIn(["pending", "resolved", "returned"])
  status?: "pending" | "resolved" | "returned";

  @IsOptional()
  @IsIn(["reattempt", "rto"])
  action?: "reattempt" | "rto";

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10)
  attempts?: number;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => NdrAddressDto)
  address?: NdrAddressDto;
}
