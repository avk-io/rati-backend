import { Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";

@Injectable()
export class CustomersService {
  constructor(private prisma: PrismaService) {}

  findAll(brandId: string) {
    return this.prisma.customer.findMany({
      where: { brandId },
      orderBy: { lastOrderDate: "desc" },
      take: 500,
      include: { addresses: true },
    });
  }

  async findOne(brandId: string, id: string) {
    const customer = await this.prisma.customer.findFirst({
      where: { id, brandId },
      include: { addresses: true },
    });
    if (!customer) throw new NotFoundException("Customer not found");
    return customer;
  }
}
