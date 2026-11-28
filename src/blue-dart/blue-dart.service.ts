import { Injectable } from "@nestjs/common";

/**
 * Courier rate estimation.
 *
 * These are indicative slab rates, not a booked quote: there is no courier
 * contract wired into this service yet. Every response is marked
 * `estimate: true` so the dashboard can say so instead of presenting a made-up
 * price as a firm charge. Booking, AWB generation and labels are intentionally
 * NOT implemented here; shipments are recorded manually until a real courier
 * integration exists.
 */

const BASE_RATES: Record<string, { surface: number; air: number; days: number }> = {
  "metro-metro": { surface: 60, air: 95, days: 2 },
  "metro-nonmetro": { surface: 75, air: 120, days: 3 },
  "nonmetro-nonmetro": { surface: 90, air: 140, days: 4 },
};

const METRO_PREFIXES = ["110", "400", "560", "600", "700", "500", "380", "411", "440", "462"];

function isMetro(pincode: string): boolean {
  if (!pincode) return false;
  return METRO_PREFIXES.some((p) => pincode.startsWith(p));
}

@Injectable()
export class BlueDartService {
  getRates(originPincode: string, destPincode: string, weight: number, paymentMode: string) {
    const origin = (originPincode || process.env.DEFAULT_PICKUP_PINCODE || "411037").trim();
    const dest = (destPincode || "").trim();

    const chargeableWeight = Math.max(weight || 0.5, 0.5);
    const weightSlabs = Math.ceil(chargeableWeight / 0.5);

    const originMetro = isMetro(origin);
    const destMetro = isMetro(dest);
    const zone =
      originMetro && destMetro
        ? "metro-metro"
        : originMetro || destMetro
          ? "metro-nonmetro"
          : "nonmetro-nonmetro";
    const rates = BASE_RATES[zone];

    const surfacePrice = rates.surface * weightSlabs;
    const airPrice = rates.air * weightSlabs;
    const isCod = (paymentMode || "").toLowerCase() === "cod";
    const codFee = isCod ? Math.max(35, Math.round(surfacePrice * 0.02)) : 0;

    return [
      {
        courier: "Blue Dart",
        service: "Surface",
        price: surfacePrice + codFee,
        deliveryDays: rates.days + 2,
        rtoCharge: surfacePrice,
        chargeableWeight,
        codFee,
        recommended: true,
        estimate: true,
      },
      {
        courier: "Blue Dart",
        service: "Air",
        price: airPrice + codFee,
        deliveryDays: rates.days,
        rtoCharge: airPrice,
        chargeableWeight,
        codFee,
        recommended: false,
        estimate: true,
      },
    ];
  }
}
