import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import {
  ADMIN_DEFAULT_STATS_RANGE_DAYS,
  ADMIN_MAX_STATS_RANGE_DAYS,
  ADMIN_ORDERS_EXPORT_ROW_CAP,
  SHIPPED_ORDER_STATUSES,
  type BrandStatsSortField,
} from "./admin.constants";
import type {
  AuditLogQueryDto,
  BrandListQueryDto,
  BrandStatsQueryDto,
  LedgerExportQueryDto,
  LedgerQueryDto,
  NdrListQueryDto,
  OrderExportQueryDto,
  OrderListQueryDto,
  OverviewQueryDto,
  ReturnListQueryDto,
  ShipmentListQueryDto,
  WalletListQueryDto,
  WebhookDeliveryQueryDto,
} from "./admin.dto";
import { CURSOR_ORDER, cursorWhere, encodeCursor, pageResult } from "./pagination";

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const EXPORT_BATCH_SIZE = 500;

function dayStart(value: string): Date {
  return new Date(value);
}

/** A date-only `to` filter includes the whole day. */
function dayEnd(value: string): Date {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return new Date(`${value}T23:59:59.999Z`);
  }
  return new Date(value);
}

function resolveDateRange(
  from?: string,
  to?: string,
  defaultDays = ADMIN_DEFAULT_STATS_RANGE_DAYS,
  maxDays = ADMIN_MAX_STATS_RANGE_DAYS,
): { fromDate: Date; toDate: Date } {
  const toDate = to ? dayEnd(to) : new Date();
  const fromDate = from
    ? dayStart(from)
    : new Date(toDate.getTime() - defaultDays * MS_PER_DAY);

  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
    throw new BadRequestException("Invalid date range");
  }
  if (fromDate.getTime() > toDate.getTime()) {
    throw new BadRequestException("from must be before or equal to to");
  }
  if (toDate.getTime() - fromDate.getTime() > maxDays * MS_PER_DAY) {
    throw new BadRequestException(`Date range cannot exceed ${maxDays} days`);
  }
  return { fromDate, toDate };
}

function paiseFromRupees(value: unknown): number {
  return Math.round(Number(value || 0) * 100);
}

const BRAND_STATS_ORDER_SQL: Record<BrandStatsSortField, Record<"asc" | "desc", Prisma.Sql>> = {
  shippedCount: {
    asc: Prisma.sql`"shippedCount" ASC, b.name ASC, b.id ASC`,
    desc: Prisma.sql`"shippedCount" DESC, b.name ASC, b.id ASC`,
  },
  totalOrders: {
    asc: Prisma.sql`"totalOrders" ASC, b.name ASC, b.id ASC`,
    desc: Prisma.sql`"totalOrders" DESC, b.name ASC, b.id ASC`,
  },
  codAmountPaise: {
    asc: Prisma.sql`"codAmountPaise" ASC, b.name ASC, b.id ASC`,
    desc: Prisma.sql`"codAmountPaise" DESC, b.name ASC, b.id ASC`,
  },
  lastOrderAt: {
    asc: Prisma.sql`"lastOrderAt" ASC NULLS LAST, b.name ASC, b.id ASC`,
    desc: Prisma.sql`"lastOrderAt" DESC NULLS LAST, b.name ASC, b.id ASC`,
  },
  name: {
    asc: Prisma.sql`LOWER(b.name) ASC, b.id ASC`,
    desc: Prisma.sql`LOWER(b.name) DESC, b.id ASC`,
  },
};

export interface OrderTimelineEntry {
  type: "status" | "scan";
  status: string;
  location: string | null;
  timestamp: string | null;
  source: "order" | "shipment" | "courier" | "ndr" | "return";
}

export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  // Spreadsheet formula injection guard.
  // If the cell starts with =, +, -, @, prepend apostrophe (keeps the leading char).
  // If the cell starts with tab or CR, strip the leading char and prepend apostrophe.
  if (/^[=+\-@]/.test(text)) {
    text = `'${text}`;
  } else if (text.length > 0 && /^\t/.test(text)) {
    text = `'${text.slice(1)}`;
  } else if (text.length > 0 && /^\r/.test(text)) {
    text = `'${text.slice(1)}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function csvRow(values: unknown[]): string {
  return values.map(csvCell).join(",");
}

@Injectable()
export class AdminQueryService {
  constructor(private readonly prisma: PrismaService) {}

  async overview(query?: OverviewQueryDto) {
    const now = new Date();
    const today = new Date(now);
    today.setUTCHours(0, 0, 0, 0);
    const weekAgo = new Date(now.getTime() - 7 * MS_PER_DAY);
    const dayAgo = new Date(now.getTime() - MS_PER_DAY);
    const { fromDate, toDate } = resolveDateRange(query?.from, query?.to);

    const [
      brandStatus,
      brandTotal,
      orderTotal,
      orderToday,
      orderWeek,
      orderStatus,
      ordersByBrand,
      walletSum,
      failedWebhooks,
      auditLastDay,
      activeAdmins,
    ] = await Promise.all([
      this.prisma.brand.groupBy({ by: ["status"], _count: { _all: true } }),
      this.prisma.brand.count(),
      this.prisma.order.count(),
      this.prisma.order.count({ where: { createdAt: { gte: today } } }),
      this.prisma.order.count({ where: { createdAt: { gte: weekAgo } } }),
      this.prisma.order.groupBy({ by: ["status"], _count: { _all: true } }),
      this.prisma.$queryRaw<
        Array<{ brandId: string; brandName: string; orderCount: number; shippedCount: number }>
      >`
        SELECT
          b.id AS "brandId",
          b.name AS "brandName",
          COUNT(o.id)::int AS "orderCount",
          COUNT(*) FILTER (
            WHERE o.status IN (${Prisma.join([...SHIPPED_ORDER_STATUSES])})
          )::int AS "shippedCount"
        FROM "Order" o
        INNER JOIN "Brand" b ON b.id = o."brandId"
        WHERE o."createdAt" >= ${fromDate}
          AND o."createdAt" <= ${toDate}
        GROUP BY b.id, b.name
        ORDER BY "orderCount" DESC, b.name ASC
        LIMIT 10
      `,
      this.prisma.wallet.aggregate({ _sum: { balancePaise: true } }),
      this.prisma.webhookDelivery.count({
        where: { errorMessage: { not: null }, createdAt: { gte: dayAgo } },
      }),
      this.prisma.auditLog.count({ where: { createdAt: { gte: dayAgo } } }),
      this.prisma.adminUser.count({ where: { status: "active" } }),
    ]);

    const activeBrands =
      brandStatus.find((row) => row.status === "active")?._count._all ?? 0;
    const suspendedBrands =
      brandStatus.find((row) => row.status === "suspended")?._count._all ?? 0;

    return {
      brands: {
        total: brandTotal,
        active: activeBrands,
        suspended: suspendedBrands,
      },
      orders: {
        total: orderTotal,
        today: orderToday,
        last7Days: orderWeek,
        byStatus: orderStatus
          .map((row) => ({ status: row.status, count: row._count._all }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 12),
      },
      ordersByBrand: ordersByBrand.map((row) => ({
        brandId: row.brandId,
        brandName: row.brandName,
        orderCount: Number(row.orderCount),
        shippedCount: Number(row.shippedCount),
      })),
      ordersByBrandRange: {
        from: fromDate.toISOString(),
        to: toDate.toISOString(),
      },
      wallets: {
        totalBalancePaise: walletSum._sum.balancePaise ?? 0,
      },
      webhookDeliveries: {
        failedLast24Hours: failedWebhooks,
      },
      auditLogs: {
        last24Hours: auditLastDay,
      },
      admins: {
        active: activeAdmins,
      },
      generatedAt: now.toISOString(),
    };
  }

  /**
   * Per-brand order stats computed in one grouped SQL query.
   * shippedCount includes: Pickup Scheduled, In Transit, Out for Delivery, Delivered, NDR, RTO.
   */
  async getBrandOrderStats(query: BrandStatsQueryDto) {
    const { fromDate, toDate } = resolveDateRange(query.from, query.to);
    const sortBy = query.sortBy ?? "shippedCount";
    const sortDir = query.sortDir ?? "desc";
    const orderSql = BRAND_STATS_ORDER_SQL[sortBy][sortDir];

    const rows = await this.prisma.$queryRaw<
      Array<{
        brandId: string;
        name: string;
        status: string;
        totalOrders: number;
        newCount: number;
        readyToShipCount: number;
        pickupScheduledCount: number;
        inTransitCount: number;
        outForDeliveryCount: number;
        deliveredCount: number;
        ndrCount: number;
        rtoCount: number;
        cancelledCount: number;
        shippedCount: number;
        codAmountPaise: bigint;
        lastOrderAt: Date | null;
      }>
    >`
      SELECT
        b.id AS "brandId",
        b.name AS "name",
        b.status AS "status",
        COUNT(o.id)::int AS "totalOrders",
        COUNT(*) FILTER (WHERE o.status = 'New')::int AS "newCount",
        COUNT(*) FILTER (WHERE o.status = 'Ready to Ship')::int AS "readyToShipCount",
        COUNT(*) FILTER (WHERE o.status = 'Pickup Scheduled')::int AS "pickupScheduledCount",
        COUNT(*) FILTER (WHERE o.status = 'In Transit')::int AS "inTransitCount",
        COUNT(*) FILTER (WHERE o.status = 'Out for Delivery')::int AS "outForDeliveryCount",
        COUNT(*) FILTER (WHERE o.status = 'Delivered')::int AS "deliveredCount",
        COUNT(*) FILTER (WHERE o.status = 'NDR')::int AS "ndrCount",
        COUNT(*) FILTER (WHERE o.status = 'RTO')::int AS "rtoCount",
        COUNT(*) FILTER (WHERE o.status = 'Cancelled')::int AS "cancelledCount",
        COUNT(*) FILTER (
          WHERE o.status IN (${Prisma.join([...SHIPPED_ORDER_STATUSES])})
        )::int AS "shippedCount",
        COALESCE(
          SUM(
            CASE
              WHEN o."paymentMode" = 'cod'
              THEN ROUND((COALESCE(o."codAmount", o.amount, 0) * 100)::numeric)
              ELSE 0
            END
          ),
          0
        )::bigint AS "codAmountPaise",
        MAX(o."createdAt") AS "lastOrderAt"
      FROM "Brand" b
      LEFT JOIN "Order" o
        ON o."brandId" = b.id
        AND o."createdAt" >= ${fromDate}
        AND o."createdAt" <= ${toDate}
      GROUP BY b.id, b.name, b.status
      ORDER BY ${orderSql}
    `;

    return {
      data: rows.map((row) => ({
        brandId: row.brandId,
        name: row.name,
        status: row.status,
        totalOrders: Number(row.totalOrders),
        statusCounts: {
          New: Number(row.newCount),
          "Ready to Ship": Number(row.readyToShipCount),
          "Pickup Scheduled": Number(row.pickupScheduledCount),
          "In Transit": Number(row.inTransitCount),
          "Out for Delivery": Number(row.outForDeliveryCount),
          Delivered: Number(row.deliveredCount),
          NDR: Number(row.ndrCount),
          RTO: Number(row.rtoCount),
          Cancelled: Number(row.cancelledCount),
        },
        shippedCount: Number(row.shippedCount),
        codAmountPaise: Number(row.codAmountPaise),
        lastOrderAt: row.lastOrderAt ? new Date(row.lastOrderAt).toISOString() : null,
      })),
      range: {
        from: fromDate.toISOString(),
        to: toDate.toISOString(),
      },
      shippedStatuses: [...SHIPPED_ORDER_STATUSES],
    };
  }

  async listBrands(query: BrandListQueryDto) {
    const limit = query.limit ?? 25;
    const where: Record<string, unknown> = {};
    if (query.status) where.status = query.status;
    if (query.q) where.name = { contains: query.q.trim(), mode: "insensitive" };

    const rows = await this.prisma.brand.findMany({
      where: { AND: [where, cursorWhere(query.cursor)] },
      include: {
        wallets: { select: { id: true, balancePaise: true } },
        _count: { select: { orders: true } },
      },
      orderBy: CURSOR_ORDER,
      take: limit + 1,
    });

    const page = pageResult(rows, limit);
    return {
      data: page.data.map((brand) => ({
        id: brand.id,
        name: brand.name,
        city: brand.city,
        state: brand.state,
        pincode: brand.pincode,
        status: brand.status,
        apiKeyPrefix: brand.apiKeyPrefix,
        hasApiKey: !!brand.apiKeyHash,
        hasWebhookSecret: !!brand.webhookSecret,
        webhookUrl: brand.webhookUrl,
        returnUrl: brand.returnUrl,
        codFee: brand.codFee,
        wallet: brand.wallets[0]
          ? { id: brand.wallets[0].id, balancePaise: brand.wallets[0].balancePaise }
          : null,
        orderCount: brand._count.orders,
        createdAt: brand.createdAt,
        updatedAt: brand.updatedAt,
      })),
      nextCursor: page.nextCursor,
    };
  }

  async listWallets(query: WalletListQueryDto) {
    const limit = query.limit ?? 25;
    const where: Record<string, unknown> = {};
    if (query.q) {
      where.brand = { name: { contains: query.q.trim(), mode: "insensitive" } };
    }
    if (query.lowBalanceOnly) {
      where.balancePaise = { lt: 50_000 };
    }

    const [rows, totals, lowCount] = await Promise.all([
      this.prisma.wallet.findMany({
        where: { AND: [where, cursorWhere(query.cursor)] },
        include: {
          brand: { select: { id: true, name: true, status: true } },
        },
        orderBy: CURSOR_ORDER,
        take: limit + 1,
      }),
      this.prisma.wallet.aggregate({ _sum: { balancePaise: true } }),
      this.prisma.wallet.count({ where: { balancePaise: { lt: 50_000 } } }),
    ]);

    const page = pageResult(rows, limit);
    return {
      data: page.data.map((wallet) => ({
        id: wallet.id,
        brandId: wallet.brandId,
        brandName: wallet.brand?.name ?? null,
        brandStatus: wallet.brand?.status ?? null,
        balancePaise: wallet.balancePaise,
        createdAt: wallet.createdAt,
        updatedAt: wallet.updatedAt,
      })),
      nextCursor: page.nextCursor,
      totalBalancePaise: totals._sum.balancePaise ?? 0,
      lowBalanceCount: lowCount,
    };
  }

  private async walletForBrand(brandId: string) {
    const brand = await this.prisma.brand.findUnique({
      where: { id: brandId },
      include: { wallets: true },
    });
    if (!brand) throw new NotFoundException("Brand not found");
    return { brand, wallet: brand.wallets[0] ?? null };
  }

  private ledgerWhere(brandId: string, walletId: string, query: LedgerQueryDto | LedgerExportQueryDto) {
    const where: Record<string, unknown> = { walletId };
    if (query.type) where.type = query.type;
    if (query.from || query.to) {
      where.createdAt = {
        ...(query.from ? { gte: dayStart(query.from) } : {}),
        ...(query.to ? { lte: dayEnd(query.to) } : {}),
      };
    }
    return { brandId, walletId, where };
  }

  async listLedger(brandId: string, query: LedgerQueryDto) {
    const { wallet } = await this.walletForBrand(brandId);
    if (!wallet) {
      return { data: [], nextCursor: null, balancePaise: 0 };
    }

    const limit = query.limit ?? 25;
    const { where } = this.ledgerWhere(brandId, wallet.id, query);
    const rows = await this.prisma.ledgerEntry.findMany({
      where: { AND: [where, cursorWhere(query.cursor)] },
      include: { admin: { select: { email: true } } },
      orderBy: CURSOR_ORDER,
      take: limit + 1,
    });

    const page = pageResult(rows, limit);
    return {
      data: page.data.map((entry) => ({
        id: entry.id,
        type: entry.type,
        amountPaise: entry.amountPaise,
        reason: entry.reason,
        reference: entry.reference,
        adminId: entry.adminId,
        adminEmail: entry.admin?.email ?? null,
        idempotencyKey: entry.idempotencyKey,
        createdAt: entry.createdAt,
      })),
      nextCursor: page.nextCursor,
      balancePaise: wallet.balancePaise,
    };
  }

  async exportLedgerCsv(brandId: string, query: LedgerExportQueryDto) {
    const { brand, wallet } = await this.walletForBrand(brandId);
    if (!wallet) throw new NotFoundException("Brand wallet not found");

    const { where } = this.ledgerWhere(brandId, wallet.id, query);
    const rows = await this.prisma.ledgerEntry.findMany({
      where,
      include: { admin: { select: { email: true } } },
      orderBy: { createdAt: "asc" },
      take: 10_000,
    });

    const lines = [
      csvRow([
        "id",
        "createdAt",
        "type",
        "amountPaise",
        "direction",
        "reason",
        "reference",
        "adminEmail",
        "idempotencyKey",
      ]),
      ...rows.map((entry) =>
        csvRow([
          entry.id,
          entry.createdAt.toISOString(),
          entry.type,
          entry.amountPaise,
          ["credit", "refund", "adjustment_credit"].includes(entry.type) ? "credit" : "debit",
          entry.reason,
          entry.reference ?? "",
          entry.admin?.email ?? "",
          entry.idempotencyKey,
        ]),
      ),
    ];

    return {
      filename: `wallet-ledger-${brand.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-${brand.id}.csv`,
      csv: lines.join("\r\n"),
    };
  }

  buildOrderFilter(query: OrderExportQueryDto): {
    where: Prisma.OrderWhereInput;
    filters: Record<string, string>;
  } {
    const where: Prisma.OrderWhereInput = {};
    const filters: Record<string, string> = {};

    if (query.status) {
      where.status = query.status;
      filters.status = query.status;
    }
    if (query.brandId) {
      where.brandId = query.brandId;
      filters.brandId = query.brandId;
    }
    if (query.paymentMode) {
      where.paymentMode = query.paymentMode;
      filters.paymentMode = query.paymentMode;
    }
    if (query.source) {
      where.source = query.source;
      filters.source = query.source;
    }

    const effectiveSearch = (query.search ?? query.q)?.trim();
    if (effectiveSearch) {
      filters.search = effectiveSearch;
      where.OR = [
        { orderId: { contains: effectiveSearch, mode: "insensitive" } },
        { customerName: { contains: effectiveSearch, mode: "insensitive" } },
        { customerPhone: { contains: effectiveSearch } },
        { awb: { contains: effectiveSearch, mode: "insensitive" } },
      ];
    }

    const effectiveFrom = query.dateFrom ?? query.from;
    const effectiveTo = query.dateTo ?? query.to;
    if (effectiveFrom || effectiveTo) {
      const fromDate = effectiveFrom ? dayStart(effectiveFrom) : undefined;
      const toDate = effectiveTo ? dayEnd(effectiveTo) : undefined;
      if (
        (fromDate && Number.isNaN(fromDate.getTime())) ||
        (toDate && Number.isNaN(toDate.getTime()))
      ) {
        throw new BadRequestException("Invalid date range");
      }
      if (fromDate && toDate && fromDate.getTime() > toDate.getTime()) {
        throw new BadRequestException("dateFrom must be before or equal to dateTo");
      }
      where.createdAt = {
        ...(fromDate ? { gte: fromDate } : {}),
        ...(toDate ? { lte: toDate } : {}),
      };
      if (effectiveFrom) filters.dateFrom = effectiveFrom;
      if (effectiveTo) filters.dateTo = effectiveTo;
    }

    return { where, filters };
  }

  async listOrders(query: OrderListQueryDto) {
    const limit = query.limit ?? 25;
    const { where } = this.buildOrderFilter(query);

    const rows = await this.prisma.order.findMany({
      where: { AND: [where, cursorWhere(query.cursor) as Prisma.OrderWhereInput] },
      include: { brand: { select: { id: true, name: true } } },
      orderBy: CURSOR_ORDER,
      take: limit + 1,
    });

    const page = pageResult(rows, limit);
    return {
      data: page.data.map((order) => ({
        id: order.id,
        orderId: order.orderId,
        brandId: order.brandId,
        brandName: order.brand?.name ?? null,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        city: order.city,
        state: order.state,
        pincode: order.pincode,
        amountPaise: paiseFromRupees(order.amount),
        codAmountPaise:
          order.codAmount === null || order.codAmount === undefined
            ? null
            : paiseFromRupees(order.codAmount),
        paymentMode: order.paymentMode,
        status: order.status,
        courier: order.courier,
        awb: order.awb,
        pickupDate: order.pickupDate,
        expectedDelivery: order.expectedDelivery,
        ndrReason: order.ndrReason,
        ndrAttempts: order.ndrAttempts,
        isOnHold: order.isOnHold,
        incompleteAddress: order.incompleteAddress,
        source: order.source,
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
      })),
      nextCursor: page.nextCursor,
    };
  }

  async streamOrdersCsv(
    query: OrderExportQueryDto,
    writeChunk: (chunk: string) => Promise<void>,
    rowCap = ADMIN_ORDERS_EXPORT_ROW_CAP,
  ): Promise<{ rowCount: number; capped: boolean; filters: Record<string, string> }> {
    const { where, filters } = this.buildOrderFilter(query);

    await writeChunk(
      csvRow([
        "id",
        "orderId",
        "createdAt",
        "brandId",
        "brandName",
        "customerName",
        "customerPhone",
        "city",
        "state",
        "pincode",
        "paymentMode",
        "amountPaise",
        "codAmountPaise",
        "status",
        "courier",
        "awb",
        "source",
      ]) + "\r\n",
    );

    let cursor: string | undefined;
    let rowCount = 0;
    let capped = false;

    while (rowCount < rowCap) {
      const remaining = rowCap - rowCount;
      const take = Math.min(EXPORT_BATCH_SIZE, remaining) + 1;
      const rows = await this.prisma.order.findMany({
        where: { AND: [where, cursorWhere(cursor) as Prisma.OrderWhereInput] },
        include: { brand: { select: { name: true } } },
        orderBy: CURSOR_ORDER,
        take,
      });

      const hasMore = rows.length > Math.min(EXPORT_BATCH_SIZE, remaining);
      const batch = hasMore ? rows.slice(0, Math.min(EXPORT_BATCH_SIZE, remaining)) : rows;
      if (batch.length === 0) break;

      const chunk = batch
        .map((order) =>
          csvRow([
            order.id,
            order.orderId,
            order.createdAt.toISOString(),
            order.brandId ?? "",
            order.brand?.name ?? "",
            order.customerName,
            order.customerPhone,
            order.city,
            order.state,
            order.pincode,
            order.paymentMode,
            paiseFromRupees(order.amount),
            order.codAmount === null || order.codAmount === undefined
              ? ""
              : paiseFromRupees(order.codAmount),
            order.status,
            order.courier,
            order.awb ?? "",
            order.source,
          ]),
        )
        .join("\r\n");

      await writeChunk(chunk + "\r\n");
      rowCount += batch.length;

      if (!hasMore) break;
      if (rowCount >= rowCap) {
        capped = true;
        break;
      }
      cursor = encodeCursor(batch[batch.length - 1]);
    }

    return { rowCount, capped, filters };
  }

  private buildOrderTimeline(order: {
    status: string;
    createdAt: Date;
    updatedAt: Date;
    shippedAt: string | null;
    deliveredAt: string | null;
    shipment: {
      createdAt: Date;
      cancelledAt: Date | null;
      scans: unknown;
    } | null;
    ndrCase: { createdAt: Date; reason: string } | null;
    returnCase: { createdAt: Date } | null;
  }): OrderTimelineEntry[] {
    const entries: OrderTimelineEntry[] = [];
    const seen = new Set<string>();

    const pushEntry = (entry: OrderTimelineEntry) => {
      const key = `${entry.type}:${entry.status}:${entry.timestamp ?? ""}:${entry.location ?? ""}`;
      if (seen.has(key)) return;
      seen.add(key);
      entries.push(entry);
    };

    pushEntry({
      type: "status",
      status: "New",
      location: null,
      timestamp: order.createdAt.toISOString(),
      source: "order",
    });

    if (order.shipment) {
      pushEntry({
        type: "status",
        status: "Pickup Scheduled",
        location: null,
        timestamp: order.shipment.createdAt.toISOString(),
        source: "shipment",
      });

      const rawScans = Array.isArray(order.shipment.scans) ? order.shipment.scans : [];
      const textOrNull = (value: unknown): string | null =>
        typeof value === "string" ? value : typeof value === "number" ? String(value) : null;

      for (const scan of rawScans) {
        if (!scan || typeof scan !== "object") continue;
        const item = scan as Record<string, unknown>;
        const status = textOrNull(item.status) ?? "";
        if (!status) continue;
        pushEntry({
          type: "scan",
          status,
          location: textOrNull(item.location),
          timestamp: textOrNull(item.time) ?? textOrNull(item.timestamp),
          source: "courier",
        });
      }

      if (order.shipment.cancelledAt) {
        pushEntry({
          type: "status",
          status: "Cancelled",
          location: null,
          timestamp: order.shipment.cancelledAt.toISOString(),
          source: "shipment",
        });
      }
    }

    if (order.shippedAt) {
      pushEntry({
        type: "status",
        status: "In Transit",
        location: null,
        timestamp: order.shippedAt,
        source: "order",
      });
    }
    if (order.ndrCase) {
      pushEntry({
        type: "status",
        status: "NDR",
        location: order.ndrCase.reason || null,
        timestamp: order.ndrCase.createdAt.toISOString(),
        source: "ndr",
      });
    }
    if (order.returnCase) {
      pushEntry({
        type: "status",
        status: "RTO",
        location: null,
        timestamp: order.returnCase.createdAt.toISOString(),
        source: "return",
      });
    }
    if (order.deliveredAt) {
      pushEntry({
        type: "status",
        status: "Delivered",
        location: null,
        timestamp: order.deliveredAt,
        source: "order",
      });
    }

    if (!entries.some((entry) => entry.status === order.status)) {
      pushEntry({
        type: "status",
        status: order.status,
        location: null,
        timestamp: order.updatedAt.toISOString(),
        source: "order",
      });
    }

    return entries.sort((a, b) => {
      const ta = a.timestamp ? Date.parse(a.timestamp) : Number.NaN;
      const tb = b.timestamp ? Date.parse(b.timestamp) : Number.NaN;
      if (Number.isNaN(ta) && Number.isNaN(tb)) return 0;
      if (Number.isNaN(ta)) return 1;
      if (Number.isNaN(tb)) return -1;
      return ta - tb;
    });
  }

  async getOrder(orderId: string) {
    const order = await this.prisma.order.findFirst({
      where: { OR: [{ id: orderId }, { orderId }] },
      include: {
        brand: { select: { id: true, name: true, status: true } },
        shipment: true,
        ndrCase: true,
        returnCase: true,
      },
    });
    if (!order) throw new NotFoundException("Order not found");

    return {
      id: order.id,
      orderId: order.orderId,
      brand: order.brand,
      customer: {
        name: order.customerName,
        phone: order.customerPhone,
        email: order.customerEmail,
      },
      deliveryAddress: {
        house: order.addressHouse,
        landmark: order.addressLandmark,
        city: order.city,
        state: order.state,
        pincode: order.pincode,
        type: order.addressType,
      },
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      customerEmail: order.customerEmail,
      city: order.city,
      state: order.state,
      pincode: order.pincode,
      addressHouse: order.addressHouse,
      addressLandmark: order.addressLandmark,
      addressType: order.addressType,
      items: order.items,
      amountPaise: paiseFromRupees(order.amount),
      codAmountPaise:
        order.codAmount === null || order.codAmount === undefined
          ? null
          : paiseFromRupees(order.codAmount),
      paymentMode: order.paymentMode,
      status: order.status,
      courier: order.courier,
      awb: order.awb,
      pickupDate: order.pickupDate,
      expectedDelivery: order.expectedDelivery,
      shippedAt: order.shippedAt,
      deliveredAt: order.deliveredAt,
      ndrReason: order.ndrReason,
      ndrAttempts: order.ndrAttempts,
      isOnHold: order.isOnHold,
      incompleteAddress: order.incompleteAddress,
      source: order.source,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
      shipment: order.shipment
        ? {
            id: order.shipment.id,
            courier: order.shipment.courier,
            provider: order.shipment.provider,
            service: order.shipment.service,
            awb: order.shipment.awb,
            pickupDate: order.shipment.pickupDate,
            expectedDelivery: order.shipment.expectedDelivery,
            status: order.shipment.status,
            isDemo: order.shipment.isDemo,
            scans: order.shipment.scans,
            createdAt: order.shipment.createdAt,
            updatedAt: order.shipment.updatedAt,
          }
        : null,
      statusTimeline: this.buildOrderTimeline(order),
      ndrCase: order.ndrCase,
      returnCase: order.returnCase,
    };
  }

  async listShipments(query: ShipmentListQueryDto) {
    const limit = query.limit ?? 25;
    const where: Record<string, unknown> = {};
    if (query.status) where.status = query.status;
    if (query.provider) where.provider = query.provider;
    if (query.brandId) where.order = { brandId: query.brandId };
    if (query.q) {
      const q = query.q.trim();
      where.OR = [
        { awb: { contains: q, mode: "insensitive" } },
        { order: { orderId: { contains: q, mode: "insensitive" } } },
        { order: { customerPhone: { contains: q } } },
      ];
    }

    const rows = await this.prisma.shipment.findMany({
      where: { AND: [where, cursorWhere(query.cursor)] },
      include: {
        order: {
          select: {
            id: true,
            orderId: true,
            brandId: true,
            customerName: true,
            customerPhone: true,
            city: true,
            state: true,
            pincode: true,
            paymentMode: true,
            amount: true,
            brand: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: CURSOR_ORDER,
      take: limit + 1,
    });

    const page = pageResult(rows, limit);
    return {
      data: page.data.map((s) => ({
        id: s.id,
        awb: s.awb,
        orderDbId: s.order.id,
        orderId: s.order.orderId,
        brandId: s.order.brandId,
        brandName: s.order.brand?.name ?? null,
        customerName: s.order.customerName,
        customerPhone: s.order.customerPhone,
        destination: `${s.order.city}, ${s.order.state} ${s.order.pincode}`,
        courier: s.courier,
        provider: s.provider,
        service: s.service,
        status: s.status,
        pickupDate: s.pickupDate,
        expectedDelivery: s.expectedDelivery,
        quotedAmountPaise: s.quotedAmountPaise,
        rtoAmountPaise: s.rtoAmountPaise,
        isDemo: s.isDemo,
        scansCount: Array.isArray(s.scans) ? s.scans.length : 0,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      })),
      nextCursor: page.nextCursor,
    };
  }

  async listNdrCases(query: NdrListQueryDto) {
    const limit = query.limit ?? 25;
    const where: Record<string, unknown> = {};
    if (query.status) where.status = query.status;
    if (query.brandId) where.order = { brandId: query.brandId };
    if (query.q) {
      const q = query.q.trim();
      where.OR = [
        { awb: { contains: q, mode: "insensitive" } },
        { customerPhone: { contains: q } },
        { order: { orderId: { contains: q, mode: "insensitive" } } },
      ];
    }

    const rows = await this.prisma.nDRCase.findMany({
      where: { AND: [where, cursorWhere(query.cursor)] },
      include: {
        order: {
          select: {
            id: true,
            orderId: true,
            brandId: true,
            customerName: true,
            city: true,
            state: true,
            paymentMode: true,
            amount: true,
            brand: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: CURSOR_ORDER,
      take: limit + 1,
    });

    const page = pageResult(rows, limit);
    return {
      data: page.data.map((ndr) => ({
        id: ndr.id,
        orderDbId: ndr.order.id,
        orderId: ndr.order.orderId,
        brandId: ndr.order.brandId,
        brandName: ndr.order.brand?.name ?? null,
        customerName: ndr.order.customerName,
        customerPhone: ndr.customerPhone,
        destination: `${ndr.order.city}, ${ndr.order.state}`,
        awb: ndr.awb,
        reason: ndr.reason,
        attempts: ndr.attempts,
        status: ndr.status,
        paymentMode: ndr.order.paymentMode,
        amountPaise: Math.round(Number(ndr.order.amount) * 100),
        createdAt: ndr.createdAt,
        updatedAt: ndr.updatedAt,
      })),
      nextCursor: page.nextCursor,
    };
  }

  async listReturnCases(query: ReturnListQueryDto) {
    const limit = query.limit ?? 25;
    const where: Record<string, unknown> = {};
    if (query.status) where.status = query.status;
    if (query.brandId) where.order = { brandId: query.brandId };
    if (query.q) {
      const q = query.q.trim();
      where.OR = [
        { awb: { contains: q, mode: "insensitive" } },
        { order: { orderId: { contains: q, mode: "insensitive" } } },
      ];
    }

    const rows = await this.prisma.returnCase.findMany({
      where: { AND: [where, cursorWhere(query.cursor)] },
      include: {
        order: {
          select: {
            id: true,
            orderId: true,
            brandId: true,
            customerName: true,
            customerPhone: true,
            city: true,
            state: true,
            paymentMode: true,
            amount: true,
            brand: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: CURSOR_ORDER,
      take: limit + 1,
    });

    const page = pageResult(rows, limit);
    return {
      data: page.data.map((ret) => ({
        id: ret.id,
        orderDbId: ret.order.id,
        orderId: ret.order.orderId,
        brandId: ret.order.brandId,
        brandName: ret.order.brand?.name ?? null,
        customerName: ret.order.customerName,
        customerPhone: ret.order.customerPhone,
        destination: `${ret.order.city}, ${ret.order.state}`,
        awb: ret.awb,
        status: ret.status,
        expectedReturnDate: ret.expectedReturnDate,
        rtoChargePaise: Math.round(Number(ret.rtoCharge) * 100),
        paymentMode: ret.order.paymentMode,
        amountPaise: Math.round(Number(ret.order.amount) * 100),
        createdAt: ret.createdAt,
        updatedAt: ret.updatedAt,
      })),
      nextCursor: page.nextCursor,
    };
  }

  async listWebhookDeliveries(query: WebhookDeliveryQueryDto) {
    const limit = query.limit ?? 25;
    const where: Record<string, unknown> = {};
    if (query.brandId) where.tenantId = query.brandId;
    if (query.eventType) where.eventType = query.eventType;
    if (query.status === "delivered") where.deliveredAt = { not: null };
    if (query.status === "failed") where.errorMessage = { not: null };

    const rows = await this.prisma.webhookDelivery.findMany({
      where: { AND: [where, cursorWhere(query.cursor)] },
      orderBy: CURSOR_ORDER,
      take: limit + 1,
    });

    const page = pageResult(rows, limit);
    const brandIds = [...new Set(page.data.map((row) => row.tenantId))];
    const brands = brandIds.length
      ? await this.prisma.brand.findMany({
          where: { id: { in: brandIds } },
          select: { id: true, name: true },
        })
      : [];
    const brandNames = new Map(brands.map((brand) => [brand.id, brand.name]));

    return {
      data: page.data.map((row) => ({
        id: row.id,
        deliveryId: row.deliveryId,
        brandId: row.tenantId,
        brandName: brandNames.get(row.tenantId) ?? null,
        eventType: row.eventType,
        url: row.url,
        attemptNumber: row.attemptNumber,
        httpStatus: row.httpStatus,
        deliveredAt: row.deliveredAt,
        errorMessage: row.errorMessage,
        createdAt: row.createdAt,
      })),
      nextCursor: page.nextCursor,
    };
  }

  async listAuditLogs(query: AuditLogQueryDto) {
    const limit = query.limit ?? 25;
    const where: Record<string, unknown> = {};
    if (query.adminId) where.adminId = query.adminId;
    if (query.action) where.action = { contains: query.action.trim(), mode: "insensitive" };
    if (query.targetType) where.targetType = query.targetType;
    if (query.targetId) where.targetId = query.targetId;
    if (query.from || query.to) {
      where.createdAt = {
        ...(query.from ? { gte: dayStart(query.from) } : {}),
        ...(query.to ? { lte: dayEnd(query.to) } : {}),
      };
    }

    const rows = await this.prisma.auditLog.findMany({
      where: { AND: [where, cursorWhere(query.cursor)] },
      include: { admin: { select: { email: true } } },
      orderBy: CURSOR_ORDER,
      take: limit + 1,
    });

    const page = pageResult(rows, limit);
    return {
      data: page.data.map((row) => ({
        id: row.id,
        adminId: row.adminId,
        adminEmail: row.admin?.email ?? null,
        action: row.action,
        targetType: row.targetType,
        targetId: row.targetId,
        metadata: row.metadata,
        ip: row.ip,
        userAgent: row.userAgent,
        requestId: row.requestId,
        createdAt: row.createdAt,
      })),
      nextCursor: page.nextCursor,
    };
  }
}
