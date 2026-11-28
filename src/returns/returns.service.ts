import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";

function toFrontend(r: any) {
  return {
    id: r.id,
    orderId: r.order?.orderId || r.orderId,
    awb: r.awb,
    status: r.status,
    expectedReturnDate: r.expectedReturnDate,
    rtoCharge: r.rtoCharge,
  };
}

@Injectable()
export class ReturnsService {
  constructor(private prisma: PrismaService) {}

  async findAll(brandId: string) {
    const cases = await this.prisma.returnCase.findMany({
      where: { order: { brandId } },
      include: { order: true },
      orderBy: { createdAt: "desc" },
      take: 500,
    });
    return cases.map(toFrontend);
  }

  async update(brandId: string, id: string, data: any) {
    const existing = await this.prisma.returnCase.findFirst({
      where: { id, order: { brandId } },
    });
    if (!existing) throw new NotFoundException("Return case not found");

    const patch: Record<string, unknown> = {};
    if (data.status !== undefined) {
      if (!["pending", "in_transit", "returned"].includes(data.status)) {
        throw new BadRequestException("status must be pending, in_transit or returned");
      }
      patch.status = data.status;
    }
    if (data.expectedReturnDate !== undefined) {
      patch.expectedReturnDate = String(data.expectedReturnDate).slice(0, 40);
    }
    if (data.rtoCharge !== undefined) {
      const charge = Number(data.rtoCharge);
      if (!Number.isFinite(charge) || charge < 0) {
        throw new BadRequestException("rtoCharge must be zero or greater");
      }
      patch.rtoCharge = charge;
    }

    if (Object.keys(patch).length === 0) {
      throw new BadRequestException("No updatable fields supplied");
    }

    const r = await this.prisma.returnCase.update({
      where: { id: existing.id },
      data: patch,
      include: { order: true },
    });
    return toFrontend(r);
  }
}
