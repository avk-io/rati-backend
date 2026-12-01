import { Injectable, Logger } from "@nestjs/common";
import * as undici from "undici";
import { dtdcConfig } from "../config/env";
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
  ServiceMode,
  TrackingScan,
} from "./adapter";
import { addDays, chargeableWeightGrams, slabsFor } from "./demo-rates";
import { renderLabelHtml } from "./label";

interface DtdcServiceSpec {
  code: string;
  name: string;
  mode: ServiceMode;
  wholesaleBasePaise: number;
  wholesalePer500gPaise: number;
  rtoBasePaise: number;
  rtoPer500gPaise: number;
  deliveryDays: number;
}

const DTDC_SERVICES: readonly DtdcServiceSpec[] = [
  {
    code: "dtdc-surface",
    name: "DTDC Surface",
    mode: "Surface",
    wholesaleBasePaise: 4200,
    wholesalePer500gPaise: 1400,
    rtoBasePaise: 3500,
    rtoPer500gPaise: 1000,
    deliveryDays: 5,
  },
  {
    code: "dtdc-air",
    name: "DTDC Air",
    mode: "Air",
    wholesaleBasePaise: 6800,
    wholesalePer500gPaise: 2200,
    rtoBasePaise: 5200,
    rtoPer500gPaise: 1500,
    deliveryDays: 2,
  },
];

const DTDC_HTTP_TIMEOUT_MS = 14_000;

@Injectable()
export class DtdcAdapter implements CourierAdapter {
  readonly id = "dtdc";
  private readonly logger = new Logger(DtdcAdapter.name);

  capabilities(): CourierCapabilities {
    return {
      id: this.id,
      name: "DTDC",
      services: DTDC_SERVICES.map((svc) => ({
        code: svc.code,
        name: svc.name,
        mode: svc.mode,
      })),
      maxWeightGrams: 50_000,
      maxDimensionsCm: { length: 120, width: 120, height: 120 },
      supportsCod: true,
      label: { format: "4x6" },
      isDemo: false,
    };
  }

  isAvailable(): boolean {
    const cfg = dtdcConfig();
    return Boolean(cfg.baseUrl && cfg.apiKey && cfg.customerCode);
  }

  private computePricing(
    serviceCode: string,
    weightGrams: number,
    dimensionsCm: { length: number; width: number; height: number },
  ) {
    const spec = DTDC_SERVICES.find((svc) => svc.code === serviceCode);
    if (!spec) {
      throw new Error(`Unknown DTDC service ${serviceCode}`);
    }
    const chargeable = chargeableWeightGrams(weightGrams, dimensionsCm);
    const slabs = slabsFor(chargeable);
    const wholesalePaise = spec.wholesaleBasePaise + (slabs - 1) * spec.wholesalePer500gPaise;
    const rtoWholesalePaise = spec.rtoBasePaise + (slabs - 1) * spec.rtoPer500gPaise;

    const cfg = dtdcConfig();
    const markupPctPaise = Math.round((wholesalePaise * cfg.markupPct) / 100);
    const brandPaise = wholesalePaise + markupPctPaise + cfg.markupFlatPaise;
    const rtoMarkupPctPaise = Math.round((rtoWholesalePaise * cfg.markupPct) / 100);
    const rtoBrandPaise = rtoWholesalePaise + rtoMarkupPctPaise + cfg.markupFlatPaise;

    return {
      spec,
      chargeableWeightGrams: chargeable,
      wholesalePaise,
      brandPaise,
      rtoBrandPaise,
    };
  }

  async getRates(input: RateInput): Promise<RateQuote[]> {
    if (!this.isAvailable()) return [];
    const pickupDate = new Date().toISOString().slice(0, 10);

    return DTDC_SERVICES.map((svc) => {
      const pricing = this.computePricing(svc.code, input.weightGrams, input.dimensionsCm);
      return {
        provider: this.id,
        courier: "DTDC",
        serviceCode: svc.code,
        service: svc.mode,
        amountPaise: pricing.brandPaise,
        wholesaleAmountPaise: pricing.wholesalePaise,
        rtoAmountPaise: pricing.rtoBrandPaise,
        deliveryDays: svc.deliveryDays,
        etaDate: addDays(pickupDate, svc.deliveryDays),
        chargeableWeightGrams: pricing.chargeableWeightGrams,
        isDemo: false,
        recommended: false,
      };
    });
  }

  async book(input: BookingRequest, idempotencyKey: string): Promise<BookingResult> {
    if (!this.isAvailable()) {
      throw new Error("DTDC credentials are not configured");
    }

    const cfg = dtdcConfig();
    const pricing = this.computePricing(
      input.serviceCode,
      input.weightGrams,
      input.dimensionsCm,
    );
    const serviceType =
      pricing.spec.mode === "Air" ? cfg.airServiceType : cfg.surfaceServiceType;

    const itemsSummary =
      input.items.map((item) => `${item.name} x${item.quantity}`).join(", ").slice(0, 200) ||
      "Order items";

    const payload = {
      consignments: [
        {
          customer_code: cfg.customerCode,
          service_type_id: serviceType,
          load_type: "NON-DOCUMENT",
          description: itemsSummary,
          dimension_unit: "cm",
          length: String(input.dimensionsCm.length),
          width: String(input.dimensionsCm.width),
          height: String(input.dimensionsCm.height),
          weight_unit: "kg",
          weight: (input.weightGrams / 1000).toFixed(3),
          declared_value: String(Math.max(1, Math.round(input.declaredValuePaise / 100))),
          num_pieces: "1",
          origin_details: {
            name: input.pickup.label,
            phone: "0000000000",
            address_line_1: input.pickup.house,
            address_line_2: input.pickup.landmark ?? "",
            pincode: input.pickup.pincode,
            city: input.pickup.city,
            state: input.pickup.state,
          },
          destination_details: {
            name: input.delivery.name,
            phone: input.delivery.phone,
            address_line_1: input.delivery.house,
            address_line_2: input.delivery.landmark ?? "",
            pincode: input.delivery.pincode,
            city: input.delivery.city,
            state: input.delivery.state,
          },
          customer_reference_number: input.orderRef,
          client_order_reference: idempotencyKey,
          cod_collection_mode: input.paymentMode === "cod" ? "cash" : "",
          cod_amount:
            input.paymentMode === "cod"
              ? String(Math.max(0, Math.round(input.codAmountPaise / 100)))
              : "0",
          commodity_id: "Other",
        },
      ],
    };

    const res = await undici.fetch(`${cfg.baseUrl}${cfg.bookPath}`, {
      method: "POST",
      signal: AbortSignal.timeout(DTDC_HTTP_TIMEOUT_MS),
      headers: {
        "Content-Type": "application/json",
        "api-key": cfg.apiKey,
      },
      body: JSON.stringify(payload),
    });

    const data = (await res.json().catch(() => ({}))) as {
      status?: string;
      message?: string;
      reason?: string;
      awb?: string;
      reference_number?: string;
      data?: Array<{
        success?: boolean;
        reference_number?: string;
        awb?: string;
        message?: string;
        reason?: string;
      }>;
    };

    if (!res.ok) {
      throw new Error(data?.message || data?.reason || `DTDC booking failed (${res.status})`);
    }

    const first = Array.isArray(data?.data) ? data.data[0] : undefined;
    if (data?.status === "FAILED" || first?.success === false) {
      throw new Error(first?.message || first?.reason || data?.message || "DTDC rejected booking");
    }

    const awb = String(first?.reference_number || first?.awb || data?.reference_number || data?.awb || "").trim();
    if (!awb) {
      throw new Error("DTDC response did not include an AWB number");
    }

    const pickupDate = new Date().toISOString().slice(0, 10);
    return {
      providerShipmentId: awb,
      awb,
      bookedAt: new Date(),
      chargedAmountPaise: pricing.brandPaise,
      wholesaleCostPaise: pricing.wholesalePaise,
      rtoAmountPaise: pricing.rtoBrandPaise,
      expectedDelivery: addDays(pickupDate, pricing.spec.deliveryDays),
      chargeableWeightGrams: pricing.chargeableWeightGrams,
    };
  }

  label(shipment: LabelShipment, order: LabelOrder, brand: LabelBrand): string {
    return renderLabelHtml(shipment, order, brand);
  }

  async track(providerShipmentId: string): Promise<TrackingScan[]> {
    if (!this.isAvailable() || !providerShipmentId) return [];
    const cfg = dtdcConfig();
    const token = cfg.trackingApiKey || cfg.apiKey;

    const res = await undici.fetch(`${cfg.baseUrl}${cfg.trackPath}`, {
      method: "POST",
      signal: AbortSignal.timeout(DTDC_HTTP_TIMEOUT_MS),
      headers: {
        "Content-Type": "application/json",
        "api-key": cfg.apiKey,
        "X-Access-Token": token,
      },
      body: JSON.stringify({
        trkType: "cnno",
        strcnno: providerShipmentId,
        addtnlDtl: "Y",
      }),
    });

    if (!res.ok) {
      this.logger.warn(`DTDC track HTTP ${res.status} for ${providerShipmentId}`);
      return [];
    }

    const data = (await res.json().catch(() => ({}))) as {
      trackDetails?: Array<{
        strAction?: string;
        strOrigin?: string;
        strDestination?: string;
        strActionDate?: string;
        strActionTime?: string;
        sTrRemarks?: string;
      }>;
      data?: Array<{
        status?: string;
        location?: string;
        timestamp?: string;
        remark?: string;
      }>;
    };

    if (Array.isArray(data?.trackDetails)) {
      return data.trackDetails.map((item) => ({
        status: String(item.strAction || "In Transit"),
        location: String(item.strDestination || item.strOrigin || "DTDC Hub"),
        time: `${item.strActionDate || ""} ${item.strActionTime || ""}`.trim() || new Date().toISOString(),
        ...(item.sTrRemarks ? { remark: String(item.sTrRemarks) } : {}),
      }));
    }

    if (Array.isArray(data?.data)) {
      return data.data.map((item) => ({
        status: String(item.status || "In Transit"),
        location: String(item.location || "DTDC Hub"),
        time: String(item.timestamp || new Date().toISOString()),
        ...(item.remark ? { remark: String(item.remark) } : {}),
      }));
    }

    return [];
  }

  async lookupBooking(
    orderRef: string,
    idempotencyKey: string,
  ): Promise<
    | { found: true; booking: BookingResult }
    | { found: false }
    | { found: "unknown" }
  > {
    if (!this.isAvailable()) return { found: "unknown" };
    const cfg = dtdcConfig();
    const token = cfg.trackingApiKey || cfg.apiKey;

    try {
      const res = await undici.fetch(`${cfg.baseUrl}${cfg.lookupPath}`, {
        method: "POST",
        signal: AbortSignal.timeout(DTDC_HTTP_TIMEOUT_MS),
        headers: {
          "Content-Type": "application/json",
          "api-key": cfg.apiKey,
          "X-Access-Token": token,
        },
        body: JSON.stringify({
          trkType: "refno",
          strcnno: orderRef,
          customerCode: cfg.customerCode,
          customerReferenceNumber: orderRef,
          clientOrderReference: idempotencyKey,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        statusCode?: number;
        status?: string;
        message?: string;
        trackHeader?: { strShipmentNo?: string };
        data?: Array<{ reference_number?: string; awb?: string }>;
      };

      if (res.status === 404) return { found: false };
      if (!res.ok) return { found: "unknown" };

      const awb = String(
        data?.trackHeader?.strShipmentNo ||
          data?.data?.[0]?.reference_number ||
          data?.data?.[0]?.awb ||
          "",
      ).trim();

      if (awb) {
        return {
          found: true,
          booking: {
            providerShipmentId: awb,
            awb,
            bookedAt: new Date(),
          },
        };
      }

      const msg = String(data?.message || data?.status || "").toLowerCase();
      if (msg.includes("not found") || msg.includes("no record") || msg.includes("invalid")) {
        return { found: false };
      }

      return { found: "unknown" };
    } catch (error) {
      this.logger.warn(
        `DTDC booking lookup failed for ${orderRef}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { found: "unknown" };
    }
  }

  async cancel(providerShipmentId: string): Promise<{ cancelled: boolean; reason?: string }> {
    if (!this.isAvailable()) {
      return { cancelled: false, reason: "DTDC credentials are not configured" };
    }

    const cfg = dtdcConfig();
    const res = await undici.fetch(`${cfg.baseUrl}${cfg.cancelPath}`, {
      method: "POST",
      signal: AbortSignal.timeout(DTDC_HTTP_TIMEOUT_MS),
      headers: {
        "Content-Type": "application/json",
        "api-key": cfg.apiKey,
      },
      body: JSON.stringify({
        AWBNo: [providerShipmentId],
        customerCode: cfg.customerCode,
      }),
    });

    const data = (await res.json().catch(() => ({}))) as {
      status?: string;
      message?: string;
      reason?: string;
      successConsignments?: Array<{ awbNo?: string; success?: boolean; reason?: string }>;
      failures?: Array<{ awbNo?: string; reason?: string }>;
    };

    if (!res.ok) {
      return {
        cancelled: false,
        reason: data?.message || data?.reason || `DTDC cancellation failed (${res.status})`,
      };
    }

    const failure = Array.isArray(data?.failures) ? data.failures[0] : undefined;
    if (failure) {
      return { cancelled: false, reason: failure.reason || "DTDC refused cancellation" };
    }

    const first = Array.isArray(data?.successConsignments)
      ? data.successConsignments[0]
      : undefined;
    if (first && first.success === false) {
      return { cancelled: false, reason: first.reason || "DTDC refused cancellation" };
    }

    if (data?.status === "FAILED") {
      return { cancelled: false, reason: data?.message || data?.reason || "DTDC refused cancellation" };
    }

    return { cancelled: true };
  }
}
