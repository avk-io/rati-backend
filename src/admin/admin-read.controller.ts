import { Get, Param, Post, Query } from "@nestjs/common";
import { WalletService } from "../wallet/wallet.service";
import { WebhooksService } from "../webhooks/webhooks.service";
import { AdminRootController, AdminRoles, AuditAction } from "./admin.decorators";
import {
  AnalyticsQueryDto,
  AuditLogQueryDto,
  NdrListQueryDto,
  OrderListQueryDto,
  ReturnListQueryDto,
  ShipmentListQueryDto,
  WalletListQueryDto,
  WebhookDeliveryQueryDto,
} from "./admin.dto";
import { AdminAnalyticsService } from "./admin-analytics.service";
import { AdminQueryService } from "./admin-query.service";

@AdminRootController()
export class AdminReadController {
  constructor(
    private readonly queries: AdminQueryService,
    private readonly analytics: AdminAnalyticsService,
    private readonly wallets: WalletService,
    private readonly webhooks: WebhooksService,
  ) {}

  @Get("overview")
  @AdminRoles("admin", "finance")
  overview() {
    return this.queries.overview();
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
  orders(@Query() query: OrderListQueryDto) {
    return this.queries.listOrders(query);
  }

  @Get("orders/:id")
  @AdminRoles("admin", "finance")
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
