import { Controller, Get, Post, Param, Body } from "@nestjs/common";
import { ChannelsService } from "./channels.service";

@Controller("channels")
export class ChannelsController {
  constructor(private readonly service: ChannelsService) {}

  @Get()
  getChannels() {
    return this.service.getChannels();
  }

  @Post(":id/connect")
  connect(
    @Param("id") id: string,
    @Body() body: { storeUrl: string; apiKey?: string; apiSecret?: string },
  ) {
    void id;
    void body;
    return this.service.connect();
  }

  @Post(":id/disconnect")
  disconnect(@Param("id") id: string) {
    void id;
    return this.service.disconnect();
  }

  @Post(":id/sync")
  sync(@Param("id") id: string) {
    void id;
    return this.service.syncOrders();
  }
}
