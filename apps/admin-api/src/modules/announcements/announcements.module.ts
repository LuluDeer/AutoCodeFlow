import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { Announcement } from "./entities/announcement.entity";
import { AnnouncementRead } from "./entities/announcement-read.entity";
import { AnnouncementsService } from "./announcements.service";
import { AnnouncementsController } from "./announcements.controller";

/**
 * W7-1：公司公告与已读回执独立模块。
 *
 * 依赖面：
 *  - `forFeature` 只注册本模块实体（Announcement / AnnouncementRead）；
 *  - 审计走 @Optional() AuditService（AuditModule 为 @Global）；
 *  - 项目受众只读 `project_members` 表（Repository.manager.query 参数化），
 *    不引入 ProjectModule，避免新增模块依赖环。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [TypeOrmModule.forFeature([Announcement, AnnouncementRead])],
  controllers: [AnnouncementsController],
  providers: [AnnouncementsService],
  exports: [AnnouncementsService],
})
export class AnnouncementsModule {}
