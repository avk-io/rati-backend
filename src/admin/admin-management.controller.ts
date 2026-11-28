import { Body, Get, Param, Patch, Post } from "@nestjs/common";
import { AdminController, AdminRoles, AuditAction } from "./admin.decorators";
import { CreateAdminDto, UpdateAdminDto } from "./admin.dto";
import { AdminSessionService } from "./admin-session.service";
import { CurrentAdmin } from "./admin.types";

@AdminController("admins")
export class AdminManagementController {
  constructor(private readonly sessions: AdminSessionService) {}

  @Get()
  @AdminRoles("admin", "finance")
  list() {
    return this.sessions.listAdmins();
  }

  @Post()
  @AdminRoles("admin")
  @AuditAction("admin.create")
  create(@Body() dto: CreateAdminDto) {
    return this.sessions.createAdmin({ email: dto.email, role: dto.role });
  }

  @Patch(":id")
  @AdminRoles("admin")
  @AuditAction("admin.update")
  update(
    @CurrentAdmin("id") actorId: string,
    @Param("id") id: string,
    @Body() dto: UpdateAdminDto,
  ) {
    return this.sessions.updateAdmin(actorId, id, dto);
  }

  @Post(":id/reset-password")
  @AdminRoles("admin")
  @AuditAction("admin.password_reset")
  resetPassword(@Param("id") id: string) {
    return this.sessions.resetAdminPassword(id);
  }
}
