import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { EmployeeWorkSchedule } from "./entities/employee-work-schedule.entity";
import { EmployeeWorkScheduleController } from "./work-schedule.controller";
import { EmployeeWorkScheduleService } from "./work-schedule.service";

/**
 * Wave 21（w21-work-schedule）：数字员工工作时段窗模块。
 *
 * 只注册本切片新表；不 import EmployeeModule（不需要）。
 * 本文件不改 app.module.ts —— 由 lead 在集成时把本模块加入 imports。
 */
@Module({
  imports: [TypeOrmModule.forFeature([EmployeeWorkSchedule])],
  controllers: [EmployeeWorkScheduleController],
  providers: [EmployeeWorkScheduleService],
  exports: [EmployeeWorkScheduleService],
})
export class EmployeeWorkScheduleModule {}
