import { BadRequestException, Body, Get, Headers, Post } from "@nestjs/common";
import { ApiCookieAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { CourierPoolService } from "../couriers/courier-pool.service";
import { ShippingReconciliationService } from "../couriers/shipping-reconciliation.service";
import { ADMIN_COOKIE_NAME } from "./admin.constants";
import { AdminController, AdminRoles, AuditAction } from "./admin.decorators";
import { CourierPoolReconcileDto, CourierPoolTopupDto } from "./admin.dto";
import { CurrentAdmin } from "./admin.types";

function requireIdempotencyKey(header: string | undefined, bodyKey: string | undefined): string {
  const idempotencyKey = String(header || "").trim();
  if (!idempotencyKey) {
    throw new BadRequestException({
      code: "IDEMPOTENCY_KEY_REQUIRED",
      message: "Idempotency-Key header is required",
    });
  }
  if (bodyKey && bodyKey !== idempotencyKey) {
    throw new BadRequestException("body idempotencyKey must match the Idempotency-Key header");
  }
  return idempotencyKey;
}

@ApiTags("Admin Couriers")
@ApiCookieAuth(ADMIN_COOKIE_NAME)
@AdminController("couriers")
export class AdminCouriersController {
  constructor(
    private readonly pool: CourierPoolService,
    private readonly reconciliation: ShippingReconciliationService,
  ) {}

  @Get("dtdc")
  @AdminRoles("admin", "finance")
  @ApiOperation({
    summary:
      "DTDC partner pool balance, brand virtual liabilities, active holds, Razorpay settlements, and gross margin",
  })
  getDtdcOverview() {
    return this.pool.getOverview("dtdc");
  }

  @Post("dtdc/topup")
  @AdminRoles("admin", "finance")
  @AuditAction("courier.dtdc.topup")
  @ApiOperation({ summary: "Record a Super Admin NEFT/RTGS/portal top-up to the universal DTDC account" })
  recordDtdcTopup(
    @Body() dto: CourierPoolTopupDto,
    @Headers("idempotency-key") idempotencyHeader: string | undefined,
    @CurrentAdmin("id") adminId: string,
  ) {
    const idempotencyKey = requireIdempotencyKey(idempotencyHeader, dto.idempotencyKey);
    return this.pool.recordTopup({
      provider: "dtdc",
      amountPaise: dto.amountPaise,
      utrOrReference: dto.utrOrReference,
      reason: dto.reason,
      idempotencyKey,
      adminId,
    });
  }

  @Post("dtdc/reconcile")
  @AdminRoles("admin", "finance")
  @AuditAction("courier.dtdc.reconcile")
  @ApiOperation({ summary: "Reconcile DTDC pool balance or record invoice/weight-discrepancy adjustment" })
  reconcileDtdc(
    @Body() dto: CourierPoolReconcileDto,
    @Headers("idempotency-key") idempotencyHeader: string | undefined,
    @CurrentAdmin("id") adminId: string,
  ) {
    const idempotencyKey = requireIdempotencyKey(idempotencyHeader, dto.idempotencyKey);
    return this.pool.reconcileOrAdjust({
      provider: "dtdc",
      type: dto.type,
      amountPaise: dto.amountPaise,
      actualBalancePaise: dto.actualBalancePaise,
      reference: dto.reference,
      reason: dto.reason,
      idempotencyKey,
      adminId,
      lowBalanceThresholdPaise: dto.lowBalanceThresholdPaise,
      criticalStopThresholdPaise: dto.criticalStopThresholdPaise,
    });
  }

  @Post("dtdc/adjust")
  @AdminRoles("admin", "finance")
  @AuditAction("courier.dtdc.adjust")
  @ApiOperation({ summary: "Alias for /admin/couriers/dtdc/reconcile" })
  adjustDtdc(
    @Body() dto: CourierPoolReconcileDto,
    @Headers("idempotency-key") idempotencyHeader: string | undefined,
    @CurrentAdmin("id") adminId: string,
  ) {
    return this.reconcileDtdc(dto, idempotencyHeader, adminId);
  }

  @Post("dtdc/reconcile-bookings")
  @AdminRoles("admin", "finance")
  @AuditAction("courier.dtdc.reconcile_bookings")
  @ApiOperation({ summary: "Manually trigger reconciliation for timed-out bookings and expired holds" })
  reconcileUnknownBookings() {
    return this.reconciliation.reconcileUnknownBookings();
  }
}
