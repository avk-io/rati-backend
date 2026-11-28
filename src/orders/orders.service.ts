import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Logger,
} from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { WebhooksService } from "../webhooks/webhooks.service";
import { ShippingService } from "../couriers/shipping.service";

const ORDER_STATUSES = [
  "New",
  "Ready to Ship",
  "Pickup Scheduled",
  "In Transit",
  "Out for Delivery",
  "Delivered",
  "NDR",
  "RTO",
  "Cancelled",
] as const;

function generateOrderId(): string {
  return `RATI-${Math.floor(100000 + Math.random() * 900000)}`;
}

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private prisma: PrismaService,
    private webhooksService: WebhooksService,
    private shipping: ShippingService,
  ) {}

  async findAll(brandId: string, status?: string, limit = 200, offset = 0) {
    const take = Math.min(Math.max(limit, 1), 500);
    const skip = Math.max(offset, 0);
    const where: any = { brandId };
    if (status && status !== "All") where.status = status;

    const orders = await this.prisma.order.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take,
      skip,
    });
    return orders.map(toFrontend);
  }

  async findOne(brandId: string, idOrOrderId: string) {
    const order = await this.prisma.order.findFirst({
      where: {
        brandId,
        OR: [{ orderId: idOrOrderId }, { id: idOrOrderId }],
      },
      include: { shipment: true, ndrCase: true, returnCase: true },
    });
    if (!order) throw new NotFoundException(`Order ${idOrOrderId} not found`);
    return toFrontend(order);
  }

  async findByOrderId(orderId: string, brandId: string) {
    const order = await this.prisma.order.findFirst({ where: { orderId, brandId } });
    return order ? toFrontend(order) : null;
  }

  async create(dto: any, brandId: string) {
    const paymentMode = (dto.paymentMode || "prepaid").toLowerCase();
    const amount = Number(dto.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException("amount must be greater than zero");
    }

    const phone = String(dto.customer?.phone || "").replace(/\D/g, "").slice(-10);
    if (!/^[6-9]\d{9}$/.test(phone)) {
      throw new BadRequestException("A valid 10-digit customer phone is required");
    }

    const items = Array.isArray(dto.items) ? dto.items : [];
    if (items.length === 0) throw new BadRequestException("At least one item is required");

    const codAmount = paymentMode === "cod" ? Number(dto.codAmount ?? amount) : null;

    for (let attempt = 1; attempt <= 5; attempt++) {
      try {
        const order = await this.prisma.order.create({
          data: {
            orderId: generateOrderId(),
            brandId,
            customerName: dto.customer?.name || "Customer",
            customerPhone: phone,
            customerEmail: dto.customer?.email || null,
            city: dto.city,
            state: dto.state,
            pincode: dto.pincode,
            addressHouse: dto.address?.house || "",
            addressLandmark: dto.address?.landmark || null,
            addressType: dto.address?.type === "commercial" ? "commercial" : "residential",
            items,
            amount,
            paymentMode,
            codAmount,
            status: "New",
            courier: dto.courier || "Blue Dart",
            weight: Number(dto.weight || 0.5),
            length: Number(dto.dimensions?.length || 10),
            breadth: Number(dto.dimensions?.breadth || 10),
            height: Number(dto.dimensions?.height || 10),
            // Never let a caller label an order as coming from a channel that
            // did not actually create it.
            source: "Manual",
          },
        });

        await this.upsertCustomer(brandId, order);
        await this.notifyBrand(brandId, "order.created", toFrontend(order));
        return toFrontend(order);
      } catch (err: any) {
        if (err?.code === "P2002" && String(err?.meta?.target || "").includes("orderId")) continue;
        throw err;
      }
    }

    throw new ConflictException("Could not allocate an order id. Please retry.");
  }

  private async upsertCustomer(brandId: string, order: any) {
    const existing = await this.prisma.customer.findUnique({
      where: { brandId_phone: { brandId, phone: order.customerPhone } },
    });

    if (existing) {
      await this.prisma.customer.update({
        where: { id: existing.id },
        data: {
          totalOrders: existing.totalOrders + 1,
          totalSpent: existing.totalSpent + order.amount,
          lastOrderDate: new Date().toISOString().split("T")[0],
          tag: existing.totalOrders + 1 >= 2 ? "Repeat" : "New",
          orderIds: [...new Set([...existing.orderIds, order.orderId])],
        },
      });
      return;
    }

    await this.prisma.customer.create({
      data: {
        brandId,
        name: order.customerName,
        phone: order.customerPhone,
        email: order.customerEmail,
        city: order.city,
        state: order.state,
        orderIds: [order.orderId],
        totalOrders: 1,
        totalSpent: order.amount,
        lastOrderDate: new Date().toISOString().split("T")[0],
        tag: "New",
      },
    });
  }

  /**
   * Patch only operational fields. Amounts, line items, customer identity and
   * tenant ownership are immutable through this endpoint.
   */
  async update(brandId: string, orderId: string, data: any) {
    const order = await this.prisma.order.findFirst({ where: { orderId, brandId } });
    if (!order) throw new NotFoundException(`Order ${orderId} not found`);

    const patch: Record<string, unknown> = {};
    if (data.status !== undefined) {
      if (!ORDER_STATUSES.includes(data.status)) {
        throw new BadRequestException(`Invalid status. Allowed: ${ORDER_STATUSES.join(", ")}`);
      }
      patch.status = data.status;
    }
    if (data.isOnHold !== undefined) patch.isOnHold = Boolean(data.isOnHold);
    if (data.incompleteAddress !== undefined) {
      patch.incompleteAddress = Boolean(data.incompleteAddress);
    }
    if (data.ndrReason !== undefined) patch.ndrReason = String(data.ndrReason).slice(0, 500);

    if (Object.keys(patch).length === 0) {
      throw new BadRequestException("No updatable fields supplied");
    }

    const updated = await this.prisma.order.update({ where: { id: order.id }, data: patch });
    return toFrontend(updated);
  }

  async cancel(brandId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({
      where: { orderId, brandId },
      include: { shipment: true },
    });
    if (!order) throw new NotFoundException("Order not found");

    if (order.status === "Cancelled") return toFrontend(order);
    if (["Delivered", "RTO"].includes(order.status)) {
      throw new BadRequestException(`A ${order.status} order cannot be cancelled`);
    }

    // Cancellation is only possible before pickup. Once the parcel is moving,
    // the courier owns it and the answer is an RTO, not a cancel.
    if (
      order.shipment &&
      ["In Transit", "Out for Delivery", "NDR", "Delivered", "RTO"].includes(order.shipment.status)
    ) {
      throw new BadRequestException(
        `Cannot cancel after pickup. This shipment is ${order.shipment.status}.`,
      );
    }

    // Ask the courier first; if it refuses, nothing local changes.
    await this.shipping.cancelBooking(order);

    await this.prisma.$transaction(async (tx) => {
      if (order.shipment) {
        await tx.shipment.update({
          where: { id: order.shipment.id },
          data: {
            status: "Cancelled",
            cancelledAt: new Date(),
            cancelReason: "Cancelled from the Rati dashboard",
          },
        });
      }

      await tx.order.update({ where: { id: order.id }, data: { status: "Cancelled" } });
    });

    const updated = await this.prisma.order.findUnique({ where: { id: order.id } });
    await this.notifyBrand(brandId, "order.cancelled", toFrontend(updated));
    return toFrontend(updated);
  }

  private async notifyBrand(brandId: string | null | undefined, event: string, payload: any) {
    if (!brandId) return;
    try {
      const brand = await this.prisma.brand.findUnique({ where: { id: brandId } });
      if (brand?.webhookUrl) {
        this.webhooksService.deliverAsync(
          { brandId: brand.id, url: brand.webhookUrl, secret: brand.webhookSecret },
          event,
          payload,
        );
      }
    } catch (e) {
      this.logger.error(`Could not queue webhook ${event} for brand ${brandId}: ${e}`);
    }
  }
}

// Helper to transform DB order to frontend shape
function toFrontend(order: any) {
  return {
    id: order.orderId,
    createdAt: order.createdAt?.toISOString?.()?.split("T")[0] || order.createdAt,
    customer: { name: order.customerName, phone: order.customerPhone, email: order.customerEmail },
    city: order.city,
    state: order.state,
    pincode: order.pincode,
    address: { house: order.addressHouse, landmark: order.addressLandmark, type: order.addressType },
    items: order.items,
    amount: order.amount,
    paymentMode: order.paymentMode,
    codAmount: order.codAmount,
    status: order.status,
    courier: order.courier,
    awb: order.awb ?? undefined,
    pickupDate: order.pickupDate,
    expectedDelivery: order.expectedDelivery,
    weight: order.weight,
    dimensions: { length: order.length, breadth: order.breadth, height: order.height },
    shippedAt: order.shippedAt,
    deliveredAt: order.deliveredAt,
    ndrReason: order.ndrReason,
    ndrAttempts: order.ndrAttempts,
    isDuplicate: order.isDuplicate,
    isOnHold: order.isOnHold,
    incompleteAddress: order.incompleteAddress,
    source: order.source,
  };
}
