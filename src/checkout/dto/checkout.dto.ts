import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";

const SESSION_ID = /^chk_[A-Za-z0-9_]+$/;
const PHONE = /^[6-9]\d{9}$/;
const PINCODE = /^\d{6}$/;

export class CartItemDto {
  @IsString()
  @Length(1, 200)
  name: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(999)
  quantity?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(999)
  qty?: number;

  /** Unit price in paise. Exactly one of unitPrice / unit_price / price. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100_000_000)
  unitPrice?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100_000_000)
  unit_price?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100_000_000)
  price?: number;

  @IsOptional()
  @IsString()
  @Length(0, 120)
  sku?: string;

  @IsOptional()
  @IsString()
  @Length(0, 2048)
  image?: string;

  @IsOptional()
  @IsNumber()
  @Min(0.001)
  @Max(50)
  weight?: number;
}

export class CreateSessionDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => CartItemDto)
  items: CartItemDto[];

  @IsOptional()
  @IsNumber()
  @Min(0.001)
  @Max(50)
  weight?: number;
}

export class SendOtpDto {
  @IsString()
  @Length(10, 15)
  phone: string;

  @IsString()
  @Matches(SESSION_ID, { message: "sessionId is required and must be a valid Rati checkout session" })
  sessionId: string;
}

export class VerifyOtpDto {
  @IsString()
  @Length(10, 15)
  phone: string;

  @IsString()
  @Length(4, 8)
  otp: string;

  @IsString()
  @Matches(SESSION_ID, { message: "sessionId is required and must be a valid Rati checkout session" })
  sessionId: string;
}

export class RatesDto {
  @IsString()
  @Matches(PINCODE, { message: "pincode must be a 6-digit Indian pincode" })
  pincode: string;

  @IsOptional()
  @IsNumber()
  @Min(0.001)
  @Max(50)
  weight?: number;

  @IsOptional()
  @IsString()
  @Matches(SESSION_ID)
  sessionId?: string;
}

export class CreateCheckoutOrderDto {
  @IsString()
  @Matches(SESSION_ID, { message: "sessionId is required and must be a valid Rati checkout session" })
  sessionId: string;

  @IsString()
  @Length(1, 100)
  name: string;

  @IsString()
  @Length(10, 15)
  phone: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsString()
  @Length(3, 200)
  house: string;

  @IsOptional()
  @IsString()
  @Length(0, 200)
  landmark?: string;

  @IsString()
  @Length(2, 80)
  city: string;

  @IsString()
  @Length(2, 80)
  state: string;

  @IsString()
  @Matches(PINCODE, { message: "pincode must be a 6-digit Indian pincode" })
  pincode: string;

  @IsOptional()
  @IsIn(["residential", "commercial"])
  addressType?: string;

  /** Alias used by some integrations; normalized in the service. */
  @IsOptional()
  @IsString()
  @Length(3, 400)
  address?: string;
}
