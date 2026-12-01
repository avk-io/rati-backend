import { describe, expect, it, vi } from "vitest";
import { CronLockService } from "./cron-lock.service";

describe("CronLockService", () => {
  it("executes fn and releases lock when acquired", async () => {
    const prisma = {
      $queryRaw: vi.fn().mockResolvedValue([{ name: "test:job" }]),
      $executeRaw: vi.fn().mockResolvedValue(1),
    };
    const locks = new CronLockService(prisma as never);
    const task = vi.fn().mockResolvedValue({ ok: true });

    const res = await locks.withLock("test:job", 60_000, task);
    expect(res).toEqual({ ok: true });
    expect(task).toHaveBeenCalledTimes(1);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it("skips execution when another instance holds the lock", async () => {
    const prisma = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      $executeRaw: vi.fn(),
    };
    const locks = new CronLockService(prisma as never);
    const task = vi.fn();

    const res = await locks.withLock("test:job", 60_000, task);
    expect(res).toEqual({ skipped: true });
    expect(task).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });
});
