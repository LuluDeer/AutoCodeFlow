import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { UsersController } from "./users.controller";
import { UsersService } from "./users.service";
import { User } from "./entities/user.entity";
import { RefreshToken } from "../auth/entities/refresh-token.entity";
import { EmployeeGrant } from "../employee/entities/employee-grant.entity";
import { AgentThread } from "../employee/entities/agent-thread.entity";
import { Node } from "../node/entities/node.entity";
import { UserCredential } from "../user-credentials/entities/user-credential.entity";
import { Employee } from "../employee/entities/employee.entity";
import { EmployeeLocalFileAccess } from "../employee/local-file-access/employee-local-file-access.entity";
import { AppAuthorization } from "../app-authorizations/entities/app-authorization.entity";
import { ApiKey } from "../api-keys/entities/api-key.entity";
import { ImIdentity } from "../im-identity/entities/im-identity.entity";
import { AuditModule } from "../audit/audit.module";
import { UserOffboardingService } from "./user-offboarding.service";
import { UserImportService } from "./user-import.service";
import { OffboardingReportService } from "./offboarding/offboarding-report.service";
import { OffboardingController } from "./offboarding/offboarding.controller";
import { UserOffboardingReport } from "./offboarding/entities/user-offboarding-report.entity";
import { UserLocalFileAccessService } from "./user-local-file-access.service";

// R-14: RefreshToken 仅以实体仓储形式注入 UsersService（删除用户时回收令牌行），
// 不引入 AuthModule 服务 —— 避免 AuthModule↔UsersModule 的循环依赖。
// R346: 离职事务同样只按实体取 manager 仓储（EmployeeGrant / Node /
// AgentThread），不 import EmployeeModule/NodeModule，避免模块环。
// R40-S11: 凭据/授权/Key/IM 四类实体同样只以实体仓储形式注册（不 import 对应
// service），离职事务内按 manager 条件 UPDATE/DELETE，不产生模块环。
@Module({
  imports: [
    TypeOrmModule.forFeature([
      User,
      RefreshToken,
      EmployeeGrant,
      Node,
      AgentThread,
      UserCredential,
      AppAuthorization,
      ApiKey,
      ImIdentity,
      UserOffboardingReport,
      Employee,
      EmployeeLocalFileAccess,
    ]),
    AuditModule,
  ],
  controllers: [UsersController, OffboardingController],
  providers: [
    UsersService,
    UserOffboardingService,
    UserImportService,
    OffboardingReportService,
    UserLocalFileAccessService,
  ],
  exports: [UsersService],
})
export class UsersModule {}
