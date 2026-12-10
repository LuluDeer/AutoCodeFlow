import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { UsersController } from "./users.controller";
import { UsersService } from "./users.service";
import { User } from "./entities/user.entity";
import { RefreshToken } from "../auth/entities/refresh-token.entity";
import { EmployeeGrant } from "../employee/entities/employee-grant.entity";
import { AgentThread } from "../employee/entities/agent-thread.entity";
import { Node } from "../node/entities/node.entity";
import { AuditModule } from "../audit/audit.module";
import { UserOffboardingService } from "./user-offboarding.service";
import { UserImportService } from "./user-import.service";

// R-14: RefreshToken 仅以实体仓储形式注入 UsersService（删除用户时回收令牌行），
// 不引入 AuthModule 服务 —— 避免 AuthModule↔UsersModule 的循环依赖。
// R346: 离职事务同样只按实体取 manager 仓储（EmployeeGrant / Node /
// AgentThread），不 import EmployeeModule/NodeModule，避免模块环。
@Module({
  imports: [
    TypeOrmModule.forFeature([
      User,
      RefreshToken,
      EmployeeGrant,
      Node,
      AgentThread,
    ]),
    AuditModule,
  ],
  controllers: [UsersController],
  providers: [UsersService, UserOffboardingService, UserImportService],
  exports: [UsersService],
})
export class UsersModule {}
