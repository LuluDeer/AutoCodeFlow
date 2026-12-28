import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { SecretsCryptoModule } from "../../common/secrets/secrets-crypto.module";
import { InboundTriggerDelivery } from "./entities/inbound-trigger-delivery.entity";
import { InboundTrigger } from "./entities/inbound-trigger.entity";
import { InboundTriggerInspectorController } from "./inbound-trigger-inspector.controller";
import { InboundTriggerLiveService } from "./inbound-trigger-live.service";
import { InboundTriggerSimulatorController } from "./inbound-trigger-simulator.controller";
import { InboundTriggerSimulatorService } from "./inbound-trigger-simulator.service";
import { InboundTriggersController } from "./inbound-triggers.controller";
import { InboundTriggersService } from "./inbound-triggers.service";

/**
 * W45-6（F6）+ Wave 48/49：企业级签名入站事件路由器独立模块（含离线签名模拟器、SSE 实时检视与历史重放）。
 *
 * 路由优先级约束：
 *  - `InboundTriggerSimulatorController`（`GET /sample-payloads`）与
 *    `InboundTriggerInspectorController`（`GET /live-stream`）必须注册在
 *    `InboundTriggersController`（`GET /:id`）之前，避免静态路由被参数路由拦截。
 *
 * 依赖面极简且无循环依赖：
 *  - `TypeOrmModule.forFeature([InboundTrigger, InboundTriggerDelivery])`
 *  - `SecretsCryptoModule`（复用于触发器密钥 AES-256-GCM 静态加密）
 *  - 导出 `InboundTriggersService` / `InboundTriggerLiveService`，宿主可在 `onModuleInit` 调用
 *    `inboundTriggersService.setDispatchPort(...)` 接通 `AgentEventStreamService` / 员工 / 任务派发。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([InboundTrigger, InboundTriggerDelivery]),
    SecretsCryptoModule,
  ],
  controllers: [
    InboundTriggerSimulatorController,
    InboundTriggerInspectorController,
    InboundTriggersController,
  ],
  providers: [
    InboundTriggersService,
    InboundTriggerSimulatorService,
    InboundTriggerLiveService,
  ],
  exports: [InboundTriggersService, InboundTriggerLiveService],
})
export class InboundTriggersModule {}
