/**
 * DEMO RATE CARD — NOT A REAL COURIER QUOTE.
 *
 * This is the single source of truth for the demo adapters. It is a fixed
 * table by courier, service and weight; nothing here is fetched from a courier
 * and nothing here is a bookable commercial rate. Every quote returned from
 * this table is flagged `isDemo: true` and every shipment booked from it is
 * stored with `Shipment.isDemo = true`.
 *
 * Replacing this with a real integration means adding a real adapter that
 * implements getRates(); this file stays only as long as the demo adapters do.
 */

import type { ServiceMode } from "./adapter";

export interface DemoRateRow {
  provider: string;
  courier: string;
  serviceCode: string;
  service: ServiceMode;
  /** Freight for the first 500 g, in paise. */
  basePaise: number;
  /** Added per additional 500 g block, in paise. */
  per500gPaise: number;
  /** Transit days used to compute the ETA. */
  deliveryDays: number;
  /** RTO charge for the first 500 g, in paise. */
  rtoBasePaise: number;
  /** Added per additional 500 g block, in paise. */
  rtoPer500gPaise: number;
}

export const DEMO_RATE_NOTE =
  "Demo rates from a fixed table. Not a real courier quote and not a bookable commercial rate.";

export const DEMO_RATE_TABLE: readonly DemoRateRow[] = [
  {
    provider: "bluedart",
    courier: "Blue Dart",
    serviceCode: "bluedart-surface",
    service: "Surface",
    basePaise: 6200,
    per500gPaise: 2100,
    deliveryDays: 5,
    rtoBasePaise: 4500,
    rtoPer500gPaise: 1200,
  },
  {
    provider: "bluedart",
    courier: "Blue Dart",
    serviceCode: "bluedart-air",
    service: "Air",
    basePaise: 9500,
    per500gPaise: 3200,
    deliveryDays: 2,
    rtoBasePaise: 6000,
    rtoPer500gPaise: 1800,
  },
  {
    provider: "dtdc",
    courier: "DTDC",
    serviceCode: "dtdc-surface",
    service: "Surface",
    basePaise: 5200,
    per500gPaise: 1700,
    deliveryDays: 6,
    rtoBasePaise: 3800,
    rtoPer500gPaise: 1000,
  },
  {
    provider: "dtdc",
    courier: "DTDC",
    serviceCode: "dtdc-air",
    service: "Air",
    basePaise: 8200,
    per500gPaise: 2700,
    deliveryDays: 3,
    rtoBasePaise: 5500,
    rtoPer500gPaise: 1600,
  },
];

/**
 * Volumetric weight uses the conventional 1 kg per 5000 cm³ divisor. Chargeable
 * weight is the greater of actual and volumetric, rounded up to 500 g.
 */
export function chargeableWeightGrams(
  actualGrams: number,
  dimensionsCm: { length: number; width: number; height: number },
): number {
  const volumetricGrams =
    (dimensionsCm.length * dimensionsCm.width * dimensionsCm.height * 1000) / 5000;
  const grams = Math.max(actualGrams, Math.ceil(volumetricGrams));
  return Math.max(500, Math.ceil(grams / 500) * 500);
}

export function slabsFor(chargeableGrams: number): number {
  return Math.max(1, Math.ceil(chargeableGrams / 500));
}

export function demoFreightPaise(row: DemoRateRow, chargeableGrams: number): number {
  return row.basePaise + (slabsFor(chargeableGrams) - 1) * row.per500gPaise;
}

export function demoRtoPaise(row: DemoRateRow, chargeableGrams: number): number {
  return row.rtoBasePaise + (slabsFor(chargeableGrams) - 1) * row.rtoPer500gPaise;
}

/** Adds calendar days to a YYYY-MM-DD date and returns YYYY-MM-DD. */
export function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
