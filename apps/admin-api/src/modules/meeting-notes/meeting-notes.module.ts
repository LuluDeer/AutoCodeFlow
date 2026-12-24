import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { TaskModule } from "../task/task.module";
import { MeetingNote } from "./entities/meeting-note.entity";
import { MeetingNotesService } from "./meeting-notes.service";
import { MeetingNotesController } from "./meeting-notes.controller";

/**
 * W6-10：会议纪要与行动项独立模块。
 *
 * 依赖面：
 *  - `forFeature` 只注册本模块实体（MeetingNote）；
 *  - 注入 TaskModule 导出的 TaskService（真实 create 链路：名称唯一约束、
 *    归属校验、v1 版本快照、secrets 脱敏全部复用），TaskModule 不反向依赖
 *    本模块，无环；
 *  - 审计走 @Optional() AuditService（AuditModule 为 @Global）。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [TypeOrmModule.forFeature([MeetingNote]), TaskModule],
  controllers: [MeetingNotesController],
  providers: [MeetingNotesService],
  exports: [MeetingNotesService],
})
export class MeetingNotesModule {}
