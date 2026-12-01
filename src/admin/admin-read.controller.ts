import { once } from "node:events";
import { Get, Param, Post, Query, Req, Res } from "@nestjs/common";
import {
  ApiCookieAuth,
  ApiNotFoundResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from "@nestjs/swagger";
import type { Response } from "express";
import { WalletService } from "../wallet/wallet.service";
import { WebhooksService } from "../webhooks/webhooks.service";
import { ADMIN_COOKIE_NAME } from "./admin.constants";
import { AdminRootController, AdminRoles, AuditAction } from "./admin.decorators";
import {
  AnalyticsQueryDto,
  AuditLogQueryDto,
  NdrListQueryDto,
  OrderExportQueryDto,
  OrderListQueryDto,
  OverviewQueryDto,
  ReturnListQueryDto,
  ShipmentListQueryDto,
  WalletListQueryDto,
  WebhookDeliveryQueryDto,
} from "./admin.dto";
import { AdminAnalyticsService } from "./admin-analytics.service";
import { AdminAuditService } from "./admin-audit.service";
import { AdminQueryService } from "./admin-query.service";
import type { AdminRequest } from "./admin.types";

@ApiTags("Admin")
@ApiCookieAuth(ADMIN_COOKIE_NAME)
@AdminRootController()
export class AdminReadController {
  constructor(
    private readonly queries: AdminQueryService,
    private readonly analytics: AdminAnalyticsService,
    private readonly wallets: WalletService,
    private readonly webhooks: WebhooksService,
    private readonly audit: AdminAuditService,
  ) {}

  @Get("overview")
  @AdminRoles("admin", "finance")
  @ApiOperation({ summary: "Admin dashboard overview including top 10 ordersByBrand" })
  overview(@Query() query: OverviewQueryDto) {
    return this.queries.overview(query);
  }

  @Get("analytics")
  @AdminRoles("admin", "finance")
  getAnalytics(@Query() query: AnalyticsQueryDto) {
    return this.analytics.getAnalytics(query);
  }

  @Get("wallets")
  @AdminRoles("admin", "finance")
  walletsList(@Query() query: WalletListQueryDto) {
    return this.queries.listWallets(query);
  }

  @Get("wallets/reconcile")
  @AdminRoles("admin", "finance")
  reconcileWallets() {
    return this.wallets.reconcileAll();
  }

  @Get("orders")
  @AdminRoles("admin", "finance")
  @ApiOperation({ summary: "List orders across brands with filters and cursor pagination" })
  orders(@Query() query: OrderListQueryDto) {
    return this.queries.listOrders(query);
  }

  @Get("orders/export")
  @AdminRoles("admin", "finance")
  @ApiOperation({ summary: "Stream filtered orders as CSV (capped at 10,000 rows)" })
  @ApiProduces("text/csv")
  async exportOrders(
    @Query() query: OrderExportQueryDto,
    @Req() request: AdminRequest,
    @Res() response: Response,
  ) {
    let headersSent = false;
    const writeChunk = async (chunk: string) => {
      if (!headersSent) {
        headersSent = true;
        response.setHeader("Content-Type", "text/csv; charset=utf-8");
        response.setHeader(
          "Content-Disposition",
          `attachment; filename="orders-export-${new Date().toISOString().slice(0, 10)}.csv"`,
        );
      }
      if (!response.write(chunk)) {
        await once(response, "drain");
      }
    };

    const result = await this.queries.streamOrdersCsv(query, writeChunk);
    await this.audit.record(request, {
      action: "order.export",
      targetType: "order",
      metadata: {
        adminId: request.adminId || request.admin?.id || null,
        adminEmail: request.admin?.email ?? null,
        filters: result.filters,
        rowCount: result.rowCount,
        capped: result.capped,
      },
    });
    response.end();
  }

  @Get("orders/:id")
  @AdminRoles("admin", "finance")
  @ApiOperation({ summary: "Full order detail with shipment and status/scan timeline" })
  @ApiNotFoundResponse({ description: "Order not found" })
  order(@Param("id") id: string) {
    return this.queries.getOrder(id);
  }

  @Get("shipments")
  @AdminRoles("admin", "finance")
  shipments(@Query() query: ShipmentListQueryDto) {
    return this.queries.listShipments(query);
  }

  @Get("ndr")
  @AdminRoles("admin", "finance")
  ndrCases(@Query() query: NdrListQueryDto) {
    return this.queries.listNdrCases(query);
  }

  @Get("returns")
  @AdminRoles("admin", "finance")
  returnCases(@Query() query: ReturnListQueryDto) {
    return this.queries.listReturnCases(query);
  }

  @Get("webhook-deliveries")
  @AdminRoles("admin", "finance")
  webhookDeliveries(@Query() query: WebhookDeliveryQueryDto) {
    return this.queries.listWebhookDeliveries(query);
  }

  @Post("webhook-deliveries/:id/retry")
  @AdminRoles("admin")
  @AuditAction("webhook.retry")
  retryWebhook(@Param("id") id: string) {
    return this.webhooks.retryDelivery(id);
  }

  @Get("audit-logs")
  @AdminRoles("admin", "finance")
  auditLogs(@Query() query: AuditLogQueryDto) {
    return this.queries.listAuditLogs(query);
  }
}
