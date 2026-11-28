import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import type {
  AuditLogQueryDto,
  BrandListQueryDto,
  LedgerExportQueryDto,
  LedgerQueryDto,
  NdrListQueryDto,
  OrderListQueryDto,
  ReturnListQueryDto,
  ShipmentListQueryDto,
  WalletListQueryDto,
  WebhookDeliveryQueryDto,
} from "./admin.dto";
import { CURSOR_ORDER, cursorWhere, pageResult } from "./pagination";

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

  async overview() {
    const now = new Date();
    const today = new Date(now);
    today.setUTCHours(0, 0, 0, 0);
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    const [
      brandStatus,
      brandTotal,
      orderTotal,
      orderToday,
      orderWeek,
      orderStatus,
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

  async listOrders(query: OrderListQueryDto) {
    const limit = query.limit ?? 25;
    const where: Record<string, unknown> = {};
    if (query.status) where.status = query.status;
    if (query.brandId) where.brandId = query.brandId;
    if (query.paymentMode) where.paymentMode = query.paymentMode;
    if (query.source) where.source = query.source;
    if (query.q) {
      const q = query.q.trim();
      where.OR = [
        { orderId: { contains: q, mode: "insensitive" } },
        { customerName: { contains: q, mode: "insensitive" } },
        { customerPhone: { contains: q } },
        { awb: { contains: q, mode: "insensitive" } },
      ];
    }
    if (query.from || query.to) {
      where.createdAt = {
        ...(query.from ? { gte: dayStart(query.from) } : {}),
        ...(query.to ? { lte: dayEnd(query.to) } : {}),
      };
    }

    const rows = await this.prisma.order.findMany({
      where: { AND: [where, cursorWhere(query.cursor)] },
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
        amountPaise: Math.round(Number(order.amount) * 100),
        codAmountPaise:
          order.codAmount === null || order.codAmount === undefined
            ? null
            : Math.round(Number(order.codAmount) * 100),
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

  async getOrder(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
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
      amountPaise: Math.round(Number(order.amount) * 100),
      codAmountPaise:
        order.codAmount === null || order.codAmount === undefined
          ? null
          : Math.round(Number(order.codAmount) * 100),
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
      shipment: order.shipment,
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
