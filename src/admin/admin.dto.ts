import { Type } from "class-transformer";
import {
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";

export class LoginDto {
  @IsEmail()
  @MaxLength(320)
  email: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password: string;
}

export class ChangePasswordDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  currentPassword: string;

  @IsString()
  @MinLength(12)
  @MaxLength(128)
  newPassword: string;
}

export class CreateAdminDto {
  @IsEmail()
  @MaxLength(320)
  email: string;

  @IsIn(["admin", "finance"])
  role: "admin" | "finance";
}

export class UpdateAdminDto {
  @IsOptional()
  @IsIn(["active", "disabled"])
  status?: "active" | "disabled";

  @IsOptional()
  @IsIn(["admin", "finance"])
  role?: "admin" | "finance";
}

class PickupDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  label?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  house?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  landmark?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  city?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  state?: string;

  @IsOptional()
  @Matches(/^\d{6}$/)
  pincode?: string;
}

export class CreateBrandDto {
  @IsString()
  @Length(1, 100)
  name: string;

  @IsString()
  @Length(1, 80)
  city: string;

  @IsString()
  @Length(1, 80)
  state: string;

  @Matches(/^\d{6}$/)
  pincode: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  tagline?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  returnUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  webhookUrl?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(10_000)
  codFee?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(10_000_000)
  initialBalanceRupees?: number;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => PickupDto)
  pickup?: PickupDto;
}

export class UpdateBrandDto {
  @IsOptional()
  @IsString()
  @Length(1, 100)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  tagline?: string | null;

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
  @IsIn(["active", "suspended"])
  status?: "active" | "suspended";
}

export class WalletAdjustmentDto {
  @IsIn(["credit", "debit"])
  type: "credit" | "debit";

  @IsInt()
  @Min(1)
  @Max(2_000_000_000)
  amountPaise: number;

  @IsString()
  @MinLength(10)
  @MaxLength(500)
  reason: string;

  /**
   * Also accepted in the body for compatibility; the Idempotency-Key header is
   * authoritative and this value must match it when supplied.
   */
  @IsOptional()
  @IsString()
  @Length(8, 200)
  idempotencyKey?: string;
}

export class CursorQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(300)
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class BrandListQueryDto extends CursorQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @IsOptional()
  @IsIn(["active", "suspended"])
  status?: "active" | "suspended";
}

class DateRangeQueryDto extends CursorQueryDto {
  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;
}

export class LedgerQueryDto extends DateRangeQueryDto {
  @IsOptional()
  @IsIn([
    "credit",
    "debit",
    "refund",
    "adjustment_credit",
    "adjustment_debit",
  ])
  type?: string;
}

export class LedgerExportQueryDto {
  @IsOptional()
  @IsIn([
    "credit",
    "debit",
    "refund",
    "adjustment_credit",
    "adjustment_debit",
  ])
  type?: string;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;
}

export class WalletListQueryDto extends CursorQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;
}

export class OrderListQueryDto extends DateRangeQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  status?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  brandId?: string;
}

export class WebhookDeliveryQueryDto extends CursorQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  brandId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  eventType?: string;

  @IsOptional()
  @IsIn(["delivered", "failed"])
  status?: "delivered" | "failed";
}

export class AuditLogQueryDto extends DateRangeQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  adminId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  action?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  targetType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  targetId?: string;
}
