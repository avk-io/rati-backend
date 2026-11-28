import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import type { AnalyticsQueryDto } from "./admin.dto";

const LOW_WALLET_THRESHOLD_PAISE = 50_000; // ₹500

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

@Injectable()
export class AdminAnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  async getAnalytics(query: AnalyticsQueryDto) {
    const windowDays = query.windowDays ?? 14;
    const now = new Date();
    const startDate = new Date(now);
    startDate.setUTCHours(0, 0, 0, 0);
    startDate.setUTCDate(startDate.getUTCDate() - (windowDays - 1));
    const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    const [
      orders,
      windowOrders,
      brands,
      sessionsByStatus,
      otpTotal,
      otpVerified,
      pendingNdrCount,
      activeReturnCount,
      failedWebhooks24h,
    ] = await Promise.all([
      this.prisma.order.findMany({
        select: {
          brandId: true,
          amount: true,
          paymentMode: true,
          status: true,
        },
      }),
      this.prisma.order.findMany({
        where: { createdAt: { gte: startDate } },
        select: {
          amount: true,
          paymentMode: true,
          createdAt: true,
        },
      }),
      this.prisma.brand.findMany({
        include: {
          wallets: { select: { balancePaise: true } },
        },
      }),
      this.prisma.checkoutSession.groupBy({
        by: ["status"],
        _count: { _all: true },
      }),
      this.prisma.otpVerification.count(),
      this.prisma.otpVerification.count({ where: { verified: true } }),
      this.prisma.nDRCase.count({ where: { status: "pending" } }),
      this.prisma.returnCase.count({ where: { status: { not: "returned" } } }),
      this.prisma.webhookDelivery.count({
        where: { errorMessage: { not: null }, createdAt: { gte: dayAgo } },
      }),
    ]);

    let totalGmvPaise = 0;
    let deliveredOrders = 0;
    let deliveredGmvPaise = 0;
    let prepaidOrders = 0;
    let prepaidGmvPaise = 0;
    let codOrders = 0;
    let codGmvPaise = 0;
    let ndrCount = 0;
    let rtoCount = 0;

    const brandStats = new Map<
      string,
      {
        ordersCount: number;
        gmvPaise: number;
        prepaidCount: number;
        codCount: number;
        rtoCount: number;
      }
    >();

    for (const order of orders) {
      const amountPaise = Math.round(Number(order.amount || 0) * 100);
      totalGmvPaise += amountPaise;

      const isPrepaid = order.paymentMode === "prepaid";
      if (isPrepaid) {
        prepaidOrders += 1;
        prepaidGmvPaise += amountPaise;
      } else {
        codOrders += 1;
        codGmvPaise += amountPaise;
      }

      if (order.status === "Delivered") {
        deliveredOrders += 1;
        deliveredGmvPaise += amountPaise;
      } else if (order.status === "NDR") {
        ndrCount += 1;
      } else if (order.status === "RTO") {
        rtoCount += 1;
      }

      if (order.brandId) {
        const prev = brandStats.get(order.brandId) ?? {
          ordersCount: 0,
          gmvPaise: 0,
          prepaidCount: 0,
          codCount: 0,
          rtoCount: 0,
        };
        prev.ordersCount += 1;
        prev.gmvPaise += amountPaise;
        if (isPrepaid) prev.prepaidCount += 1;
        else prev.codCount += 1;
        if (order.status === "RTO") prev.rtoCount += 1;
        brandStats.set(order.brandId, prev);
      }
    }

    const totalOrders = orders.length;
    const avgOrderValuePaise = totalOrders > 0 ? Math.round(totalGmvPaise / totalOrders) : 0;
    const prepaidSharePct =
      totalOrders > 0 ? Math.round((prepaidOrders / totalOrders) * 1000) / 10 : 0;
    const ndrRatePct =
      totalOrders > 0 ? Math.round((ndrCount / totalOrders) * 1000) / 10 : 0;
    const rtoRatePct =
      totalOrders > 0 ? Math.round((rtoCount / totalOrders) * 1000) / 10 : 0;

    // Daily trend series across the requested window
    const dayMap = new Map<
      string,
      { date: string; orders: number; gmvPaise: number; prepaidOrders: number; codOrders: number }
    >();
    for (let i = 0; i < windowDays; i++) {
      const d = new Date(startDate);
      d.setUTCDate(startDate.getUTCDate() + i);
      const key = isoDay(d);
      dayMap.set(key, { date: key, orders: 0, gmvPaise: 0, prepaidOrders: 0, codOrders: 0 });
    }

    let windowGmvPaise = 0;
    for (const order of windowOrders) {
      const amountPaise = Math.round(Number(order.amount || 0) * 100);
      windowGmvPaise += amountPaise;
      const key = isoDay(order.createdAt);
      const bucket = dayMap.get(key);
      if (bucket) {
        bucket.orders += 1;
        bucket.gmvPaise += amountPaise;
        if (order.paymentMode === "prepaid") bucket.prepaidOrders += 1;
        else bucket.codOrders += 1;
      }
    }

    // Checkout conversion funnel
    const sessionCount = (status: string) =>
      sessionsByStatus.find((s) => s.status === status)?._count._all ?? 0;
    const sessionsCompleted = sessionCount("completed");
    const sessionsActive = sessionCount("active");
    const sessionsExpired = sessionCount("expired");
    const sessionsCreated = sessionsCompleted + sessionsActive + sessionsExpired;
    const conversionRatePct =
      sessionsCreated > 0
        ? Math.round((sessionsCompleted / sessionsCreated) * 1000) / 10
        : 0;
    const otpVerificationRatePct =
      otpTotal > 0 ? Math.round((otpVerified / otpTotal) * 1000) / 10 : 0;

    // Top brands & low-wallet alerts
    const topBrands = brands
      .map((b) => {
        const stats = brandStats.get(b.id) ?? {
          ordersCount: 0,
          gmvPaise: 0,
          prepaidCount: 0,
          codCount: 0,
          rtoCount: 0,
        };
        return {
          id: b.id,
          name: b.name,
          status: b.status,
          city: b.city,
          state: b.state,
          walletBalancePaise: b.wallets[0]?.balancePaise ?? 0,
          ...stats,
        };
      })
      .sort((a, b) => b.gmvPaise - a.gmvPaise || b.ordersCount - a.ordersCount)
      .slice(0, 10);

    const lowWalletBrands = brands
      .filter(
        (b) =>
          b.status === "active" &&
          (b.wallets[0]?.balancePaise ?? 0) < LOW_WALLET_THRESHOLD_PAISE,
      )
      .map((b) => ({
        id: b.id,
        name: b.name,
        balancePaise: b.wallets[0]?.balancePaise ?? 0,
      }))
      .sort((a, b) => a.balancePaise - b.balancePaise)
      .slice(0, 10);

    const suspendedBrandsCount = brands.filter((b) => b.status === "suspended").length;

    return {
      windowDays,
      summary: {
        totalOrders,
        totalGmvPaise,
        deliveredOrders,
        deliveredGmvPaise,
        avgOrderValuePaise,
        prepaidOrders,
        prepaidGmvPaise,
        codOrders,
        codGmvPaise,
        prepaidSharePct,
        ndrCount,
        ndrRatePct,
        rtoCount,
        rtoRatePct,
        windowOrders: windowOrders.length,
        windowGmvPaise,
      },
      funnel: {
        sessionsCreated,
        sessionsCompleted,
        sessionsActive,
        sessionsExpired,
        otpRequested: otpTotal,
        otpVerified,
        conversionRatePct,
        otpVerificationRatePct,
      },
      dailySeries: Array.from(dayMap.values()),
      topBrands,
      alerts: {
        lowWalletBrands,
        pendingNdrCount,
        activeReturnCount,
        failedWebhooks24h,
        suspendedBrandsCount,
      },
      generatedAt: now.toISOString(),
    };
  }
}
