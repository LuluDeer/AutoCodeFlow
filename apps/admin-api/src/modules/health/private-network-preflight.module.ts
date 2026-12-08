import { Module } from "@nestjs/common";
import { SystemConfigModule } from "../config/config.module";
import { NotificationModule } from "../notification/notification.module";
import { PrivateNetworkPreflightService } from "./private-network-preflight.service";

/**
 * P1.4：启动期私网出站前提预检。
 *
 * 依赖 SystemConfigModule（读运行期 AI provider / 路由配置）与 NotificationModule
 *（ChannelConfigStore 读已保存的通知渠道）。两个模块均不反向依赖本模块，无循环依赖。
 */
@Module({
  imports: [SystemConfigModule, NotificationModule],
  providers: [PrivateNetworkPreflightService],
})
export class PrivateNetworkPreflightModule {}
