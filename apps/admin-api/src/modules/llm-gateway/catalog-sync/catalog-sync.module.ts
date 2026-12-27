import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AiModule } from "../../ai/ai.module";
import { ApiKey } from "../../api-keys/entities/api-key.entity";
import { SystemConfigModule } from "../../config/config.module";
import { LlmGatewayModule } from "../llm-gateway.module";
import { CatalogSyncController } from "./catalog-sync.controller";
import { CatalogSyncService } from "./catalog-sync.service";

/**
 * Standalone NestJS module for Model Capability Catalog Auto-Discovery Sync,
 * Off-Peak Tariff Calculator, and Gateway Self-Service Limits API (zero DB migration).
 *
 * Register in `AppModule.imports` (after `LlmGatewayModule`) with zero circular dependencies.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([ApiKey]),
    SystemConfigModule,
    AiModule,
    LlmGatewayModule,
  ],
  controllers: [CatalogSyncController],
  providers: [CatalogSyncService],
  exports: [CatalogSyncService],
})
export class CatalogSyncModule {}
