import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { EmployeeModule } from "../employee/employee.module";
import { OncallModule } from "../oncall/oncall.module";
import { EmployeeDutyCharter } from "./entities/employee-duty-charter.entity";
import { EmployeeDutyRun } from "./entities/employee-duty-run.entity";
import { EmployeeDutyController } from "./employee-duty.controller";
import { EmployeeDutyRunnerService } from "./employee-duty-runner.service";
import { EmployeeDutyService } from "./employee-duty.service";

/**
 * W4-7：值守职责 charter 规则 + 巡检账本模块。
 *
 * 依赖单向：
 * - `EmployeeModule` 提供 `WorkItemService`（建单动作）；
 * - `OncallModule` 提供 `OncallService`（通知接收人回落解析）；
 * - `UserNotificationModule` / `AuditModule` 为 @Global，按需 `@Optional()` 注入，
 *   缺席时降级为只落账本，不阻断主链。
 *
 * 集成时由 lead 在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([EmployeeDutyCharter, EmployeeDutyRun]),
    EmployeeModule,
    OncallModule,
  ],
  controllers: [EmployeeDutyController],
  providers: [EmployeeDutyService, EmployeeDutyRunnerService],
  exports: [EmployeeDutyService, EmployeeDutyRunnerService],
})
export class EmployeeDutyModule {}
