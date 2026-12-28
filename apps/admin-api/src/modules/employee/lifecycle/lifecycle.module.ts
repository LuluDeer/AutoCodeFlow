import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AuditModule } from "../../audit/audit.module";
import { Employee } from "../entities/employee.entity";
import { EmployeeAppointmentController } from "./employee-appointment.controller";
import { EmployeeAppointmentService } from "./employee-appointment.service";
import { EmployeeAppointment } from "./entities/employee-appointment.entity";

/**
 * W43-A：员工人事生命周期模块（任免/异动时间线 + 复职）。
 *
 * 独立成模块与 SessionArchiveModule 同款：避免与并行切片抢改 employee.module.ts；
 * 跨域读依赖（触发器 / 章程 / 授权 / 委派）经 DataSource.getRepository 现取，
 * 不在本模块 forFeature 注册。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Employee, EmployeeAppointment]),
    AuditModule,
  ],
  controllers: [EmployeeAppointmentController],
  providers: [EmployeeAppointmentService],
  exports: [EmployeeAppointmentService],
})
export class EmployeeLifecycleModule {}
