import { Injectable } from "@nestjs/common";

import type { CourierAdapter } from "./adapter";
import { BlueDartDemoAdapter } from "./bluedart.adapter";
import { DtdcDemoAdapter } from "./dtdc.adapter";

/**
 * Single place that knows which couriers exist.
 *
 * Adding a courier = implement CourierAdapter + add it to this constructor.
 * Orders, checkout and the dashboard never reference a courier by name.
 */
@Injectable()
export class CourierRegistry {
  private readonly adapters: Map<string, CourierAdapter>;

  constructor(bluedart: BlueDartDemoAdapter, dtdc: DtdcDemoAdapter) {
    const list: CourierAdapter[] = [bluedart, dtdc];
    this.adapters = new Map(list.map((adapter) => [adapter.id, adapter]));
  }

  get(id: string): CourierAdapter | undefined {
    return this.adapters.get(id);
  }

  /** Couriers that are configured and can actually answer. No placeholders. */
  available(): CourierAdapter[] {
    return [...this.adapters.values()].filter((adapter) => adapter.isAvailable());
  }
}
