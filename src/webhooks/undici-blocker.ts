import * as dns from "dns";
import * as undici from "undici";
import { isPrivateAddress } from "../common/url-safety";

/** Shared SSRF guard. Checks if an IP address is public (not in blocked ranges). */
export function assertPublicAddress(ip: string): boolean {
  return !isPrivateAddress(ip);
}

/**
 * Create an undici Agent that enforces SSRF protection at connect time.
 * Every resolved address is validated before opening the socket so DNS
 * rebinding cannot bypass preflight validation.
 */
export function createUndiciAgent() {
  return new undici.Agent({
    connect: {
      lookup: (hostname: string, options: any, callback: any) => {
        dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
          if (err) {
            callback(err, []);
            return;
          }
          const list = Array.isArray(addresses) ? addresses : [];
          const allowed = list.filter((entry) => {
            const addr = entry?.address?.replace(/^::ffff:/i, "") ?? "";
            return addr.length > 0 && assertPublicAddress(addr);
          });

          if (allowed.length === 0 || allowed.length !== list.length) {
            callback(
              new Error(`SSRF: resolved address for ${hostname} is not allowed`),
              [],
            );
            return;
          }
          callback(null, options?.all ? allowed : allowed[0]?.address, options?.all ? undefined : allowed[0]?.family);
        });
      },
    },
  });
}
