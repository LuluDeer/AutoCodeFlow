import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { ProjectMember } from "../project/entities/project-member.entity";
import { ImWarRoomCardAction } from "./entities/im-warroom-card-action.entity";
import { ImWarRoomChannelBinding } from "./entities/im-warroom-channel-binding.entity";
import { ImWarRoomController } from "./im-warroom.controller";
import { ImWarRoomService } from "./im-warroom.service";

/**
 * IM War-Room 通道防抖缓冲、线程关联与交互式审批卡片模块。
 *
 * 依赖边界：
 *  - 通过 `TypeOrmModule.forFeature` 仅挂载本模块实体与只读 `ProjectMember` 仓储，
 *    避免引入 `ProjectsModule` 引发循环依赖；
 *  - 全局 `@Global() AuditModule` 与 `ConfigModule` 自动提供 `AuditService` / `ConfigService`。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      ImWarRoomChannelBinding,
      ImWarRoomCardAction,
      ProjectMember,
    ]),
  ],
  controllers: [ImWarRoomController],
  providers: [ImWarRoomService],
  exports: [ImWarRoomService],
})
export class ImWarRoomModule {}
