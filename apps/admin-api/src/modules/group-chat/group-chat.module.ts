import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AiModule } from "../ai/ai.module";
import { Employee } from "../employee/entities/employee.entity";
import { EmployeeDelegationModule } from "../employee-delegation/employee-delegation.module";
import { User } from "../users/entities/user.entity";
import { ChatGroup } from "./entities/chat-group.entity";
import { ChatGroupMember } from "./entities/chat-group-member.entity";
import { ChatGroupMessage } from "./entities/chat-group-message.entity";
import { GroupChatController } from "./group-chat.controller";
import { GroupChatService } from "./group-chat.service";

/**
 * Wave 62 群聊 MVP（群 + 数字员工）模块。
 *
 * 依赖边界（无环）：
 *  - 只注册本模块三张表 + 只读引用 Employee / User 仓储；
 *  - 复用 employee-roundtable 的纯函数（唤醒谓词/受众预览/洪峰降级）——直接
 *    import 纯函数文件，不 import EmployeeRoundtableModule（不构成模块边）；
 *  - import AiModule（AiService 在服务里 @Optional()，缺席/失败走 deterministic 兜底）；
 *  - import EmployeeDelegationModule（群消息转待受理委派用 propose）；
 *  - 全局 AuditModule 的 AuditService 以 @Optional() 注入（fail-open）。
 */
@Module({
  imports: [
    AiModule,
    EmployeeDelegationModule,
    TypeOrmModule.forFeature([
      ChatGroup,
      ChatGroupMember,
      ChatGroupMessage,
      Employee,
      User,
    ]),
  ],
  controllers: [GroupChatController],
  providers: [GroupChatService],
  exports: [GroupChatService],
})
export class GroupChatModule {}
