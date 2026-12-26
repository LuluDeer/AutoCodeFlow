import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { EmployeeModule } from "../employee/employee.module";
import { SopModule } from "../sop/sop.module";
import { EmployeeEvolutionProposal } from "./entities/employee-evolution-proposal.entity";
import { EmployeeReflectionState } from "./entities/employee-reflection-state.entity";
import { EmployeeEvolutionController } from "./employee-evolution.controller";
import { EmployeeEvolutionService } from "./employee-evolution.service";

/**
 * 数字员工受控自进化与显著性反思模块。
 *
 * 依赖单向无环：
 * - `EmployeeModule` 提供 `EmployeeVersionService`（用于批准时暂存草稿版本）；
 * - `SopModule` 提供 `SopService`（用于 `graduate_to_sop` 批准时暂存 SOP 草稿）；
 * - `AuditModule` 为 `@Global()`，`AuditService` 以 `@Optional()` 注入。
 *
 * 集成时由主控在 `app.module.ts` 的 `imports` 中加入 `EmployeeEvolutionModule`。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      EmployeeEvolutionProposal,
      EmployeeReflectionState,
    ]),
    EmployeeModule,
    SopModule,
  ],
  controllers: [EmployeeEvolutionController],
  providers: [EmployeeEvolutionService],
  exports: [EmployeeEvolutionService],
})
export class EmployeeEvolutionModule {}
