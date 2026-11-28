import { Get, Param, Post, Query } from "@nestjs/common";
import { WebhooksService } from "../webhooks/webhooks.service";
import { AdminRootController, AdminRoles, AuditAction } from "./admin.decorators";
import {
  AuditLogQueryDto,
  OrderListQueryDto,
  WalletListQueryDto,
  WebhookDeliveryQueryDto,
} from "./admin.dto";
import { AdminQueryService } from "./admin-query.service";

@AdminRootController()
export class AdminReadController {
  constructor(
    private readonly queries: AdminQueryService,
    private readonly webhooks: WebhooksService,
  ) {}

  @Get("overview")
  @AdminRoles("admin", "finance")
  overview() {
    return this.queries.overview();
  }

  @Get("wallets")
  @AdminRoles("admin", "finance")
  wallets(@Query() query: WalletListQueryDto) {
    return this.queries.listWallets(query);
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
