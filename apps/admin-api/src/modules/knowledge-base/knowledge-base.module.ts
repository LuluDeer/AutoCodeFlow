import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { KbDoc } from "./entities/kb-doc.entity";
import { KbDocVersion } from "./entities/kb-doc-version.entity";
import { KbSource } from "./ingest/entities/kb-source.entity";
import { KbSourceSchedule } from "./ingest/schedules/entities/kb-source-schedule.entity";
import { KbSourceScheduleRun } from "./ingest/schedules/entities/kb-source-schedule-run.entity";
import { KbIngestController } from "./ingest/kb-ingest.controller";
import { KbIngestFetcher } from "./ingest/kb-ingest.fetcher";
import { KbIngestService } from "./ingest/kb-ingest.service";
import { KbIngestScheduleController } from "./ingest/schedules/kb-ingest-schedule.controller";
import { KbIngestScheduleService } from "./ingest/schedules/kb-ingest-schedule.service";
import { KbDocController } from "./kb-doc.controller";
import { KbDocService } from "./kb-doc.service";

/**
 * 团队知识库 / 业务手册模块（R40-S4 KB Docs）。
 *
 * 独立模块：**不修改 `app.module.ts`**，由 lead 集成时接线（`imports: [KnowledgeBaseModule]`）。
 * 本模块自带 `TypeOrmModule.forFeature([KbDoc, KbDocVersion])`；项目成员判定只读
 * `project_members` 表（原生 SQL 参数化），不引入 ProjectModule 构造耦合。
 * 审计走 `@Optional()` 注入：AuditModule 为 @Global()，standalone 单测未装配时
 * audit 为 null，装配零变化。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      KbDoc,
      KbDocVersion,
      KbSource,
      KbSourceSchedule,
      KbSourceScheduleRun,
    ]),
  ],
  // ⚠️ 顺序是语义的一部分：W6-7 的 `GET /kb-docs/sources` 与既有
  // `GET /kb-docs/:id` 同形，Nest 按本数组顺序注册路由。KbIngestController
  // 必须排在前面，否则 `/sources` 会先命中 `:id` 并被 UUID 管道 400 掉。
  // W7-2 的定时计划控制器使用独立前缀 `/kb-ingest-schedules`，与 `/kb-docs`
  // 无路由冲突，放最后即可。
  controllers: [
    KbIngestController,
    KbDocController,
    KbIngestScheduleController,
  ],
  providers: [
    KbDocService,
    KbIngestService,
    KbIngestFetcher,
    KbIngestScheduleService,
  ],
  exports: [KbDocService, KbIngestService],
})
export class KnowledgeBaseModule {}
