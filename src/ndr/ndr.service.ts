import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import type { UpdateNdrDto } from "./dto/update-ndr.dto";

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

  async update(brandId: string, id: string, data: UpdateNdrDto) {
    const ndr = await this.prisma.nDRCase.findFirst({
      where: { id, order: { brandId } },
      include: { order: { include: { shipment: true } } },
    });
    if (!ndr) throw new NotFoundException("NDR case not found");

    if (ndr.order && ["Delivered", "Cancelled", "RTO"].includes(ndr.order.status)) {
      throw new BadRequestException(`Cannot update NDR case for a ${ndr.order.status} order`);
    }
    if (ndr.status === "returned") {
      throw new BadRequestException("RTO has already been requested for this NDR case");
    }

    // Request Return to Origin without prematurely marking Shipment.status = "RTO";
    // courier tracking confirmation transitions Shipment/Order to "RTO" and bills RTO freight.
    if (data.status === "returned" || data.action === "rto") {
      const expectedDate = new Date();
      expectedDate.setDate(expectedDate.getDate() + 4);
      const expectedReturnDate = expectedDate.toLocaleDateString("en-IN", {
        day: "numeric",
        month: "short",
      });

      await this.prisma.$transaction(async (tx) => {
        await tx.nDRCase.update({ where: { id }, data: { status: "returned" } });

        if (ndr.order?.shipment) {
          const scans = Array.isArray(ndr.order.shipment.scans)
            ? [...(ndr.order.shipment.scans as any[])]
            : [];
          scans.push({
            status: "RTO Requested",
            location: "Rati Dashboard",
            time: new Date().toISOString(),
          });
          await tx.shipment.update({
            where: { id: ndr.order.shipment.id },
            data: { scans },
          });
        }

        await tx.returnCase.upsert({
          where: { orderId: ndr.orderId },
          create: {
            orderId: ndr.orderId,
            awb: ndr.awb,
            status: "pending",
            expectedReturnDate,
            rtoCharge: 0,
          },
          update: { expectedReturnDate },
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

    const addressPatch: Record<string, string> = {};
    if (data.address) {
      if (data.address.house !== undefined) {
        const house = data.address.house.trim();
        if (house.length < 3) throw new BadRequestException("address.house must be at least 3 characters");
        addressPatch.addressHouse = house;
      }
      if (data.address.city !== undefined) {
        const city = data.address.city.trim();
        if (city.length < 2) throw new BadRequestException("address.city must be at least 2 characters");
        addressPatch.city = city;
      }
      if (data.address.pincode !== undefined) {
        const pincode = data.address.pincode.trim();
        if (!/^\d{6}$/.test(pincode)) {
          throw new BadRequestException("address.pincode must be a 6-digit Indian pincode");
        }
        addressPatch.pincode = pincode;
      }
      if (Object.keys(addressPatch).length > 0) {
        updatePayload.status = "resolved";
      }
    }

    if (Object.keys(updatePayload).length === 0 && Object.keys(addressPatch).length === 0) {
      throw new BadRequestException("No updatable fields supplied");
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (ndr.orderId && Object.keys(addressPatch).length > 0) {
        await tx.order.update({
          where: { id: ndr.orderId },
          data: addressPatch,
        });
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
        await tx.shipment.update({
          where: { id: ndr.order.shipment.id },
          data: { scans },
        });
      }

      return tx.nDRCase.update({
        where: { id },
        data: updatePayload,
        include: { order: true },
      });
    });

    return toFrontend(updated);
  }
}
