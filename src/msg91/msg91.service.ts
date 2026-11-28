import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { isProduction, otpDevModeEnabled } from "../config/env";

@Injectable()
export class Msg91Service {
  private readonly logger = new Logger(Msg91Service.name);

  constructor(private config: ConfigService) {}

  private get authKey() {
    return this.config.get<string>("MSG91_AUTH_KEY") || "";
  }

  private get templateId() {
    return this.config.get<string>("MSG91_TEMPLATE_ID") || "";
  }

  isConfigured(): boolean {
    return !!this.authKey && !!this.templateId;
  }

  /**
   * Development fallback. Never reachable in production: env validation
   * requires MSG91_AUTH_KEY there and rejects OTP_DEV_MODE.
   */
  isDevFallbackEnabled(): boolean {
    return !isProduction() && !this.isConfigured() && otpDevModeEnabled();
  }

  async sendOtp(phone: string, otp: string): Promise<{ success: boolean; message: string }> {
    const cleanPhone = phone.replace(/\D/g, "").slice(-10);

    if (!this.isConfigured()) {
      if (this.isDevFallbackEnabled()) {
        this.logger.warn(`[MSG91-DEV] Phone: ${cleanPhone} | OTP: ${otp} (development fallback, SMS not sent)`);
        return { success: true, message: "OTP generated in development mode" };
      }
      this.logger.error("[MSG91] SMS provider is not configured");
      return { success: false, message: "SMS provider is not configured" };
    }

    try {
      const params = new URLSearchParams({
        otp,
        mobile: `91${cleanPhone}`,
        authkey: this.authKey,
        template_id: this.templateId,
        otp_expiry: "5",
        otp_length: "6",
        realTimeResponse: "1",
      });
      const res = await fetch(`https://control.msg91.com/api/v5/otp?${params.toString()}`, {
        method: "POST",
        signal: AbortSignal.timeout(10_000),
      });
      const data = (await res.json().catch(() => ({}))) as { type?: string; message?: string };

      if (res.ok && data.type === "success") {
        return { success: true, message: data.message || "OTP sent" };
      }
      this.logger.error(`[MSG91] Send failed: HTTP ${res.status} ${data.message || ""}`);
      return { success: false, message: data.message || "Failed to send OTP" };
    } catch (e) {
      const message = e instanceof Error ? e.message : "Network error";
      this.logger.error(`[MSG91] Error sending SMS: ${message}`);
      return { success: false, message: "Could not reach the SMS provider" };
    }
  }
}
