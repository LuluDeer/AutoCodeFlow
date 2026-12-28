import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { PrivacyRequest } from "./entities/privacy-request.entity";
import { PrivacyController } from "./privacy.controller";
import { PrivacyService } from "./privacy.service";

/**
 * W6-9 数据合规导出 / 匿名化删除模块。
 *
 * 依赖面：只注册自己的实体（`privacy_requests`）。导出与匿名化需要触及
 * users / tasks / agent_sessions / memory / feedback / refresh_tokens /
 * audit_logs，全部走 `DataSource` 的原生 SQL + information_schema 列探测，
 * 因此不 import 任何其它业务模块，避免模块环与「实体未注册就启动失败」。
 * `AuditService` 由 @Global 的 AuditModule 提供，@Optional() 注入，缺席时
 * 只是不发审计（fail-open）。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [TypeOrmModule.forFeature([PrivacyRequest])],
  controllers: [PrivacyController],
  providers: [PrivacyService],
  exports: [PrivacyService],
})
export class PrivacyModule {}
