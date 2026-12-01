import { IsInt, IsString, Length, Max, Min } from "class-validator";

export class CreateTopupDto {
  @IsInt()
  @Min(100)
  @Max(50_000_000)
  amountPaise: number;

  @IsString()
  @Length(8, 100)
  idempotencyKey: string;
}

export class VerifyTopupDto {
  @IsString()
  @Length(5, 100)
  razorpayOrderId: string;

  @IsString()
  @Length(5, 100)
  razorpayPaymentId: string;

  @IsString()
  @Length(10, 200)
  razorpaySignature: string;
}
