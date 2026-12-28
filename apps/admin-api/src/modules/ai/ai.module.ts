import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { AiService } from "./ai.service";
// ARCH-30: AI 分析服务化（封装 AiService + 重试 + 落库率指标）
import { AiAnalysisService } from "./ai-analysis.service";
import { AiController } from "./ai.controller";
import { SystemConfigModule } from "../config/config.module";
import { AuditModule } from "../audit/audit.module";
// 视频转 SOP（推理质量轮）：媒体落盘 + 签名直链 + 草稿生成
import { AiMedia } from "./entities/ai-media.entity";
import { AiMediaService } from "./ai-media.service";
import { AiMediaController } from "./ai-media.controller";
import { AiSopDraftService } from "./ai-sop-draft.service";
import { AiSopDraftController } from "./ai-sop-draft.controller";
import { AiSopSession } from "./entities/ai-sop-session.entity";
import { AiSopSessionService } from "./ai-sop-session.service";
import { AiSopSessionController } from "./ai-sop-session.controller";
import { AiMediaRetentionService } from "./ai-media-retention.service";
import { AiFallbackController } from "./ai-fallback.controller";
import { AiFallbackService } from "./ai-fallback.service";
import { AiProviderHealthService } from "./ai-provider-health";
import { AiQuotaRule } from "./entities/ai-quota-rule.entity";
import { AiQuotaBucket } from "./entities/ai-quota-bucket.entity";
import { AiUsageLedger } from "./entities/ai-usage-ledger.entity";
import { AiProviderKeyState } from "./entities/ai-provider-key-state.entity";
import { AiQuotaService } from "./ai-quota.service";
import { AiKeyPoolService } from "./ai-key-pool.service";
import { AiProviderBudgetService } from "./ai-provider-budget.service";
import { AiOpsService } from "./ai-ops.service";
import { AiOpsController } from "./ai-ops.controller";
import { AiEmbeddingsCollaborator } from "./ai-embeddings.collaborator";
import { CognitiveProfilesController } from "./cognitive-profiles/cognitive-profiles.controller";
import { CognitiveProfilesService } from "./cognitive-profiles/cognitive-profiles.service";
import { ProviderHealthController } from "./provider-health/provider-health.controller";
import { ProviderHealthBoardService } from "./provider-health/provider-health.service";
import {
  ModalitySanitizerController,
  ModalitySanitizerService,
} from "./modality-sanitizer";

@Module({
  imports: [
    SystemConfigModule,
    // ADR-044 / provider.use：出域 deny 命中时写审计（capability.provider_denied）
    AuditModule,
    TypeOrmModule.forFeature([
      AiMedia,
      AiSopSession,
      AiQuotaRule,
      AiQuotaBucket,
      AiUsageLedger,
      AiProviderKeyState,
    ]),
  ],
  controllers: [
    AiController,
    AiMediaController,
    AiSopDraftController,
    AiSopSessionController,
    AiFallbackController,
    AiOpsController,
    CognitiveProfilesController,
    ProviderHealthController,
    ModalitySanitizerController,
  ],
  providers: [
    AiService,
    AiAnalysisService,
    AiMediaService,
    AiSopDraftService,
    AiSopSessionService,
    AiMediaRetentionService,
    AiFallbackService,
    AiProviderHealthService,
    AiQuotaService,
    AiKeyPoolService,
    AiProviderBudgetService,
    AiOpsService,
    AiEmbeddingsCollaborator,
    CognitiveProfilesService,
    ProviderHealthBoardService,
    ModalitySanitizerService,
  ],
  exports: [
    AiService,
    AiAnalysisService,
    AiMediaService,
    AiSopDraftService,
    AiSopSessionService,
    AiEmbeddingsCollaborator,
    AiProviderHealthService,
    AiKeyPoolService,
    AiProviderBudgetService,
    CognitiveProfilesService,
    ProviderHealthBoardService,
    ModalitySanitizerService,
  ],
})
export class AiModule {}
