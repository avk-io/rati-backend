import { Injectable } from "@nestjs/common";

import type { CourierAdapter, RateInput } from "./adapter";
import { createDemoAdapter } from "./demo-adapter";

/**
 * Demo DTDC adapter.
 *
 * Replace this file with a real integration that implements CourierAdapter and
 * calls DTDC. Nothing outside this folder needs to change.
 */
@Injectable()
export class DtdcDemoAdapter implements CourierAdapter {
  readonly id = "dtdc";

  private readonly delegate = createDemoAdapter(this.id, "DTDC");

  capabilities() {
    return this.delegate.capabilities();
  }

  isAvailable(): boolean {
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
