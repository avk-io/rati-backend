import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { mergeMap } from "rxjs";
import { ADMIN_AUDIT_ACTION_METADATA } from "./admin.constants";
import { AdminAuditService } from "./admin-audit.service";
import type { AdminRequest } from "./admin.types";

const SECRET_KEY = /password|secret|token|apikey|api_key|authorization|cookie/i;
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const MAX_TEXT = 500;

/**
 * Explicit allowlist of non-secret body fields recorded in AuditLog metadata.
 * Unlisted keys (including arbitrary fields or secrets) are dropped so audit
 * rows remain concise and never persist sensitive credentials.
 */
const ALLOWED_BODY_FIELDS = new Set([
  "name",
  "city",
  "state",
  "pincode",
  "tagline",
  "returnUrl",
  "webhookUrl",
  "codFee",
  "initialBalanceRupees",
  "status",
  "role",
  "email",
  "type",
  "amountPaise",
  "reason",
  "idempotencyKey",
  "label",
  "house",
  "landmark",
  "isDefault",
  "prepaidDiscountPct",
  "freeShippingThreshold",
  "codEnabled",
  "allowedOrigins",
  "utrOrReference",
  "reference",
  "actualBalancePaise",
  "lowBalanceThresholdPaise",
  "criticalStopThresholdPaise",
]);

function sanitize(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (depth > 4) return "[TRUNCATED]";
  if (typeof value === "string") {
    return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}…` : value;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitize(item, depth + 1));
  }
  if (typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      output[key] = SECRET_KEY.test(key) ? "[REDACTED]" : sanitize(item, depth + 1);
    }
    return output;
  }
  return String(value);
}

function sanitizeAllowedBody(body: unknown): Record<string, unknown> | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    if (!ALLOWED_BODY_FIELDS.has(key)) continue;
    output[key] = SECRET_KEY.test(key) ? "[REDACTED]" : sanitize(value, 1);
  }
  return Object.keys(output).length > 0 ? output : undefined;
}

/**
 * Writes an AuditLog row for every successful mutating admin request. GETs are
 * not audited (they are not state changes) and failures are not audited here.
 */
@Injectable()
export class AdminAuditInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly audit: AdminAuditService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler) {
    const request = context.switchToHttp().getRequest<AdminRequest>();
    const method = String(request.method || "GET").toUpperCase();
    if (!MUTATING_METHODS.has(method)) return next.handle();

    const action =
      this.reflector.getAllAndOverride<string>(ADMIN_AUDIT_ACTION_METADATA, [
        context.getHandler(),
        context.getClass(),
      ]) || `${method.toLowerCase()} ${String(request.originalUrl || request.url || "").split("?")[0]}`;

    return next.handle().pipe(
      mergeMap(async (response: any) => {
        const params = request.params || {};
        const targetId =
          params.id ||
          params.brandId ||
          params.adminId ||
          params.deliveryId ||
          response?.brand?.id ||
          response?.admin?.id ||
          response?.order?.id ||
          response?.id ||
          null;

        const allowedBody = sanitizeAllowedBody(request.body);
        await this.audit.record(request, {
          action,
          targetType: action.split(".")[0] || null,
          targetId,
          metadata: {
            method,
            path: String(request.originalUrl || request.url || "").split("?")[0],
            adminId: request.adminId || request.admin?.id || null,
            params: sanitize(params),
            ...(allowedBody ? { body: allowedBody } : {}),
          },
        });
        return response;
      }),
    );
  }
}
