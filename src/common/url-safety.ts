import { BadRequestException } from "@nestjs/common";
import { promises as dns } from "dns";
import { isIP } from "net";

function ipv4Parts(value: string): number[] | null {
  const parts = value.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return null;
  }
  return parts;
}

function isPrivateIpv4(value: string): boolean {
  const parts = ipv4Parts(value);
  if (!parts) return true;
  const [a, b, c] = parts;

  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function isPrivateIpv6(value: string): boolean {
  const address = value.toLowerCase().split("%")[0];
  if (address === "::" || address === "::1") return true;
  if (address.startsWith("fc") || address.startsWith("fd")) return true;
  if (/^fe[89ab]/.test(address)) return true;
  if (address.startsWith("ff")) return true;
  if (address.startsWith("2001:db8:")) return true;
  if (address.startsWith("64:ff9b:")) return true;

  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIpv4(mapped[1]);

  return false;
}

export function isPrivateAddress(value: string): boolean {
  const family = isIP(value);
  if (family === 4) return isPrivateIpv4(value);
  if (family === 6) return isPrivateIpv6(value);
  return true;
}

export function assertHttpsUrl(value: string, field: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BadRequestException(`${field} must be an absolute https URL`);
  }
  if (url.protocol !== "https:") {
    throw new BadRequestException(`${field} must use https`);
  }
  if (url.username || url.password) {
    throw new BadRequestException(`${field} must not contain credentials`);
  }
  if (!url.hostname) {
    throw new BadRequestException(`${field} must include a hostname`);
  }
  return url;
}

/**
 * Rejects webhook URLs that point at loopback, private, link-local, reserved or
 * metadata addresses. Hostnames are resolved before accepting them so an
 * internal name cannot slip through.
 */
export async function assertPublicWebhookUrl(value: string, field = "webhookUrl"): Promise<URL> {
  const url = assertHttpsUrl(value, field);
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");

  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname === "metadata.google.internal"
  ) {
    throw new BadRequestException(`${field} must point to a public host`);
  }

  if (isIP(hostname)) {
    if (isPrivateAddress(hostname)) {
      throw new BadRequestException(`${field} must point to a public host`);
    }
    return url;
  }

  let addresses: Array<{ address: string }>;
  try {
    addresses = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new BadRequestException(`${field} hostname could not be resolved`);
  }

  if (addresses.length === 0 || addresses.some((entry) => isPrivateAddress(entry.address))) {
    throw new BadRequestException(`${field} must point to a public host`);
  }

  return url;
}
