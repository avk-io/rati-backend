import {
  BadRequestException,
  Body,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from "@nestjs/common";
import { ApiCookieAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { BrandService } from "../brand/brand.service";
import { assertHttpsUrl, assertPublicWebhookUrl } from "../common/url-safety";
import { WalletService } from "../wallet/wallet.service";
import { ADMIN_COOKIE_NAME } from "./admin.constants";
import { AdminController, AdminRoles, AuditAction } from "./admin.decorators";
import {
  BrandListQueryDto,
  BrandStatsQueryDto,
  CreateBrandDto,
  CreatePickupAddressDto,
  LedgerExportQueryDto,
  LedgerQueryDto,
  UpdateBrandDto,
  WalletAdjustmentDto,
} from "./admin.dto";
import { AdminQueryService } from "./admin-query.service";
import { CurrentAdmin } from "./admin.types";

@ApiTags("Admin Brands")
@ApiCookieAuth(ADMIN_COOKIE_NAME)
@AdminController("brands")
export class AdminBrandsController {
  constructor(
    private readonly brands: BrandService,
    private readonly wallets: WalletService,
    private readonly queries: AdminQueryService,
  ) {}

  @Get()
  @AdminRoles("admin", "finance")
  list(@Query() query: BrandListQueryDto) {
    return this.queries.listBrands(query);
  }

  @Get("stats")
  @AdminRoles("admin", "finance")
  @ApiOperation({
    summary: "Per-brand order counts, status breakdown, shipped count, COD total, and last order timestamp",
  })
  stats(@Query() query: BrandStatsQueryDto) {
    return this.queries.getBrandOrderStats(query);
  }

  @Post()
  @AdminRoles("admin")
  @AuditAction("brand.create")
  async create(@Body() dto: CreateBrandDto) {
    if (dto.returnUrl) assertHttpsUrl(dto.returnUrl, "returnUrl");
    if (dto.webhookUrl) await assertPublicWebhookUrl(dto.webhookUrl);

    const result = await this.brands.create({
      name: dto.name,
      city: dto.city,
      state: dto.state,
      pincode: dto.pincode,
      tagline: dto.tagline ?? null,
      returnUrl: dto.returnUrl ?? null,
      webhookUrl: dto.webhookUrl ?? null,
      codFee: dto.codFee ?? 0,
      initialBalanceRupees: dto.initialBalanceRupees ?? 0,
      pickup: dto.pickup,
    });

    return {
      brand: result.brand,
      wallet: result.wallet,
      apiKey: result.apiKey,
      webhookSecret: result.webhookSecret,
      message:
        "Brand created. The API key and webhook secret are shown once and cannot be retrieved again.",
    };
  }

  @Get(":id")
  @AdminRoles("admin", "finance")
  get(@Param("id") id: string) {
    return this.brands.getAdminBrand(id);
  }

  @Patch(":id")
  @AdminRoles("admin")
  @AuditAction("brand.update")
  async update(@Param("id") id: string, @Body() dto: UpdateBrandDto) {
    if (dto.returnUrl) assertHttpsUrl(dto.returnUrl, "returnUrl");
    if (dto.webhookUrl) await assertPublicWebhookUrl(dto.webhookUrl);

    return this.brands.updateAdminSettings(id, {
      name: dto.name,
      tagline: dto.tagline,
      returnUrl: dto.returnUrl,
      webhookUrl: dto.webhookUrl,
      codFee: dto.codFee,
      status: dto.status,
      checkoutConfig: dto.checkoutConfig,
    });
  }

  @Post(":id/pickup-addresses")
  @AdminRoles("admin")
  @AuditAction("brand.pickup_address.create")
  addPickupAddress(@Param("id") id: string, @Body() dto: CreatePickupAddressDto) {
    return this.brands.addPickupAddress(id, dto);
  }

  @Patch(":id/pickup-addresses/:addressId/default")
  @AdminRoles("admin")
  @AuditAction("brand.pickup_address.default")
  setDefaultPickupAddress(
    @Param("id") id: string,
    @Param("addressId") addressId: string,
  ) {
    return this.brands.setDefaultPickupAddress(id, addressId);
  }

  @Post(":id/api-key/rotate")
  @AdminRoles("admin")
  @AuditAction("brand.api_key.rotate")
  rotateApiKey(@Param("id") id: string) {
    return this.brands.rotateApiKey(id);
  }

  @Post(":id/api-key/revoke")
  @AdminRoles("admin")
  @AuditAction("brand.api_key.revoke")
  revokeApiKey(@Param("id") id: string) {
    return this.brands.revokeApiKey(id);
  }

  @Post(":id/webhook-secret/rotate")
  @AdminRoles("admin")
  @AuditAction("brand.webhook_secret.rotate")
  rotateWebhookSecret(@Param("id") id: string) {
    return this.brands.rotateWebhookSecret(id);
  }

  @Get(":id/wallet/ledger")
  @AdminRoles("admin", "finance")
  ledger(@Param("id") id: string, @Query() query: LedgerQueryDto) {
    return this.queries.listLedger(id, query);
  }

  @Get(":id/wallet/ledger/export")
  @AdminRoles("admin", "finance")
  async exportLedger(
    @Param("id") id: string,
    @Query() query: LedgerExportQueryDto,
    @Res() response: Response,
  ) {
    const result = await this.queries.exportLedgerCsv(id, query);
    response.setHeader("Content-Type", "text/csv; charset=utf-8");
    response.setHeader(
      "Content-Disposition",
      `attachment; filename="${result.filename.replace(/["\\]/g, "")}"`,
    );
    response.send(result.csv);
  }

  @Post(":id/wallet/adjustments")
  @AdminRoles("admin", "finance")
  @AuditAction("wallet.adjust")
  adjustWallet(
    @Param("id") id: string,
    @Body() dto: WalletAdjustmentDto,
    @Headers("idempotency-key") idempotencyHeader: string | undefined,
    @CurrentAdmin("id") adminId: string,
  ) {
    const idempotencyKey = String(idempotencyHeader || "").trim();
    if (!idempotencyKey) {
      throw new BadRequestException({
        code: "IDEMPOTENCY_KEY_REQUIRED",
        message: "Idempotency-Key header is required",
      });
    }
    if (dto.idempotencyKey && dto.idempotencyKey !== idempotencyKey) {
      throw new BadRequestException(
        "body idempotencyKey must match the Idempotency-Key header",
      );
    }

    return this.wallets.adjust(id, {
      type: dto.type === "credit" ? "adjustment_credit" : "adjustment_debit",
      amountPaise: dto.amountPaise,
      reason: dto.reason,
      idempotencyKey,
      adminId,
    });
  }
}
