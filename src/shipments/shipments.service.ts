import { Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";

function toFrontend(s: any) {
  return {
    id: s.id,
    awb: s.awb,
    orderId: s.order?.orderId || s.orderId,
    courier: s.courier,
    provider: s.provider,
    service: s.service,
    serviceCode: s.serviceCode,
    pickupDate: s.pickupDate,
    expectedDelivery: s.expectedDelivery,
    status: s.status,
    scans: s.scans || [],
    quotedAmountPaise: s.quotedAmountPaise,
    rtoAmountPaise: s.rtoAmountPaise,
    chargeableWeightGrams: s.chargeableWeightGrams,
    isDemo: s.isDemo,
    cancelledAt: s.cancelledAt,
    cancelReason: s.cancelReason,
  };
}

@Injectable()
export class ShipmentsService {
  constructor(private prisma: PrismaService) {}

  async findAll(brandId: string) {
    const shipments = await this.prisma.shipment.findMany({
      where: { order: { brandId } },
      include: { order: true },
      orderBy: { createdAt: "desc" },
      take: 500,
    });
    return shipments.map(toFrontend);
  }

  async findOne(brandId: string, id: string) {
    const s = await this.prisma.shipment.findFirst({
      where: { id, order: { brandId } },
      include: { order: true },
    });
    return s ? toFrontend(s) : null;
  }

  async findByOrderId(brandId: string, orderDisplayId: string) {
    const s = await this.prisma.shipment.findFirst({
      where: { order: { orderId: orderDisplayId, brandId } },
      include: { order: true },
    });
    return s ? toFrontend(s) : null;
  }
}
