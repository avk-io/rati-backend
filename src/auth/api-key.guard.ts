import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import * as crypto from "crypto";

const SESSION_ID_PATTERN = /^chk_[A-Za-z0-9_]+$/;

/**
 * Routes that are intentionally reachable without an API key.
 *
 * Everything else is authenticated. Keep this list explicit: a prefix rule such
 * as `startsWith("/webhooks")` once exposed the whole inbound webhook surface.
 */
export function isPublicRoute(path: string, method: string): boolean {
  const cleanPath = (path.split("?")[0].replace(/\/+$/, "") || "/");
  const upperMethod = (method || "GET").toUpperCase();

  // Service metadata / assets
  if (upperMethod === "GET" && (cleanPath === "/" || cleanPath === "/checkout.js")) return true;
  if (upperMethod === "GET" && (cleanPath === "/health" || cleanPath === "/health/ready")) return true;

  // /admin has its own session/role guards. Brand API keys must never grant
  // access here, so the brand guard ignores the whole namespace.
  if (cleanPath === "/admin" || cleanPath.startsWith("/admin/")) return true;

  // Hosted checkout reads its own session (the session id is the capability).
  if (
    upperMethod === "GET" &&
    (cleanPath.startsWith("/checkout/session/") || cleanPath.startsWith("/checkout/sessions/"))
  ) {
    const id = cleanPath.split("/").pop() || "";
    return SESSION_ID_PATTERN.test(id);
  }

  // Hosted checkout browser calls. Each one validates its own session, OTP and
  // rate limits; none of them accept a price from the browser.
  if (
    upperMethod === "POST" &&
    [
      "/checkout/rates",
      "/checkout/send-otp",
      "/checkout/verify-otp",
      "/checkout/order",
      "/checkout/orders",
    ].includes(cleanPath)
  ) {
    return true;
  }

  // Courier/provider tracking callbacks authenticate with their own shared
  // secret inside the controller (X-Tracking-Secret).
  if (upperMethod === "POST" && cleanPath === "/webhooks/tracking") return true;

  // Razorpay webhooks authenticate via HMAC-SHA256 of raw HTTP body bytes
  // (X-Razorpay-Signature) inside the controller.
  if (upperMethod === "POST" && cleanPath === "/webhooks/razorpay") return true;

  return false;
}

export function hashApiKey(key: string): string {
  return crypto.createHash("sha256").update(String(key).trim()).digest("hex");
}

export function safeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(private prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const path: string = request.originalUrl || request.url || request.path || "";
    const method: string = request.method || "GET";

    if (request.query?.api_key) {
      throw new UnauthorizedException(
        "API keys in query strings are not accepted. Send X-API-Key as a header.",
      );
    }

    const apiKey =
      request.headers["x-api-key"] ||
      (request.headers["authorization"]?.startsWith("Bearer ")
        ? request.headers["authorization"].slice(7).trim()
        : null);

    const lookup = async (key: string) => {
      const brand = await this.prisma.brand.findUnique({
        where: { apiKeyHash: hashApiKey(key) },
      });
      if (brand) {
        if (brand.status === "suspended") {
          throw new ForbiddenException("This brand is suspended");
        }
        request.brand = brand;
        request.brandId = brand.id;
        request.tenantId = brand.id;
      }
      return brand;
    };

    if (isPublicRoute(path, method)) {
      // A valid key on a public route still provides brand context when a
      // handler wants it; an invalid one is ignored rather than rejected.
      if (apiKey) await lookup(apiKey);
      return true;
    }

    if (!apiKey) {
      throw new UnauthorizedException("Missing X-API-Key header");
    }

    const brand = await lookup(apiKey);
    if (!brand) {
      throw new UnauthorizedException("Invalid API key provided");
    }
    return true;
  }
}
