import {
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsArray,
  ValidateNested,
  ArrayMinSize,
  Length,
  Matches,
} from "class-validator";
import { Type } from "class-transformer";

export class OrderItemDto {
  @IsString()
  @Length(1, 200)
  name: string;

  @IsString()
  @IsOptional()
  @Length(0, 120)
  sku?: string;

  @IsNumber()
  quantity: number;

  @IsNumber()
  price: number;
}

export class CustomerDto {
  @IsString()
  @Length(1, 100)
  name: string;

  @IsString()
  @Length(10, 15)
  phone: string;

  @IsString()
  @IsOptional()
  email?: string;
}

export class AddressDto {
  @IsString()
  @Length(3, 200)
  house: string;

  @IsString()
  @IsOptional()
  @Length(0, 200)
  landmark?: string;

  @IsString()
  @IsOptional()
  type?: string;
}

export class DimensionsDto {
  @IsNumber()
  length: number;

  @IsNumber()
  breadth: number;

  @IsNumber()
  height: number;
}

export class CreateOrderDto {
  @ValidateNested()
  @Type(() => CustomerDto)
  customer: CustomerDto;

  @IsString()
  @Length(2, 80)
  city: string;

  @IsString()
  @Length(2, 80)
  state: string;

  @IsString()
  @Matches(/^\d{6}$/, { message: "pincode must be a 6-digit Indian pincode" })
  pincode: string;

  @ValidateNested()
  @Type(() => AddressDto)
  address: AddressDto;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => OrderItemDto)
  items: OrderItemDto[];

  @IsNumber()
  amount: number;

  @IsEnum(["prepaid", "cod"])
  @IsOptional()
  paymentMode?: string;

  @IsNumber()
  @IsOptional()
  codAmount?: number;

  @IsString()
  @IsOptional()
  status?: string;

  @IsString()
  @IsOptional()
  courier?: string;

  @IsNumber()
  @IsOptional()
  weight?: number;

  @ValidateNested()
  @Type(() => DimensionsDto)
  @IsOptional()
  dimensions?: DimensionsDto;

  @IsString()
  @IsOptional()
  source?: string;
}
