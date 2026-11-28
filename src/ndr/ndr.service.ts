import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";

function toFrontend(n: any) {
  return {
    id: n.id,
    orderId: n.order?.orderId || n.orderId,
    awb: n.awb,
    reason: n.reason,
    attempts: n.attempts,
    customerPhone: n.customerPhone,
    status: n.status,
    createdAt: n.createdAt?.toISOString?.()?.split("T")[0] || n.createdAt,
  };
}

@Injectable()
export class NdrService {
  constructor(private prisma: PrismaService) {}

  async findAll(brandId: string) {
    const cases = await this.prisma.nDRCase.findMany({
      where: { order: { brandId } },
      include: { order: true },
      orderBy: { createdAt: "desc" },
      take: 500,
    });
    return cases.map(toFrontend);
  }

  async update(brandId: string, id: string, data: any) {
    const ndr = await this.prisma.nDRCase.findFirst({
      where: { id, order: { brandId } },
      include: { order: { include: { shipment: true } } },
    });
    if (!ndr) throw new NotFoundException("NDR case not found");

    // Return to origin
    if (data.status === "returned" || data.action === "rto") {
      const expectedDate = new Date();
      expectedDate.setDate(expectedDate.getDate() + 4);
      const expectedReturnDate = expectedDate.toLocaleDateString("en-IN", {
        day: "numeric",
        month: "short",
      });

      await this.prisma.$transaction(async (tx) => {
        await tx.nDRCase.update({ where: { id }, data: { status: "returned" } });
        await tx.order.update({ where: { id: ndr.orderId }, data: { status: "RTO" } });

        if (ndr.order?.shipment) {
          const scans = Array.isArray(ndr.order.shipment.scans)
            ? [...(ndr.order.shipment.scans as any[])]
            : [];
          scans.push({
            status: "RTO Initiated",
            location: "Destination Delivery Hub",
            time: new Date().toISOString(),
          });
          await tx.shipment.update({
            where: { id: ndr.order.shipment.id },
            data: { status: "RTO", scans },
          });
        }

        // No wallet debit here: there is no courier invoice to reconcile yet.
        // RTO freight is recorded once the courier bills it.
        await tx.returnCase.upsert({
          where: { orderId: ndr.orderId },
          create: {
            orderId: ndr.orderId,
            awb: ndr.awb,
            status: "in_transit",
            expectedReturnDate,
            rtoCharge: 0,
          },
          update: { status: "in_transit", expectedReturnDate },
        });
      });

      const updated = await this.prisma.nDRCase.findFirst({
        where: { id, order: { brandId } },
        include: { order: true },
      });
      return toFrontend(updated);
    }

    // Re-attempt / address correction
    const updatePayload: any = {};
    if (data.status !== undefined) {
      if (!["pending", "resolved"].includes(data.status)) {
        throw new BadRequestException("status must be pending or resolved");
      }
      updatePayload.status = data.status;
    }
    if (data.attempts !== undefined) {
      const attempts = Number(data.attempts);
      if (!Number.isInteger(attempts) || attempts < 0 || attempts > 10) {
        throw new BadRequestException("attempts must be an integer between 0 and 10");
      }
      updatePayload.attempts = attempts;
    } else if (data.action === "reattempt") {
      updatePayload.attempts = ndr.attempts + 1;
    }

    if (data.address) {
      if (ndr.orderId) {
        await this.prisma.order.update({
          where: { id: ndr.orderId },
          data: {
            addressHouse: String(data.address.house || ndr.order?.addressHouse || ""),
            city: String(data.address.city || ndr.order?.city || ""),
            pincode: String(data.address.pincode || ndr.order?.pincode || ""),
          },
        });
      }
      updatePayload.status = "resolved";
    }

    if (Object.keys(updatePayload).length === 0) {
      throw new BadRequestException("No updatable fields supplied");
    }

    if (ndr.order?.shipment) {
      const scans = Array.isArray(ndr.order.shipment.scans)
        ? [...(ndr.order.shipment.scans as any[])]
        : [];
      scans.push({
        status: data.action === "reattempt" ? "Re-attempt Scheduled" : "Delivery Updated",
        location: "Destination Delivery Hub",
        time: new Date().toISOString(),
      });
      await this.prisma.shipment.update({
        where: { id: ndr.order.shipment.id },
        data: { scans },
      });
    }

    const n = await this.prisma.nDRCase.update({
      where: { id },
      data: updatePayload,
      include: { order: true },
    });
    return toFrontend(n);
  }
}
