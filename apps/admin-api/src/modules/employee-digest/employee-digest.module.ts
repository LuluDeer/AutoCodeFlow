import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { Employee } from "../employee/entities/employee.entity";
import { EmployeeGrant } from "../employee/entities/employee-grant.entity";
import { SchedulerModule } from "../scheduler/scheduler.module";
import { EmployeeDigest } from "./entities/employee-digest.entity";
import { EmployeeDigestSubscription } from "./entities/employee-digest-subscription.entity";
import { EmployeeDigestService } from "./employee-digest.service";
import { EmployeeDigestController } from "./employee-digest.controller";

/**
 * 员工周期汇总（R40-W2）独立模块。
 *
 * 依赖面刻意很窄：
 *  · 不修改既有 `employee.module.ts`；`Employee` / `EmployeeGrant` 仅以只读实体
 *    注册用于存在性核对与授权谓词，不改这两个实体文件；
 *  · `SchedulerModule` 复用其 leader 门禁状态（不重复 `ScheduleModule.forRoot()`）；
 *  · `NotificationService` 经 `ModuleRef` 惰性解析，本模块不 import NotificationModule，
 *    避免模块环依赖；
 *  · 汇总只聚合既有 `work_item` / `employee_proactive_report` 事实，不新建统计原始表。
 *
 * 由 lead 集成时在 `app.module.ts` 接线 `imports: [EmployeeDigestModule]`。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      EmployeeDigest,
      EmployeeDigestSubscription,
      Employee,
      EmployeeGrant,
    ]),
    SchedulerModule,
  ],
  controllers: [EmployeeDigestController],
  providers: [EmployeeDigestService],
  exports: [EmployeeDigestService],
})
export class EmployeeDigestModule {}
