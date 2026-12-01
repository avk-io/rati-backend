import { Injectable } from "@nestjs/common";

import { isProduction } from "../config/env";
import type { CourierAdapter, RateInput } from "./adapter";
import { createDemoAdapter } from "./demo-adapter";

/**
 * Demo Blue Dart adapter.
 *
 * Replace this file with a real integration that implements CourierAdapter and
 * calls Blue Dart. Nothing outside this folder needs to change.
 */
@Injectable()
export class BlueDartDemoAdapter implements CourierAdapter {
  readonly id = "bluedart";

  private readonly delegate = createDemoAdapter(this.id, "Blue Dart");

  capabilities() {
    return this.delegate.capabilities();
  }

  isAvailable(): boolean {
    if (isProduction()) return false;
    return this.delegate.isAvailable();
  }

  getRates(input: RateInput) {
    return this.delegate.getRates(input);
  }

  book(...args: Parameters<CourierAdapter["book"]>) {
    return this.delegate.book(...args);
  }

  label(...args: Parameters<CourierAdapter["label"]>) {
    return this.delegate.label(...args);
  }

  track(providerShipmentId: string) {
    return this.delegate.track(providerShipmentId);
  }

  cancel(providerShipmentId: string) {
    return this.delegate.cancel(providerShipmentId);
  }
}
