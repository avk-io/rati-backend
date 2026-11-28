import * as crypto from "crypto";

/**
 * Demo AWBs are 11 digits, like the real thing, but they are never presented as
 * a courier-issued number: the shipment row carries isDemo=true and the label
 * says so.
 */
export function generateDemoAwb(): string {
  return String(crypto.randomInt(10_000_000_000, 100_000_000_000));
}
