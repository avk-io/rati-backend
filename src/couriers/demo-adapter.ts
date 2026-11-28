import * as crypto from "crypto";

import type {
  BookingRequest,
  BookingResult,
  CourierAdapter,
  CourierCapabilities,
  LabelBrand,
  LabelOrder,
  LabelShipment,
  RateInput,
  RateQuote,
  TrackingScan,
} from "./adapter";
import { generateDemoAwb } from "./awb";
import {
  addDays,
  chargeableWeightGrams,
  DEMO_RATE_TABLE,
  type DemoRateRow,
  demoFreightPaise,
  demoRtoPaise,
} from "./demo-rates";
import { renderLabelHtml } from "./label";

/**
 * Shared implementation for the two demo couriers.
 *
 * It performs no network calls. It is deliberately honest about that:
 * `isDemo` is true on capabilities, quotes and shipments, and `track()` returns
 * an empty list because there is no courier feed to read.
 */
export function createDemoAdapter(id: string, name: string): CourierAdapter {
  const rows = DEMO_RATE_TABLE.filter((row) => row.provider === id);

  if (rows.length === 0) {
    throw new Error(`No demo rate rows for provider ${id}`);
  }

  const capabilities = (): CourierCapabilities => ({
    id,
    name,
    services: rows.map((row) => ({
      code: row.serviceCode,
      name: `${name} ${row.service}`,
      mode: row.service,
    })),
    maxWeightGrams: 50_000,
    maxDimensionsCm: { length: 120, width: 120, height: 120 },
    supportsCod: true,
    label: { format: "4x6" },
    isDemo: true,
  });

  const quote = (row: DemoRateRow, input: RateInput, etaDate: string): RateQuote => {
    const chargeable = chargeableWeightGrams(input.weightGrams, input.dimensionsCm);
    return {
      provider: id,
      courier: name,
      serviceCode: row.serviceCode,
      service: row.service,
      amountPaise: demoFreightPaise(row, chargeable),
      rtoAmountPaise: demoRtoPaise(row, chargeable),
      deliveryDays: row.deliveryDays,
      etaDate,
      chargeableWeightGrams: chargeable,
      isDemo: true,
      recommended: false,
    };
  };

  return {
    id,

    capabilities,

    // Demo adapters need no credentials; they are always "available" and are
    // always labelled demo.
    isAvailable: () => true,

    async getRates(input: RateInput): Promise<RateQuote[]> {
      const pickupDate = new Date().toISOString().slice(0, 10);
      return rows.map((row) => quote(row, input, addDays(pickupDate, row.deliveryDays)));
    },

    async book(input: BookingRequest, _idempotencyKey: string): Promise<BookingResult> {
      const row = rows.find((candidate) => candidate.serviceCode === input.serviceCode);
      if (!row) {
        throw new Error(`Unknown service ${input.serviceCode} for ${name}`);
      }
      const chargeable = chargeableWeightGrams(input.weightGrams, input.dimensionsCm);
      const pickupDate = new Date().toISOString().slice(0, 10);
      return {
        providerShipmentId: `demo-${id}-${crypto.randomUUID()}`,
        awb: generateDemoAwb(),
        bookedAt: new Date(),
        chargedAmountPaise: demoFreightPaise(row, chargeable),
        rtoAmountPaise: demoRtoPaise(row, chargeable),
        expectedDelivery: addDays(pickupDate, row.deliveryDays),
        chargeableWeightGrams: chargeable,
      };
    },

    label(shipment: LabelShipment, order: LabelOrder, brand: LabelBrand): string {
      return renderLabelHtml(shipment, order, brand);
    },

    // No courier is contacted, so there is no scan to invent.
    async track(_providerShipmentId: string): Promise<TrackingScan[]> {
      return [];
    },

    async cancel(_providerShipmentId: string): Promise<{ cancelled: boolean }> {
      return { cancelled: true };
    },
  };
}
