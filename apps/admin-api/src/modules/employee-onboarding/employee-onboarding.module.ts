import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AiModule } from "../ai/ai.module";
import { Capability } from "../capability/entities/capability.entity";
import { EmployeeModule } from "../employee/employee.module";
import { EmployeeOnboardingController } from "./employee-onboarding.controller";
import { EmployeeOnboardingService } from "./employee-onboarding.service";

/**
 * Wave 63 · 一句话雇员工模块（合同 docs/plan/digital-employee-closeloop-v1.md §3）。
 *
 * 依赖面：Capability 仓储（候选/存在性校验）、EmployeeModule（导出 EmployeeService /
 * EmployeeVersionService）、AiModule（AiService 在服务里 @Optional，缺席走启发式）；
 * AuditService 来自 @Global AuditModule。无状态草稿令牌，无新表、无迁移。
 * 由 lead 在 app.module.ts 登记 EmployeeOnboardingModule。
 */
@Module({
  imports: [TypeOrmModule.forFeature([Capability]), EmployeeModule, AiModule],
  controllers: [EmployeeOnboardingController],
  providers: [EmployeeOnboardingService],
  exports: [EmployeeOnboardingService],
})
export class EmployeeOnboardingModule {}
