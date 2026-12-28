import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentModule } from "../agent.module";
import { SessionTelemetryEvent } from "./entities/session-telemetry-event.entity";
import { SessionTelemetryController } from "./session-telemetry.controller";
import { SessionTelemetryService } from "./session-telemetry.service";

/**
 * Wave 20（w20-session-telemetry）：会话遥测采集与脱敏上报模块。
 *
 * - `TypeOrmModule.forFeature([SessionTelemetryEvent])` 只注册本切片新表；
 * - 导入 AgentModule 以消费其导出的 AgentSessionService（归属校验用）；
 * - 本文件不改 app.module.ts —— 由 lead 在集成时把本模块加入 imports。
 */
@Module({
  imports: [AgentModule, TypeOrmModule.forFeature([SessionTelemetryEvent])],
  controllers: [SessionTelemetryController],
  providers: [SessionTelemetryService],
  exports: [SessionTelemetryService],
})
export class SessionTelemetryModule {}
