import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentSession } from "../../agent/entities/agent-session.entity";
import { AgentThread } from "../entities/agent-thread.entity";
import { Employee } from "../entities/employee.entity";
import { SessionArchiveController } from "./session-archive.controller";
import { EmployeeSessionArchive } from "./entities/employee-session-archive.entity";
import { SessionArchiveService } from "./session-archive.service";

/**
 * P1.5 · 会话归档独立模块。
 *
 * 由 `app.module.ts` 直接追加 import（与 employee-lease / employee-budget /
 * employee-quota-layer 同款：不动 employee.module.ts，避免并行写冲突）。
 * 四个仓储里只有归档表是本切片新增，其余三张是读依赖，注册在 forFeature
 * 即可复用 DataSource，不引入模块依赖环。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      EmployeeSessionArchive,
      AgentThread,
      Employee,
      AgentSession,
    ]),
  ],
  controllers: [SessionArchiveController],
  providers: [SessionArchiveService],
  exports: [SessionArchiveService],
})
export class SessionArchiveModule {}
