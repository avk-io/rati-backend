import { Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";

@Injectable()
export class TrackingService {
  constructor(private prisma: PrismaService) {}

  /**
   * Reads tracking from our own shipment record. Courier scans arrive through
   * /webhooks/tracking; nothing is simulated.
   */
  async getStatus(brandId: string, awb: string) {
    const shipment = await this.prisma.shipment.findFirst({
      where: { awb, order: { brandId } },
      include: { order: true },
    });
    if (!shipment) throw new NotFoundException(`No shipment found for AWB ${awb}`);

    return {
      awb: shipment.awb,
      orderId: shipment.order?.orderId,
      courier: shipment.courier,
      service: shipment.service,
      status: shipment.status,
      scans: shipment.scans,
      pickupDate: shipment.pickupDate,
      expectedDelivery: shipment.expectedDelivery,
      provider: shipment.provider,
    };
  }
}
