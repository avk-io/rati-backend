import { Injectable, NotImplementedException } from "@nestjs/common";

export interface ChannelInfo {
  id: string;
  name: string;
  state: "connected" | "disconnected";
  storeUrl?: string;
  lastSyncedAt?: string;
  syncedOrdersCount: number;
}

/**
 * Store-channel import (Shopify/WooCommerce sync) is not implemented.
 *
 * The previous version kept an in-memory list that reset on every restart and
 * returned invented order counts. Shipping that as a "connected channel" in
 * production would be a lie, so the API now reports the integration as
 * unavailable until a real adapter exists. Orders that matter come from Rati
 * Checkout, not from a fake sync.
 */
@Injectable()
export class ChannelsService {
  getChannels(): ChannelInfo[] {
    return [];
  }

  connect(): never {
    throw new NotImplementedException(
      "Store channel sync is not available yet. Rati Checkout orders do not require a channel connection.",
    );
  }

  disconnect(): never {
    throw new NotImplementedException("Store channel sync is not available yet.");
  }

  syncOrders(): never {
    throw new NotImplementedException("Store channel sync is not available yet.");
  }
}
