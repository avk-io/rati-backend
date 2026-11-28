import { Controller, Get, Query } from "@nestjs/common";
import { BlueDartService } from "./blue-dart.service";

@Controller("blue-dart")
export class BlueDartController {
  constructor(private service: BlueDartService) {}

  @Get("rates")
  getRates(
    @Query("origin") origin: string,
    @Query("destination") destination: string,
    @Query("weight") weight: string,
    @Query("paymentMode") paymentMode: string,
  ) {
    return this.service.getRates(
      origin || process.env.DEFAULT_PICKUP_PINCODE || "411037",
      destination || "",
      parseFloat(weight) || 0.5,
      paymentMode || "prepaid",
    );
  }
}
