import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";

import { AgentEvalsController } from "./agent-evals.controller";
import { AgentEvalsService } from "./agent-evals.service";
import { EvalCandidatesController } from "./candidates/eval-candidates.controller";
import { EvalCandidatesService } from "./candidates/eval-candidates.service";
import { EvalAutomationController } from "./eval-automation.controller";
import { EvalJudgeService } from "./eval-judge.service";
import { EvalScheduleService } from "./eval-schedule.service";
import { SessionEvalHarvesterService } from "./session-eval-harvester.service";
import { EvalAlert } from "./entities/eval-alert.entity";
import { EvalAlertRule } from "./entities/eval-alert-rule.entity";
import { EvalCase } from "./entities/eval-case.entity";
import { EvalCandidate } from "./entities/eval-candidate.entity";
import { EvalCaseResult } from "./entities/eval-case-result.entity";
import { EvalDataset } from "./entities/eval-dataset.entity";
import { EvalJudgeResult } from "./entities/eval-judge-result.entity";
import { EvalRun } from "./entities/eval-run.entity";
import { EvalSchedule } from "./entities/eval-schedule.entity";

/**
 * W7-4：数字员工评测集与回归运行独立模块。
 * W19（w19-llm-judge）：追加 LLM Judge 自动评分、定时调度与阈值告警四张表。
 *
 * 依赖面：
 *  - `forFeature` 只注册本模块九张表（eval_datasets / eval_cases /
 *    eval_runs / eval_case_results / eval_candidates / eval_judge_results /
 *    eval_schedules / eval_alert_rules / eval_alerts），不 import 其它业务模块；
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
      EvalJudgeResult,
      EvalSchedule,
      EvalAlertRule,
      EvalAlert,
    ]),
  ],
  controllers: [
    AgentEvalsController,
    EvalCandidatesController,
    EvalAutomationController,
  ],
  providers: [
    AgentEvalsService,
    EvalCandidatesService,
    EvalJudgeService,
    EvalScheduleService,
    SessionEvalHarvesterService,
  ],
  exports: [
    AgentEvalsService,
    EvalCandidatesService,
    EvalJudgeService,
    EvalScheduleService,
    SessionEvalHarvesterService,
  ],
})
export class AgentEvalsModule {}
