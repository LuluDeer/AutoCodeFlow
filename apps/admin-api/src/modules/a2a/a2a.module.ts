import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { SecretsCryptoModule } from "../../common/secrets/secrets-crypto.module";
import { AgentModule } from "../agent/agent.module";
import { Capability } from "../capability/entities/capability.entity";
import { EmployeeModule } from "../employee/employee.module";
import { Employee } from "../employee/entities/employee.entity";
import { EmployeeGrant } from "../employee/entities/employee-grant.entity";
import { EmployeeVersion } from "../employee/entities/employee-version.entity";
import { UsersModule } from "../users/users.module";
import { A2aAuthGuard } from "./a2a-auth.guard";
import { A2aCallbackController } from "./a2a-callback.controller";
import { A2aCallbackService } from "./a2a-callback.service";
import { A2aCardService } from "./a2a-card.service";
import { A2aDiscoveryController } from "./a2a-discovery.controller";
import { A2aEmployeeAccessService } from "./a2a-employee-access.service";
import { A2aTaskController } from "./a2a-task.controller";
import { A2aTaskService } from "./a2a-task.service";
import { A2aCallbackDelivery } from "./entities/a2a-callback-delivery.entity";
import { A2aTaskCallback } from "./entities/a2a-task-callback.entity";
import { A2aTask } from "./entities/a2a-task.entity";

/**
 * A2A 对外协议模块（R38 · P0-1 入站委派 / P0-3 发现面；R40-W2 出站回调）。
 *
 * ## 依赖面刻意很窄
 *
 * `EmployeeModule`（工位会话派发 + 工作项状态机）、`AgentModule`（会话读取与中止）、
 * `UsersModule`（API Key 属主 → 人面主体）。**没有**新的队列、新的后台 worker：
 * 回调投递是 DB 账本 + 15s 内存扫描，不引入第二套调度引擎（ADR-050 红线）。
 *
 * `ApiKeysModule` 是 @Global，无需在此 imports。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      A2aTask,
      A2aTaskCallback,
      A2aCallbackDelivery,
      Employee,
      EmployeeVersion,
      EmployeeGrant,
      Capability,
    ]),
    EmployeeModule,
    AgentModule,
    UsersModule,
    SecretsCryptoModule,
  ],
  controllers: [
    A2aTaskController,
    A2aDiscoveryController,
    A2aCallbackController,
  ],
  providers: [
    A2aAuthGuard,
    A2aEmployeeAccessService,
    A2aCardService,
    A2aTaskService,
    A2aCallbackService,
  ],
})
export class A2aModule {}
