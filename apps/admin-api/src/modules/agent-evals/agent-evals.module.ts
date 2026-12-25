import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentEvalsController } from "./agent-evals.controller";
import { AgentEvalsService } from "./agent-evals.service";
import { EvalCandidatesController } from "./candidates/eval-candidates.controller";
import { EvalCandidatesService } from "./candidates/eval-candidates.service";
import { EvalCase } from "./entities/eval-case.entity";
import { EvalCandidate } from "./entities/eval-candidate.entity";
import { EvalCaseResult } from "./entities/eval-case-result.entity";
import { EvalDataset } from "./entities/eval-dataset.entity";
import { EvalRun } from "./entities/eval-run.entity";

/**
 * W7-4：数字员工评测集与回归运行独立模块。
 *
 * 依赖面：
 *  - `forFeature` 只注册本模块五张表（eval_datasets / eval_cases /
 *    eval_runs / eval_case_results / eval_candidates），不 import 其它业务模块；
 *  - 事务通过全局 `DataSource` 完成（TypeOrmModule 根模块提供）；
 *  - 审计走 `@Optional()` 注入：`AuditModule` 为 `@Global()`，裁剪装配未挂时
 *    service 内审计为 null，审计失败 fail-open 不阻断业务写。
 *
 * 由 lead 集成时在 `app.module.ts` 的 `imports` 接入本模块。
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      EvalDataset,
      EvalCase,
      EvalRun,
      EvalCaseResult,
      EvalCandidate,
    ]),
  ],
  controllers: [AgentEvalsController, EvalCandidatesController],
  providers: [AgentEvalsService, EvalCandidatesService],
  exports: [AgentEvalsService, EvalCandidatesService],
})
export class AgentEvalsModule {}
