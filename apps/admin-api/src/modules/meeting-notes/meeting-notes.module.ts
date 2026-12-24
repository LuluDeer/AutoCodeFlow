import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { TaskModule } from "../task/task.module";
import { MeetingConclusion } from "./entities/meeting-conclusion.entity";
import { MeetingNote } from "./entities/meeting-note.entity";
import { MeetingConclusionsService } from "./meeting-conclusions.service";
import { MeetingConclusionsController } from "./meeting-conclusions.controller";
import { MeetingNotesService } from "./meeting-notes.service";
import { MeetingNotesController } from "./meeting-notes.controller";

/**
 * W6-10：会议纪要与行动项独立模块；Wave 11 增加结构化结论。
 *
 * 依赖面：
 *  - `forFeature` 只注册本模块实体（MeetingNote、MeetingConclusion）；
 *  - 注入 TaskModule 导出的 TaskService（真实 create 链路：名称唯一约束、
 *    归属校验、v1 版本快照、secrets 脱敏全部复用），TaskModule 不反向依赖
 *    本模块，无环；
 *  - 审计走 @Optional() AuditService（AuditModule 为 @Global）。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([MeetingNote, MeetingConclusion]),
    TaskModule,
  ],
  controllers: [MeetingNotesController, MeetingConclusionsController],
  providers: [MeetingNotesService, MeetingConclusionsService],
  exports: [MeetingNotesService, MeetingConclusionsService],
})
export class MeetingNotesModule {}
