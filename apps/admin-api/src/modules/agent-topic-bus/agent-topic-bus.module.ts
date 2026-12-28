import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentTopicBusController } from "./agent-topic-bus.controller";
import { AgentTopicBusService } from "./agent-topic-bus.service";
import { AgentTopicSubscription } from "./entities/agent-topic-subscription.entity";

/**
 * 内部 Agent 事件主题总线与声明式 Pub/Sub 触发器模块。
 *
 * 依赖边界：
 *  - 仅注册 `TypeOrmModule.forFeature([AgentTopicSubscription])`；
 *  - 全局 `@Global()` 的 `AuditService` 与 `DomainEventBus` 均以 `@Optional()` 注入，
 *    避免模块间循环依赖并在独立单测环境中零配置可用。
 */
@Module({
  imports: [TypeOrmModule.forFeature([AgentTopicSubscription])],
  controllers: [AgentTopicBusController],
  providers: [AgentTopicBusService],
  exports: [AgentTopicBusService],
})
export class AgentTopicBusModule {}
