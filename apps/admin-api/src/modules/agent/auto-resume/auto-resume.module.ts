import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentModule } from "../agent.module";
import { AgentAutoResumeController } from "./agent-auto-resume.controller";
import { AgentAutoResumeService } from "./agent-auto-resume.service";
import { AgentSessionResumeMarker } from "./entities/agent-session-resume-marker.entity";

/**
 * Wave 19（w19-auto-resume）：崩溃后会话自动恢复独立模块。
 *
 * 依赖面：
 *  - `TypeOrmModule.forFeature([AgentSessionResumeMarker])` 注册本模块唯一实体；
 *  - `AgentModule` 已 export `AgentEventStreamService`（sendMessageAndResume）；
 *  - ConfigService 由全局 ConfigModule 提供（@Optional 注入，缺席按默认 off）。
 *
 * 装配：由 lead 在 app.module.ts imports 接一次即可，本文件不改既有装配。
 */
@Module({
  imports: [AgentModule, TypeOrmModule.forFeature([AgentSessionResumeMarker])],
  controllers: [AgentAutoResumeController],
  providers: [AgentAutoResumeService],
  exports: [AgentAutoResumeService],
})
export class AgentAutoResumeModule {}
