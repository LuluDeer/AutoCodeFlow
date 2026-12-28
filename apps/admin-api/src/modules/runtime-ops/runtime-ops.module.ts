import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { SystemConfigModule } from "../config/config.module";
import { EventLoopWatchdogService } from "./event-loop-watchdog.service";
import { RuntimeOpsController } from "./runtime-ops.controller";
import { StorageHygieneService } from "./storage-hygiene.service";
import { WorkspaceBannersService } from "./workspace-banners.service";
import {
  TrafficLaneInterceptor,
  TrafficLaneService,
  TrafficLanesController,
} from "./traffic-lanes";

/**
 * 企业级运行时运维模块（零 DB 迁移）：
 * - 工作区定时广播公告（持久化于 `system_configs`）；
 * - Node.js 事件循环卡顿监控与进程内存遥测；
 * - 受控临时/缓存目录占用扫描与确认门控清理。
 *
 * `AuditModule` 为 `@Global()` 模块，无需在此反向 import 即可通过 `@Optional()` 注入 `AuditService`。
 */
@Module({
  imports: [ConfigModule, SystemConfigModule],
  controllers: [RuntimeOpsController, TrafficLanesController],
  providers: [
    WorkspaceBannersService,
    EventLoopWatchdogService,
    StorageHygieneService,
    TrafficLaneService,
    TrafficLaneInterceptor,
  ],
  exports: [
    WorkspaceBannersService,
    EventLoopWatchdogService,
    StorageHygieneService,
    TrafficLaneService,
    TrafficLaneInterceptor,
  ],
})
export class RuntimeOpsModule {}
