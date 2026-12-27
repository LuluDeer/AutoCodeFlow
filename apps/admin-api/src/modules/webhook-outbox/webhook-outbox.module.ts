import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { WebhookEndpointCircuit } from "./entities/webhook-endpoint-circuit.entity";
import { WebhookOutboxDelivery } from "./entities/webhook-outbox-delivery.entity";
import { WebhookOutboxController } from "./webhook-outbox.controller";
import { WebhookOutboxService } from "./webhook-outbox.service";

/**
 * Outbound Webhook Reliability Outbox, Circuit Breaker & Delivery SLO module.
 *
 * Dependency boundaries:
 *  - Registers `TypeOrmModule.forFeature([WebhookOutboxDelivery, WebhookEndpointCircuit])`;
 *  - Consumes global `ConfigService` and `AuditService` via `@Optional()` DI (zero circular deps).
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([WebhookOutboxDelivery, WebhookEndpointCircuit]),
  ],
  controllers: [WebhookOutboxController],
  providers: [WebhookOutboxService],
  exports: [WebhookOutboxService],
})
export class WebhookOutboxModule {}
