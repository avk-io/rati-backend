import { describe, it, expect, beforeEach } from "vitest";
import { BlueDartService } from "./blue-dart.service.js";

describe("BlueDartService (rate estimates)", () => {
  let service: BlueDartService;

  beforeEach(() => {
    service = new BlueDartService();
  });

  it("calculates metro-to-metro surface and air estimates", () => {
    const rates = service.getRates("411037", "400001", 0.5, "prepaid");
    expect(rates).toHaveLength(2);

    const surface = rates.find((r) => r.service === "Surface")!;
    const air = rates.find((r) => r.service === "Air")!;

    expect(surface.price).toBe(60);
    expect(surface.codFee).toBe(0);
    expect(air.price).toBe(95);
  });

  it("adds a COD fee when the payment mode is COD", () => {
    const rates = service.getRates("411037", "400001", 0.5, "cod");
    const surface = rates.find((r) => r.service === "Surface")!;
    expect(surface.codFee).toBeGreaterThanOrEqual(35);
    expect(surface.price).toBe(60 + surface.codFee);
  });

  it("marks every rate as an estimate", () => {
    const rates = service.getRates("411037", "400001", 0.5, "cod");
    expect(rates.every((r) => r.estimate === true)).toBe(true);
  });

  it("scales with chargeable weight slabs", () => {
    const rates = service.getRates("411037", "400001", 1.2, "prepaid");
    const surface = rates.find((r) => r.service === "Surface")!;
    expect(surface.chargeableWeight).toBe(1.2);
    expect(surface.price).toBe(60 * 3);
  });
});
