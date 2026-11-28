import { describe, expect, it } from "vitest";
import { BadRequestException } from "@nestjs/common";
import { assertHttpsUrl, assertPublicWebhookUrl } from "./url-safety";

describe("URL safety", () => {
  it("rejects http webhook URLs", async () => {
    await expect(assertPublicWebhookUrl("http://example.com/hook")).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it("rejects loopback and private IPv4 webhook URLs", async () => {
    for (const url of [
      "https://127.0.0.1/hook",
      "https://10.0.0.5/hook",
      "https://192.168.1.10/hook",
      "https://169.254.169.254/latest/meta-data",
    ]) {
      await expect(assertPublicWebhookUrl(url), url).rejects.toBeInstanceOf(BadRequestException);
    }
  });

  it("rejects loopback IPv6 webhook URLs", async () => {
    await expect(assertPublicWebhookUrl("https://[::1]/hook")).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it("accepts a public IP webhook URL without DNS", async () => {
    const url = await assertPublicWebhookUrl("https://8.8.8.8/hook");
    expect(url.href).toBe("https://8.8.8.8/hook");
  });

  it("requires https for return URLs", () => {
    expect(() => assertHttpsUrl("http://store.example/return", "returnUrl")).toThrow(
      BadRequestException,
    );
    expect(assertHttpsUrl("https://store.example/return", "returnUrl").protocol).toBe("https:");
  });
});
