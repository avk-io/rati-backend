import { describe, it, expect } from "vitest";
import { AppController } from "./app.controller.js";
import { PrismaService } from "./prisma/prisma.service.js";

describe("AppController", () => {
  const prisma = { $queryRaw: async () => [{ "?column?": 1 }] } as unknown as PrismaService;
  const controller = new AppController(prisma);

  it("returns service metadata instead of a placeholder string", () => {
    const info = controller.getInfo();
    expect(info.name).toBe("Rati API");
    expect(info.status).toBe("ok");
  });

  it("reports liveness", () => {
    expect(controller.getHealth().status).toBe("ok");
  });

  it("reports readiness after a database probe", async () => {
    await expect(controller.getReady()).resolves.toEqual({ status: "ready" });
  });

  it("serves the checkout client without any browser secret", () => {
    const script = controller.getCheckoutScript();
    expect(script).toContain("Rati Checkout");
    expect(script).toContain("window.location.href");
    expect(script).not.toContain("X-API-Key");
    expect(script).not.toContain("rati_demo_key");
  });
});
