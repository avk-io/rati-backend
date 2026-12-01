import { ApiPropertyOptional } from "@nestjs/swagger";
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
import { BRAND_STATS_SORT_FIELDS, type BrandStatsSortField } from "./admin.constants";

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

export class CheckoutConfigDto {
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(50)
  prepaidDiscountPct?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100_000)
  freeShippingThreshold?: number;

  @IsOptional()
  codEnabled?: boolean;

  @IsOptional()
  couponsEnabled?: boolean;

  @IsOptional()
  addonsEnabled?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  allowedOrigins?: string;
}

export class CreatePickupAddressDto {
  @IsString()
  @Length(1, 100)
  label: string;

  @IsString()
  @Length(3, 200)
  house: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  landmark?: string;

  @IsString()
  @Length(1, 80)
  city: string;

  @IsString()
  @Length(1, 80)
  state: string;

  @Matches(/^\d{6}$/)
  pincode: string;

  @IsOptional()
  isDefault?: boolean;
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

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => CheckoutConfigDto)
  checkoutConfig?: CheckoutConfigDto;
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

  @IsOptional()
  lowBalanceOnly?: boolean;
}

export class OrderExportQueryDto {
  @ApiPropertyOptional({ description: "Search by orderId, customer name, phone, or AWB" })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional({ description: "Alias for search" })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @ApiPropertyOptional({ description: "Filter by order status" })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  status?: string;

  @ApiPropertyOptional({ description: "Filter by brand ID" })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  brandId?: string;

  @ApiPropertyOptional({ enum: ["prepaid", "cod"] })
  @IsOptional()
  @IsIn(["prepaid", "cod"])
  paymentMode?: "prepaid" | "cod";

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  source?: string;

  @ApiPropertyOptional({ description: "Inclusive start date (ISO 8601 or YYYY-MM-DD)" })
  @IsOptional()
  @IsDateString()
  dateFrom?: string;

  @ApiPropertyOptional({ description: "Inclusive end date (ISO 8601 or YYYY-MM-DD)" })
  @IsOptional()
  @IsDateString()
  dateTo?: string;

  @ApiPropertyOptional({ description: "Alias for dateFrom" })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({ description: "Alias for dateTo" })
  @IsOptional()
  @IsDateString()
  to?: string;
}

export class OrderListQueryDto extends OrderExportQueryDto {
  @ApiPropertyOptional({ description: "Opaque cursor for keyset pagination" })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  cursor?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class BrandStatsQueryDto {
  @ApiPropertyOptional({ description: "Inclusive start date (ISO 8601 or YYYY-MM-DD). Defaults to 30 days ago." })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({ description: "Inclusive end date (ISO 8601 or YYYY-MM-DD). Defaults to now." })
  @IsOptional()
  @IsDateString()
  to?: string;

  @ApiPropertyOptional({ enum: BRAND_STATS_SORT_FIELDS, default: "shippedCount" })
  @IsOptional()
  @IsIn(BRAND_STATS_SORT_FIELDS)
  sortBy?: BrandStatsSortField;

  @ApiPropertyOptional({ enum: ["asc", "desc"], default: "desc" })
  @IsOptional()
  @IsIn(["asc", "desc"])
  sortDir?: "asc" | "desc";
}

export class OverviewQueryDto {
  @ApiPropertyOptional({ description: "Start date for ordersByBrand chart (defaults to 30 days ago)" })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({ description: "End date for ordersByBrand chart (defaults to now)" })
  @IsOptional()
  @IsDateString()
  to?: string;
}

export class AnalyticsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsIn([7, 14, 30])
  windowDays?: 7 | 14 | 30;
}

export class ShipmentListQueryDto extends CursorQueryDto {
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
  provider?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  brandId?: string;
}

export class NdrListQueryDto extends CursorQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @IsOptional()
  @IsIn(["pending", "resolved", "returned"])
  status?: "pending" | "resolved" | "returned";

  @IsOptional()
  @IsString()
  @MaxLength(100)
  brandId?: string;
}

export class ReturnListQueryDto extends CursorQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @IsOptional()
  @IsIn(["pending", "in_transit", "returned"])
  status?: "pending" | "in_transit" | "returned";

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

export class CourierPoolTopupDto {
  @IsInt()
  @Min(1)
  @Max(2_000_000_000)
  amountPaise: number;

  @IsString()
  @Length(3, 200)
  utrOrReference: string;

  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason: string;

  @IsOptional()
  @IsString()
  @Length(8, 200)
  idempotencyKey?: string;
}

export class CourierPoolReconcileDto {
  @IsOptional()
  @IsIn(["credit", "debit"])
  type?: "credit" | "debit";

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(2_000_000_000)
  amountPaise?: number;

  @IsOptional()
  @IsInt()
  @Min(-2_000_000_000)
  @Max(2_000_000_000)
  actualBalancePaise?: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  reference?: string;

  @IsString()
  @MinLength(10)
  @MaxLength(500)
  reason: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2_000_000_000)
  lowBalanceThresholdPaise?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2_000_000_000)
  criticalStopThresholdPaise?: number;

  @IsOptional()
  @IsString()
  @Length(8, 200)
  idempotencyKey?: string;
}
