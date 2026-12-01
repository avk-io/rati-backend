import {
  Injectable,
  BadRequestException,
  NotFoundException,
  GoneException,
  ConflictException,
  BadGatewayException,
  ForbiddenException,
  ServiceUnavailableException,
  Optional,
  Logger,
} from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { Msg91Service } from "../msg91/msg91.service";
import { BlueDartService } from "../blue-dart/blue-dart.service";
import { CourierRegistry } from "../couriers/registry";
import { WebhooksService } from "../webhooks/webhooks.service";
import { envInt, isProduction } from "../config/env";
import * as crypto from "crypto";

export interface CartItemInput {
  name: string;
  qty?: number;
  quantity?: number;
  unitPrice?: number; // in paise
  unit_price?: number; // in paise
  price?: number; // in paise
  sku?: string;
  image?: string;
  weight?: number;
}

export function toFrontendOrder(order: any) {
  return {
    id: order.orderId,
    createdAt: order.createdAt?.toISOString?.()?.split("T")[0] || order.createdAt,
    customer: {
      name: order.customerName,
      phone: order.customerPhone,
      email: order.customerEmail,
    },
    city: order.city,
    state: order.state,
    pincode: order.pincode,
    address: {
      house: order.addressHouse,
      landmark: order.addressLandmark,
      type: order.addressType,
    },
    items: order.items,
    amount: order.amount,
    paymentMode: order.paymentMode,
    codAmount: order.codAmount,
    status: order.status,
    courier: order.courier,
    awb: order.awb,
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
    brandId: order.brandId,
    sessionId: order.sessionId,
  };
}

function normalizePhone(raw: unknown): string {
  return String(raw || "").replace(/\D/g, "").slice(-10);
}

function hashOtp(otp: string): string {
  return crypto.createHash("sha256").update(otp).digest("hex");
}

function buildReturnUrl(returnUrl: string | null | undefined, orderId: string): string | null {
  if (!returnUrl) return null;
  try {
    const url = new URL(returnUrl);
    url.searchParams.set("order", orderId);
    return url.toString();
  } catch {
    return null;
  }
}

@Injectable()
export class CheckoutService {
  private readonly logger = new Logger(CheckoutService.name);

  constructor(
    private prisma: PrismaService,
    private msg91: Msg91Service,
    private blueDartService: BlueDartService,
    private webhooksService: WebhooksService,
    @Optional() private courierRegistry?: CourierRegistry,
  ) {}

  private get sessionTtlMinutes() {
    return envInt("CHECKOUT_SESSION_TTL_MINUTES", 30);
  }

  private get otpTtlMinutes() {
    return envInt("OTP_TTL_MINUTES", 5);
  }

  private get verifiedWindowMinutes() {
    return envInt("OTP_VERIFIED_WINDOW_MINUTES", 30);
  }

  private assertBrandActive(brand: { status?: string | null } | null | undefined) {
    if (brand?.status === "suspended") {
      throw new ForbiddenException({
        code: "BRAND_SUSPENDED",
        message: "This brand is currently suspended and cannot accept new orders",
      });
    }
  }

  // ---------------------------------------------------------------------------
  // S2S: create a session (brand server -> Rati, authenticated with API key)
  // ---------------------------------------------------------------------------
  async createSession(
    brand: any,
    payload: {
      items?: CartItemInput[];
      weight?: number;
    },
  ) {
    if (!brand?.id) {
      throw new BadRequestException("Authenticated brand context is required to create a session");
    }
    this.assertBrandActive(brand);

    const items = payload?.items;
    if (!Array.isArray(items) || items.length === 0) {
      throw new BadRequestException("Cart items array is required and must not be empty");
    }
    if (items.length > 100) {
      throw new BadRequestException("A checkout session supports at most 100 line items");
    }

    let subtotalPaise = 0;
    const normalizedItems = items.map((item, index) => {
      const name = String(item?.name || "").trim();
      if (!name) {
        throw new BadRequestException(`Item at index ${index} must have a valid name`);
      }
      if (name.length > 200) {
        throw new BadRequestException(`Item at index ${index} name is too long (max 200 characters)`);
      }

      const qty = Number(item.qty ?? item.quantity ?? 1);
      if (!Number.isInteger(qty) || qty < 1 || qty > 999) {
        throw new BadRequestException(`Item "${name}" must have a quantity between 1 and 999`);
      }

      const rawPrice = item.unitPrice ?? item.unit_price ?? item.price;
      const unitPricePaise = Number(rawPrice);
      if (!Number.isInteger(unitPricePaise) || unitPricePaise < 0 || unitPricePaise > 100_000_000) {
        throw new BadRequestException(
          `Item "${name}" must have a unit price in paise (integer, 0 to 100000000)`,
        );
      }

      subtotalPaise += qty * unitPricePaise;

      return {
        name,
        sku: String(item.sku || `SKU-${index + 1}`).slice(0, 120),
        quantity: qty,
        unitPricePaise,
        price: unitPricePaise / 100,
        weight: Number(item.weight || 0.2),
        ...(item.image ? { image: String(item.image).slice(0, 2048) } : {}),
      };
    });

    const subtotal = Math.round(subtotalPaise) / 100;
    const brandCodFee = Number(brand.codFee || 0);
    const codFee = Number.isFinite(brandCodFee) && brandCodFee > 0 ? brandCodFee : 0;
    const totalAmount = Math.round((subtotal + codFee) * 100) / 100;

    const weightRaw = Number(payload.weight || 0.5);
    const weight = Number.isFinite(weightRaw) && weightRaw > 0 && weightRaw <= 50 ? weightRaw : 0.5;

    const sessionId = `chk_${Date.now()}_${crypto.randomBytes(8).toString("hex")}`;
    const expiresAt = new Date(Date.now() + this.sessionTtlMinutes * 60 * 1000);

    await this.prisma.checkoutSession.create({
      data: {
        id: sessionId,
        brandId: brand.id,
        items: normalizedItems,
        subtotal,
        codFee,
        totalAmount,
        weight,
        status: "active",
        expiresAt,
      },
    });

    const baseUrl = (process.env.CHECKOUT_BASE_URL || "http://localhost:3100").replace(/\/+$/, "");
    const checkoutUrl = `${baseUrl}/checkout/${sessionId}`;

    this.logger.log(
      `Created checkout session ${sessionId} for brand ${brand.id}: ₹${totalAmount} (expires in ${this.sessionTtlMinutes}m)`,
    );

    return { sessionId, checkoutUrl, expiresAt };
  }

  // ---------------------------------------------------------------------------
  // Hosted checkout: read the session (public, session id is the capability)
  // ---------------------------------------------------------------------------
  async getSession(sessionId: string) {
    const session = await this.prisma.checkoutSession.findUnique({
      where: { id: sessionId },
      include: { brand: true, order: true },
    });

    if (!session) throw new NotFoundException("Checkout session not found");
    this.assertBrandActive(session.brand);

    if (session.status === "active" && new Date() > session.expiresAt) {
      throw new GoneException(
        `Checkout session has expired (sessions are valid for ${this.sessionTtlMinutes} minutes)`,
      );
    }

    return {
      sessionId: session.id,
      brand: {
        id: session.brand.id,
        name: session.brand.name,
        tagline: session.brand.tagline,
        city: session.brand.city,
        state: session.brand.state,
        pincode: session.brand.pincode,
        returnUrl: session.brand.returnUrl,
        codFee: session.codFee,
      },
      cart: {
        items: session.items,
        subtotal: session.subtotal,
        codFee: session.codFee,
        amount: session.totalAmount,
        weight: session.weight,
        paymentMode: "cod",
      },
      status: session.status,
      expiresAt: session.expiresAt,
      order: session.order ? toFrontendOrder(session.order) : null,
    };
  }

  private async loadActiveSession(sessionId: string) {
    const session = await this.prisma.checkoutSession.findUnique({
      where: { id: sessionId },
      include: { brand: true },
    });
    if (!session) throw new NotFoundException("Checkout session not found");
    this.assertBrandActive(session.brand);
    if (session.status !== "active") {
      throw new ConflictException("This checkout session has already been used");
    }
    if (new Date() > session.expiresAt) {
      throw new GoneException("Checkout session has expired");
    }
    return session;
  }

  // ---------------------------------------------------------------------------
  // OTP
  // ---------------------------------------------------------------------------
  async sendOtp(rawPhone: string, sessionId: string, clientIp?: string) {
    const phone = normalizePhone(rawPhone);
    if (!/^[6-9]\d{9}$/.test(phone)) {
      throw new BadRequestException("Please enter a valid 10-digit Indian mobile number");
    }

    const session = await this.loadActiveSession(sessionId);

    const latestForPhone = await this.prisma.otpVerification.findFirst({
      where: { phone, sessionId },
      orderBy: { createdAt: "desc" },
    });
    if (latestForPhone && Date.now() - latestForPhone.createdAt.getTime() < 30 * 1000) {
      const waitSec = Math.ceil((30 * 1000 - (Date.now() - latestForPhone.createdAt.getTime())) / 1000);
      throw new BadRequestException(`Please wait ${waitSec}s before requesting another OTP`);
    }

    const recentPhoneCount = await this.prisma.otpVerification.count({
      where: { phone, createdAt: { gte: new Date(Date.now() - 10 * 60 * 1000) } },
    });
    if (recentPhoneCount >= 5) {
      throw new BadRequestException("Too many OTP requests for this phone number. Please wait 10 minutes.");
    }

    if (clientIp) {
      const recentIpCount = await this.prisma.otpVerification.count({
        where: { ip: clientIp, createdAt: { gte: new Date(Date.now() - 10 * 60 * 1000) } },
      });
      if (recentIpCount >= 10) {
        throw new BadRequestException("Too many OTP requests from this network. Please wait a few minutes.");
      }
    }

    const otp = String(crypto.randomInt(100000, 1000000));
    const expiresAt = new Date(Date.now() + this.otpTtlMinutes * 60 * 1000);

    const record = await this.prisma.otpVerification.create({
      data: {
        phone,
        otpHash: hashOtp(otp),
        sessionId: session.id,
        brandId: session.brandId,
        ip: clientIp || null,
        expiresAt,
      },
    });

    const result = await this.msg91.sendOtp(phone, otp);
    if (!result.success) {
      // A created-but-never-sent OTP must not remain usable.
      await this.prisma.otpVerification
        .update({ where: { id: record.id }, data: { expiresAt: new Date(0) } })
        .catch(() => undefined);
      throw new BadGatewayException("Could not send OTP. Please try again.");
    }

    return {
      sent: true,
      phone,
      expiresIn: this.otpTtlMinutes * 60,
      ...(this.msg91.isDevFallbackEnabled() ? { devOtp: otp } : {}),
      message: result.message,
    };
  }

  async verifyOtp(rawPhone: string, rawOtp: string, sessionId: string) {
    const phone = normalizePhone(rawPhone);
    const otp = String(rawOtp || "").trim();
    await this.loadActiveSession(sessionId);

    const record = await this.prisma.otpVerification.findFirst({
      where: { phone, sessionId, verified: false, consumedAt: null },
      orderBy: { createdAt: "desc" },
    });

    if (!record) {
      return { verified: false, error: "No pending OTP found. Request a new OTP." };
    }
    if (new Date() > record.expiresAt) {
      return { verified: false, error: "OTP expired. Request a new OTP." };
    }
    if (record.attempts >= 3) {
      return { verified: false, error: "Too many failed attempts. Request a new OTP." };
    }

    await this.prisma.otpVerification.update({
      where: { id: record.id },
      data: { attempts: record.attempts + 1 },
    });

    const matches =
      record.otpHash.length === hashOtp(otp).length &&
      crypto.timingSafeEqual(Buffer.from(record.otpHash), Buffer.from(hashOtp(otp)));

    if (!matches) {
      const remaining = 2 - record.attempts;
      return {
        verified: false,
        error:
          remaining > 0
            ? `Invalid OTP. ${remaining} attempt(s) remaining.`
            : "Invalid OTP. Request a new OTP.",
      };
    }

    await this.prisma.otpVerification.update({
      where: { id: record.id },
      data: { verified: true },
    });

    const customer = record.brandId
      ? await this.prisma.customer.findUnique({
          where: { brandId_phone: { brandId: record.brandId, phone } },
          include: { addresses: true },
        })
      : null;

    const addresses =
      customer?.addresses?.map((a) => ({
        id: a.id,
        house: a.house,
        landmark: a.landmark,
        city: a.city,
        state: a.state,
        pincode: a.pincode,
        type: a.type,
        isDefault: a.isDefault,
      })) || [];

    return {
      verified: true,
      phone,
      customer: customer ? { name: customer.name, email: customer.email, tag: customer.tag } : null,
      addresses,
      hasPrefill: addresses.length > 0,
    };
  }

  async saveAddress(brandId: string, phone: string, address: any) {
    const cleanPhone = normalizePhone(phone);
    let customer = await this.prisma.customer.findUnique({
      where: { brandId_phone: { brandId, phone: cleanPhone } },
    });

    if (!customer) {
      customer = await this.prisma.customer.create({
        data: {
          brandId,
          name: address.name || "Customer",
          phone: cleanPhone,
          city: address.city || "",
          state: address.state || "",
          totalOrders: 0,
          totalSpent: 0,
          lastOrderDate: new Date().toISOString().split("T")[0],
          tag: "New",
        },
      });
    }

    return this.prisma.customerAddress.create({
      data: {
        customerId: customer.id,
        house: address.house,
        landmark: address.landmark || null,
        city: address.city,
        state: address.state,
        pincode: address.pincode,
        type: address.type || "residential",
        isDefault: address.isDefault ?? true,
      },
    });
  }

  async getRates(pincode: string, weight = 0.5, sessionId?: string) {
    let origin = process.env.DEFAULT_PICKUP_PINCODE || "411037";
    let weightKg = weight;
    if (sessionId) {
      const session = await this.prisma.checkoutSession.findUnique({
        where: { id: sessionId },
        include: { brand: { include: { pickupAddresses: true } } },
      });
      const pickup =
        session?.brand.pickupAddresses.find((p) => p.isDefault) || session?.brand.pickupAddresses[0];
      if (pickup?.pincode) origin = pickup.pincode;
      if (session?.weight && session.weight > 0) weightKg = session.weight;
    }

    const adapters = (this.courierRegistry?.available() ?? []).filter(
      (adapter) => !isProduction() || !adapter.capabilities().isDemo,
    );
    if (adapters.length > 0) {
      const weightGrams = Math.max(1, Math.round(weightKg * 1000));
      const settled = await Promise.allSettled(
        adapters.map((adapter) =>
          adapter.getRates({
            pickupPincode: origin,
            deliveryPincode: pincode,
            weightGrams,
            dimensionsCm: { length: 10, width: 10, height: 10 },
            paymentMode: "cod",
          }),
        ),
      );
      const quotes = settled.flatMap((res) => (res.status === "fulfilled" ? res.value : []));
      if (quotes.length > 0) {
        const sorted = [...quotes].sort((a, b) => a.amountPaise - b.amountPaise);
        const cheapestSurface = sorted.find((q) => q.service === "Surface");
        return sorted.map((q) => ({
          courier: q.courier,
          service: q.service,
          price: Math.round(q.amountPaise / 100),
          deliveryDays: q.deliveryDays,
          rtoCharge: Math.round(q.rtoAmountPaise / 100),
          chargeableWeight: q.chargeableWeightGrams / 1000,
          codFee: 0,
          recommended: cheapestSurface
            ? q.provider === cheapestSurface.provider && q.serviceCode === cheapestSurface.serviceCode
            : false,
          estimate: q.isDemo,
        }));
      }
    }

    if (isProduction()) {
      throw new ServiceUnavailableException("Shipping rates are temporarily unavailable");
    }
    return this.blueDartService.getRates(origin, pincode, weightKg, "cod");
  }

  // ---------------------------------------------------------------------------
  // Buy Now -> order creation
  // ---------------------------------------------------------------------------
  async createOrder(data: any) {
    const sessionId = data?.sessionId;
    if (!sessionId) {
      throw new BadRequestException("sessionId is required to place an order");
    }

    const session = await this.prisma.checkoutSession.findUnique({
      where: { id: sessionId },
      include: { brand: true },
    });
    if (!session) throw new NotFoundException("Checkout session not found");
    this.assertBrandActive(session.brand);

    const phone = normalizePhone(data.phone ?? data.customerPhone);
    if (!/^[6-9]\d{9}$/.test(phone)) {
      throw new BadRequestException("Valid 10-digit mobile number is required");
    }

    // Idempotent replay: return the order that already exists for this session.
    const existingOrder = await this.prisma.order.findUnique({ where: { sessionId: session.id } });
    if (existingOrder) {
      return {
        order: toFrontendOrder(existingOrder),
        returnUrl: buildReturnUrl(session.brand.returnUrl, existingOrder.orderId),
        isIdempotentReplay: true,
      };
    }

    if (session.status !== "active") {
      throw new ConflictException("This checkout session has already been used");
    }
    if (new Date() > session.expiresAt) {
      throw new GoneException("Checkout session has expired");
    }

    const house = String(data.house || data.address || "").trim();
    if (house.length < 3) {
      throw new BadRequestException("Delivery address house/flat is required");
    }

    const pincode = String(data.pincode || "").trim();
    if (!/^\d{6}$/.test(pincode)) {
      throw new BadRequestException("Valid 6-digit delivery pincode is required");
    }

    const city = String(data.city || "").trim();
    const state = String(data.state || "").trim();
    if (city.length < 2 || state.length < 2) {
      throw new BadRequestException("City and state are required");
    }

    const name = String(data.name || data.customerName || "").trim();
    if (!name) throw new BadRequestException("Customer name is required");

    const addressType = data.addressType === "commercial" ? "commercial" : "residential";

    // Phone must have been verified for *this* session, recently, and the
    // verification must not have been consumed by another order.
    const verification = await this.prisma.otpVerification.findFirst({
      where: {
        sessionId: session.id,
        phone,
        verified: true,
        consumedAt: null,
        createdAt: { gte: new Date(Date.now() - this.verifiedWindowMinutes * 60 * 1000) },
      },
      orderBy: { createdAt: "desc" },
    });
    if (!verification) {
      throw new BadRequestException("Phone verification is required before placing the order");
    }

    const maxAttempts = 5;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const orderId = `RATI-${crypto.randomInt(100000, 1000000)}`;
      try {
        const order = await this.prisma.$transaction(async (tx) => {
          // Claim the session atomically: only one request can move it from
          // active -> completed, so a double tap cannot create two orders.
          const claimed = await tx.checkoutSession.updateMany({
            where: { id: session.id, status: "active" },
            data: { status: "completed" },
          });
          if (claimed.count === 0) {
            throw new ConflictException("This checkout session has already been used");
          }

          const consumed = await tx.otpVerification.updateMany({
            where: { id: verification.id, consumedAt: null },
            data: { consumedAt: new Date() },
          });
          if (consumed.count === 0) {
            throw new BadRequestException("Phone verification has already been used");
          }

          // Prices NEVER come from the request body.
          const created = await tx.order.create({
            data: {
              orderId,
              brandId: session.brandId,
              sessionId: session.id,
              customerName: name,
              customerPhone: phone,
              customerEmail: data.email || data.customerEmail || null,
              city,
              state,
              pincode,
              addressHouse: house,
              addressLandmark: data.landmark || null,
              addressType,
              items: session.items as any,
              amount: session.totalAmount,
              paymentMode: "cod",
              codAmount: session.totalAmount,
              status: "New",
              courier: "Blue Dart",
              weight: session.weight || 0.5,
              source: "Rati Checkout",
            },
          });

          const customer = await this.upsertCustomer(tx, session.brandId, created);

          await tx.customerAddress.create({
            data: {
              customerId: customer.id,
              house,
              landmark: data.landmark || null,
              city,
              state,
              pincode,
              type: addressType,
              isDefault: true,
            },
          });

          return created;
        });

        if (session.brand.webhookUrl) {
          this.webhooksService.deliverAsync(
            {
              brandId: session.brandId,
              url: session.brand.webhookUrl,
              secret: session.brand.webhookSecret,
            },
            "order.created",
            toFrontendOrder(order),
          );
        }

        this.logger.log(`Order ${order.orderId} created for brand ${session.brandId}`);

        return {
          order: toFrontendOrder(order),
          returnUrl: buildReturnUrl(session.brand.returnUrl, order.orderId),
        };
      } catch (err: any) {
        lastError = err;

        if (err?.code === "P2002") {
          const target = String(err?.meta?.target || "");
          if (target.includes("sessionId")) {
            const concurrent = await this.prisma.order.findUnique({ where: { sessionId: session.id } });
            if (concurrent) {
              return {
                order: toFrontendOrder(concurrent),
                returnUrl: buildReturnUrl(session.brand.returnUrl, concurrent.orderId),
                isIdempotentReplay: true,
              };
            }
          }
          if (target.includes("orderId")) {
            continue; // generate a new display id and retry
          }
        }

        if (err instanceof ConflictException || err instanceof BadRequestException) {
          // The session may have been completed by a concurrent request.
          if (err instanceof ConflictException) {
            const concurrent = await this.prisma.order.findUnique({ where: { sessionId: session.id } });
            if (concurrent) {
              return {
                order: toFrontendOrder(concurrent),
                returnUrl: buildReturnUrl(session.brand.returnUrl, concurrent.orderId),
                isIdempotentReplay: true,
              };
            }
          }
          throw err;
        }
        throw err;
      }
    }

    throw new ConflictException(
      `Could not allocate an order id after ${maxAttempts} attempts${
        lastError instanceof Error ? `: ${lastError.message}` : ""
      }`,
    );
  }

  private async upsertCustomer(tx: any, brandId: string, order: any) {
    const existing = await tx.customer.findUnique({
      where: { brandId_phone: { brandId, phone: order.customerPhone } },
    });

    if (existing) {
      await tx.customer.update({
        where: { id: existing.id },
        data: {
          totalOrders: existing.totalOrders + 1,
          totalSpent: existing.totalSpent + order.amount,
          lastOrderDate: new Date().toISOString().split("T")[0],
          tag: existing.totalOrders + 1 >= 2 ? "Repeat" : "New",
          orderIds: [...new Set([...existing.orderIds, order.orderId])],
        },
      });
      return existing;
    }

    return tx.customer.create({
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
}
