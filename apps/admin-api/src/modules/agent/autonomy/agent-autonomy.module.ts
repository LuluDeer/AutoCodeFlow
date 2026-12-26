import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AgentModule } from "../agent.module";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentScheduledDelivery } from "./entities/agent-scheduled-delivery.entity";
import { AgentSubagentService } from "./agent-subagent.service";
import { AgentSubagentAnnounceService } from "./agent-subagent-announce.service";
import { AgentSubagentTimeoutService } from "./agent-subagent-timeout.service";
import { AgentDeliveryService } from "./agent-delivery.service";
import { AgentAutonomyController } from "./agent-autonomy.controller";

/**
 * W3-3：会话内子代理（spawn/control）+ Agent 自有定时任务投递。
 *
 * ## 装配纪律
 *
 * - 只消费 `AgentModule.exports` 已导出的服务（AgentSessionService /
 *   AgentEventStreamService 等），不反向注入 AgentModule 的私有 provider；
 * - 本模块由 lead 登记进 `app.module.ts`（或 `agent.module.ts`），本文件不
 *   修改既有装配；
 * - 不新建 BullMQ processor：投递复用既有 `AgentEventStreamService` 的
 *   入队口，避免第二条 worker 消费同一队列。
 */
@Module({
  imports: [
    AgentModule,
    TypeOrmModule.forFeature([AgentScheduledDelivery, AgentSession]),
  ],
  controllers: [AgentAutonomyController],
  providers: [
    AgentSubagentService,
    AgentSubagentAnnounceService,
    AgentDeliveryService,
    AgentSubagentTimeoutService,
  ],
  exports: [
    AgentSubagentService,
    AgentSubagentAnnounceService,
    AgentDeliveryService,
  ],
})
export class AgentAutonomyModule {}
