import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AuditModule } from "../audit/audit.module";
import { NotificationModule } from "../notification/notification.module";
import { UsersModule } from "../users/users.module";
import { ProjectsModule } from "../project/projects.module";
import { ChannelRouteRule } from "./entities/channel-route-rule.entity";
import { ChannelSessionBinding } from "./entities/channel-session-binding.entity";
import { ImIdentity } from "./entities/im-identity.entity";
import { ImPairingRequest } from "./entities/im-pairing-request.entity";
import { ChannelInboundRouterService } from "./channel-inbound-router.service";
import { ChannelReceiptDispatcherService } from "./channel-receipt-dispatcher.service";
import { ChannelRoutesController } from "./channel-routes.controller";
import { ImIdentityService } from "./im-identity.service";
import { ImIntakeService } from "./im-intake.service";
import { ImIdentityController } from "./im-identity.controller";
import { ImPairingController } from "./im-pairing.controller";
import { ImPairingService } from "./im-pairing.service";

/**
 * N6 + W47-4（MA-F5）+ 自服务配对码：IM 身份绑定 + 一次性配对入网 + Intake 编排 + 员工入站路由与终态回执模块。
 *
 * 依赖单向：本模块四张表（`im_identities` / `im_pairing_requests` /
 * `channel_route_rules` / `channel_session_bindings`）+ `UsersModule` + `AuditModule`
 * + `ProjectsModule` + `NotificationModule`（回执默认渠道投递兜底）。
 * 不反向 import `EmployeeModule` / `AgentModule`（通过 `EMPLOYEE_CHAT_DISPATCH_PORT`
 * 端口解耦，避免模块环）；Workbench 只以纯函数 preview-validator 复用。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      ImIdentity,
      ImPairingRequest,
      ChannelRouteRule,
      ChannelSessionBinding,
    ]),
    UsersModule,
    AuditModule,
    ProjectsModule,
    NotificationModule,
  ],
  controllers: [
    ImIdentityController,
    ImPairingController,
    ChannelRoutesController,
  ],
  providers: [
    ImIdentityService,
    ImPairingService,
    ImIntakeService,
    ChannelInboundRouterService,
    ChannelReceiptDispatcherService,
  ],
  exports: [
    ImIdentityService,
    ImPairingService,
    ImIntakeService,
    ChannelInboundRouterService,
    ChannelReceiptDispatcherService,
  ],
})
export class ImIdentityModule {}
