import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
} from "class-validator";

const PINCODE = /^\d{6}$/;

export class ShippingOptionsDto {
  @IsOptional()
  @IsString()
  pickupAddressId?: string;

  @IsString()
  @Matches(PINCODE, { message: "deliveryPincode must be a 6-digit Indian pincode" })
  deliveryPincode: string;

  @IsInt()
  @Min(1)
  @Max(50_000)
  weightGrams: number;

  @IsInt()
  @Min(1)
  @Max(200)
  lengthCm: number;

  @IsInt()
  @Min(1)
  @Max(200)
  widthCm: number;

  @IsInt()
  @Min(1)
  @Max(200)
  heightCm: number;

  @IsOptional()
  @IsIn(["prepaid", "cod"])
  paymentMode?: "prepaid" | "cod";

  @IsOptional()
  @IsInt()
  @Min(0)
  codAmountPaise?: number;
}

export class ShippingRatesDto {
  @IsOptional()
  @IsString()
  @Matches(PINCODE)
  pickupPincode?: string;

  @IsString()
  @Matches(PINCODE, { message: "deliveryPincode must be a 6-digit Indian pincode" })
  deliveryPincode: string;

  @IsInt()
  @Min(1)
  @Max(50_000)
  weightGrams: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  lengthCm?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  widthCm?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  heightCm?: number;

  @IsOptional()
  @IsIn(["prepaid", "cod"])
  paymentMode?: "prepaid" | "cod";
}

export class BookShipmentDto {
  @IsString()
  @Length(1, 40)
  provider: string;

  @IsString()
  @Length(1, 60)
  serviceCode: string;

  /**
   * Client-generated once per confirmation. Repeating it must not create a
   * second shipment; the server enforces uniqueness on both key and order.
   */
  @IsString()
  @Length(8, 100)
  idempotencyKey: string;

  /**
   * Package the operator quoted in the dashboard. Booking uses these values so
   * the label and the chargeable weight match what was shown before confirming.
   */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50_000)
  weightGrams?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  lengthCm?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  widthCm?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  heightCm?: number;
}
