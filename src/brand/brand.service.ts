import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { assertHttpsUrl } from "../common/url-safety";
import * as crypto from "crypto";

function hashApiKey(key: string) {
  return crypto.createHash("sha256").update(key.trim()).digest("hex");
}

function newApiKey() {
  return `rati_live_${crypto.randomBytes(32).toString("base64url")}`;
}

export interface CreateBrandInput {
  name: string;
  city: string;
  state: string;
  pincode: string;
  tagline?: string | null;
  returnUrl?: string | null;
  webhookUrl?: string | null;
  codFee?: number;
  initialBalanceRupees?: number;
  pickup?: {
    label?: string;
    house?: string;
    landmark?: string | null;
    city?: string;
    state?: string;
    pincode?: string;
  };
}

function assertHttpUrl(value: string, field: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BadRequestException(`${field} must be an absolute http(s) URL`);
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new BadRequestException(`${field} must use http or https`);
  }
}

@Injectable()
export class BrandService {
  constructor(private prisma: PrismaService) {}

  /**
   * Creates a brand, wallet, default pickup address, API key and webhook secret
   * in one transaction. The raw secrets are returned exactly once.
   */
  async create(input: CreateBrandInput) {
    const name = String(input.name || "").trim();
    const city = String(input.city || "").trim();
    const state = String(input.state || "").trim();
    const pincode = String(input.pincode || "").trim();

    if (name.length < 1 || name.length > 100) {
      throw new BadRequestException("name must be 1-100 characters");
    }
    if (!city || !state) {
      throw new BadRequestException("city and state are required");
    }
    if (!/^\d{6}$/.test(pincode)) {
      throw new BadRequestException("pincode must be 6 digits");
    }

    const codFee = Number(input.codFee ?? 0);
    if (!Number.isFinite(codFee) || codFee < 0 || codFee > 10_000) {
      throw new BadRequestException("codFee must be between 0 and 10000 rupees");
    }

    const initialBalanceRupees = Number(input.initialBalanceRupees ?? 0);
    if (!Number.isFinite(initialBalanceRupees) || initialBalanceRupees < 0) {
      throw new BadRequestException("initial balance must be zero or greater");
    }
    const initialBalancePaise = Math.round(initialBalanceRupees * 100);

    const returnUrl = input.returnUrl ? String(input.returnUrl).trim() : null;
    const webhookUrl = input.webhookUrl ? String(input.webhookUrl).trim() : null;
    if (returnUrl) assertHttpUrl(returnUrl, "returnUrl");
    if (webhookUrl) assertHttpUrl(webhookUrl, "webhookUrl");

    const apiKey = newApiKey();
    const webhookSecret = crypto.randomBytes(32).toString("hex");
    const pickup = input.pickup || {};

    const result = await this.prisma.$transaction(async (tx) => {
      const brand = await tx.brand.create({
        data: {
          name,
          tagline: input.tagline ? String(input.tagline).trim().slice(0, 200) : null,
          city,
          state,
          pincode,
          returnUrl: returnUrl ? returnUrl.slice(0, 2048) : null,
          webhookUrl: webhookUrl ? webhookUrl.slice(0, 2048) : null,
          webhookSecret,
          codFee: Math.round(codFee * 100) / 100,
          status: "active",
          apiKeyHash: hashApiKey(apiKey),
          apiKeyPrefix: apiKey.slice(0, 20),
        },
      });

      const wallet = await tx.wallet.create({
        data: { brandId: brand.id, balancePaise: initialBalancePaise },
      });

      if (initialBalancePaise > 0) {
        await tx.ledgerEntry.create({
          data: {
            walletId: wallet.id,
            type: "credit",
            amountPaise: initialBalancePaise,
            reason: "Opening wallet balance",
            idempotencyKey: `opening:${brand.id}`,
          },
        });
      }

      await tx.pickupAddress.create({
        data: {
          brandId: brand.id,
          label: String(pickup.label || "Main Warehouse").slice(0, 100),
          house: String(pickup.house || `${city} warehouse`).slice(0, 200),
          landmark: pickup.landmark ? String(pickup.landmark).slice(0, 200) : null,
          city: String(pickup.city || city).slice(0, 80),
          state: String(pickup.state || state).slice(0, 80),
          pincode: String(pickup.pincode || pincode),
          isDefault: true,
        },
      });

      return { brand, wallet };
    });

    return {
      brand: result.brand,
      wallet: result.wallet,
      apiKey,
      webhookSecret,
    };
  }

  async rotateApiKey(brandId: string) {
    const brand = await this.prisma.brand.findUnique({ where: { id: brandId } });
    if (!brand) throw new NotFoundException("Brand not found");

    const apiKey = newApiKey();
    const apiKeyPrefix = apiKey.slice(0, 20);
    await this.prisma.brand.update({
      where: { id: brandId },
      data: { apiKeyHash: hashApiKey(apiKey), apiKeyPrefix },
    });

    return {
      apiKey,
      apiKeyPrefix,
      message: "API key rotated. The previous key is invalid immediately; copy this one now.",
    };
  }

  async revokeApiKey(brandId: string) {
    const brand = await this.prisma.brand.findUnique({ where: { id: brandId } });
    if (!brand) throw new NotFoundException("Brand not found");

    await this.prisma.brand.update({
      where: { id: brandId },
      data: { apiKeyHash: null, apiKeyPrefix: null },
    });
    return { revoked: true };
  }

  async rotateWebhookSecret(brandId: string) {
    const brand = await this.prisma.brand.findUnique({ where: { id: brandId } });
    if (!brand) throw new NotFoundException("Brand not found");

    const webhookSecret = crypto.randomBytes(32).toString("hex");
    await this.prisma.brand.update({ where: { id: brandId }, data: { webhookSecret } });
    return {
      webhookSecret,
      message: "Webhook secret rotated. Copy it now; Rati cannot show it again.",
    };
  }

  async updateAdminSettings(
    brandId: string,
    data: {
      returnUrl?: string | null;
      webhookUrl?: string | null;
      codFee?: number;
      status?: string;
      name?: string;
      tagline?: string | null;
    },
  ) {
    const brand = await this.prisma.brand.findUnique({ where: { id: brandId } });
    if (!brand) throw new NotFoundException("Brand not found");

    const patch: Record<string, unknown> = {};

    if (data.returnUrl !== undefined) {
      const value = String(data.returnUrl || "").trim();
      if (value) {
        assertHttpsUrl(value, "returnUrl");
        patch.returnUrl = value.slice(0, 2048);
      } else {
        patch.returnUrl = null;
      }
    }

    if (data.webhookUrl !== undefined) {
      const value = String(data.webhookUrl || "").trim();
      if (value) {
        // The controller has already resolved and rejected private hosts.
        assertHttpsUrl(value, "webhookUrl");
        patch.webhookUrl = value.slice(0, 2048);
      } else {
        patch.webhookUrl = null;
      }
    }

    if (data.codFee !== undefined) {
      const fee = Number(data.codFee);
      if (!Number.isFinite(fee) || fee < 0 || fee > 10_000) {
        throw new BadRequestException("codFee must be between 0 and 10000 rupees");
      }
      patch.codFee = Math.round(fee * 100) / 100;
    }

    if (data.status !== undefined) {
      const status = String(data.status);
      if (!["active", "suspended"].includes(status)) {
        throw new BadRequestException("status must be active or suspended");
      }
      patch.status = status;
    }

    if (data.name !== undefined) {
      const name = String(data.name).trim();
      if (name.length < 1 || name.length > 100) {
        throw new BadRequestException("name must be 1-100 characters");
      }
      patch.name = name;
    }

    if (data.tagline !== undefined) {
      const tagline = data.tagline === null ? null : String(data.tagline).trim();
      if (tagline && tagline.length > 200) {
        throw new BadRequestException("tagline must be at most 200 characters");
      }
      patch.tagline = tagline;
    }

    if (Object.keys(patch).length === 0) {
      throw new BadRequestException("No updatable fields supplied");
    }

    await this.prisma.brand.update({ where: { id: brandId }, data: patch });
    return this.getAdminBrand(brandId);
  }

  async getAdminBrand(brandId: string) {
    const brand = await this.prisma.brand.findUnique({
      where: { id: brandId },
      include: {
        wallets: true,
        pickupAddresses: true,
        _count: { select: { orders: true } },
      },
    });
    if (!brand) throw new NotFoundException("Brand not found");

    const wallet = brand.wallets[0] || null;

    return {
      id: brand.id,
      name: brand.name,
      tagline: brand.tagline,
      city: brand.city,
      state: brand.state,
      pincode: brand.pincode,
      status: brand.status,
      apiKeyPrefix: brand.apiKeyPrefix,
      hasApiKey: !!brand.apiKeyHash,
      returnUrl: brand.returnUrl,
      webhookUrl: brand.webhookUrl,
      hasWebhookSecret: !!brand.webhookSecret,
      codFee: brand.codFee,
      wallet: wallet ? { id: wallet.id, balancePaise: wallet.balancePaise } : null,
      orderCount: brand._count.orders,
      pickupAddresses: brand.pickupAddresses,
      createdAt: brand.createdAt,
      updatedAt: brand.updatedAt,
    };
  }

  async getBrand(brandId: string) {
    const brand = await this.prisma.brand.findUnique({
      where: { id: brandId },
      include: { pickupAddresses: true },
    });
    if (!brand) throw new NotFoundException("Brand not found");

    return {
      id: brand.id,
      name: brand.name,
      tagline: brand.tagline,
      city: brand.city,
      state: brand.state,
      pincode: brand.pincode,
      apiKeyPrefix: brand.apiKeyPrefix,
      hasApiKey: !!brand.apiKeyHash,
      returnUrl: brand.returnUrl,
      webhookUrl: brand.webhookUrl,
      webhookSecret: brand.webhookSecret,
      codFee: brand.codFee,
      apiPublicUrl: process.env.API_PUBLIC_URL,
      checkoutBaseUrl: process.env.CHECKOUT_BASE_URL,
      pickupAddresses: brand.pickupAddresses.map((p) => ({
        id: p.id,
        label: p.label,
        house: p.house,
        landmark: p.landmark,
        city: p.city,
        state: p.state,
        pincode: p.pincode,
        isDefault: p.isDefault,
      })),
    };
  }

  async updateSettings(
    brandId: string,
    data: {
      returnUrl?: string | null;
      webhookUrl?: string | null;
      codFee?: number;
      name?: string;
      tagline?: string | null;
    },
  ) {
    const brand = await this.prisma.brand.findUnique({ where: { id: brandId } });
    if (!brand) throw new NotFoundException("Brand not found");

    const patch: Record<string, unknown> = {};

    if (data.returnUrl !== undefined) {
      const value = String(data.returnUrl || "").trim();
      if (value) {
        assertHttpUrl(value, "returnUrl");
        patch.returnUrl = value.slice(0, 2048);
      } else {
        patch.returnUrl = null;
      }
    }

    if (data.webhookUrl !== undefined) {
      const value = String(data.webhookUrl || "").trim();
      if (value) {
        assertHttpUrl(value, "webhookUrl");
        patch.webhookUrl = value.slice(0, 2048);
        // A webhook URL is only useful if we can sign what we send to it.
        if (!brand.webhookSecret) {
          patch.webhookSecret = crypto.randomBytes(32).toString("hex");
        }
      } else {
        patch.webhookUrl = null;
      }
    }

    if (data.codFee !== undefined) {
      const fee = Number(data.codFee);
      if (!Number.isFinite(fee) || fee < 0 || fee > 10_000) {
        throw new BadRequestException("codFee must be between 0 and 10000 rupees");
      }
      patch.codFee = Math.round(fee * 100) / 100;
    }

    if (data.name !== undefined) {
      const name = String(data.name).trim();
      if (name.length < 1 || name.length > 100) {
        throw new BadRequestException("name must be 1-100 characters");
      }
      patch.name = name;
    }

    if (data.tagline !== undefined) {
      const tagline = data.tagline === null ? null : String(data.tagline).trim();
      if (tagline && tagline.length > 200) {
        throw new BadRequestException("tagline must be at most 200 characters");
      }
      patch.tagline = tagline;
    }

    if (Object.keys(patch).length === 0) {
      throw new BadRequestException("No updatable fields supplied");
    }

    await this.prisma.brand.update({ where: { id: brandId }, data: patch });
    return this.getBrand(brandId);
  }

  async generateApiKey(brandId: string) {
    return this.rotateApiKey(brandId);
  }

  getPickupAddresses(brandId: string) {
    return this.prisma.pickupAddress.findMany({ where: { brandId } });
  }
}
