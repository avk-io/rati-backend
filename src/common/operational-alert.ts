import type { Logger } from "@nestjs/common";
import * as undici from "undici";
import { adminAlertWebhookUrl } from "../config/env";

export async function notifyAdminAlert(
  logger: Logger,
  event: string,
  details: Record<string, unknown>,
  severity: "warn" | "critical" = "critical",
): Promise<void> {
  const message = `[ADMIN ALERT][${severity.toUpperCase()}] ${event}: ${JSON.stringify(details)}`;
  if (severity === "critical") {
    logger.error(message);
  } else {
    logger.warn(message);
  }

  const webhookUrl = adminAlertWebhookUrl();
  if (!webhookUrl) return;

  try {
    await undici.fetch(webhookUrl, {
      method: "POST",
      signal: AbortSignal.timeout(5_000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        event,
        severity,
        timestamp: new Date().toISOString(),
        details,
      }),
    });
  } catch (error) {
    logger.warn(
      `Could not deliver admin alert webhook for ${event}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
