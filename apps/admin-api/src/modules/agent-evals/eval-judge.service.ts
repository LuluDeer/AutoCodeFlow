import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository, type FindOptionsWhere } from "typeorm";

import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { isUniqueViolation } from "../../common/utils/pg-unique-violation.util";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import { AgentEvalsError } from "./agent-evals.errors";
import { EvalAutomationError } from "./eval-automation.errors";
import { EvalAlert } from "./entities/eval-alert.entity";
import { EvalAlertRule } from "./entities/eval-alert-rule.entity";
import { EvalCaseResult } from "./entities/eval-case-result.entity";
import { EvalDataset } from "./entities/eval-dataset.entity";
import { EvalJudgeResult } from "./entities/eval-judge-result.entity";
import { EvalRun } from "./entities/eval-run.entity";
import type {
  CreateEvalAlertRuleDto,
  EvalAlertListDto,
  EvalAlertRuleListDto,
  EvalAlertRuleViewDto,
  EvalAlertViewDto,
  EvalJudgeResultViewDto,
  EvalJudgeRunResultDto,
  ListEvalAlertRulesQueryDto,
  ListEvalAlertsQueryDto,
  UpdateEvalAlertRuleDto,
} from "./dto/eval-automation.dto";

/** Nest 注入令牌：评测模型调用器（没有真实模型时可注入替身）。 */
export const EVAL_JUDGE_CALLER = Symbol("EVAL_JUDGE_CALLER");

/** LLM Judge 裁决来源固定值。 */
export const EVAL_JUDGE_SOURCE = "llm_judge" as const;

/** 传给评测模型调用器的单条输入（含评分标准快照与模型实际输出）。 */
export interface EvalJudgeCallerRequest {
  caseResultId: string;
  input: string;
  expectedOutput: string | null;
  rubric: string;
  actualOutput: string;
}

/** 评测模型调用器的返回：原始文本 + 可选模型名。 */
export interface EvalJudgeCallerResponse {
  content: string;
  model?: string | null;
}

/**
 * 可注入的评测模型调用器。
 *
 * 本仓没有内建真实模型客户端：默认不注入时 judgeCase 一律降级为
 * `passed: null`（不编造）。接入方通过 `EVAL_JUDGE_CALLER` 令牌提供实现，
 * 必须返回模型原始文本（由本服务解析 `{passed, reason, evidenceQuote}`）。
 */
export interface EvalJudgeCaller {
  judge(
    request: EvalJudgeCallerRequest,
  ): Promise<EvalJudgeCallerResponse | string>;
}

/** judgeCase 的结构化裁决（passed=null 表示无法判定，绝不默认 true/false）。 */
export interface EvalJudgeVerdict {
  passed: boolean | null;
  reason: string | null;
  evidenceQuote: string | null;
  judgeModel: string | null;
  source: typeof EVAL_JUDGE_SOURCE;
}

interface ParsedJudgeOutput {
  ok: boolean;
  passed: boolean | null;
  reason: string | null;
  evidenceQuote: string | null;
}

/** 解析失败时的固定降级文案（不是模型原话，也不含编造证据）。 */
const JUDGE_PARSE_FAILURE_REASON =
  "评测模型输出无法解析为 JSON，已降级为未判定";
const JUDGE_MISSING_RUBRIC_REASON = "缺少评分标准，无法判定";
const JUDGE_MISSING_OUTPUT_REASON = "缺少实际输出，无法判定";
const JUDGE_NO_CALLER_REASON = "未配置评测模型调用器，已降级为未判定";
const JUDGE_CALL_FAILED_REASON = "评测模型调用失败，已降级为未判定";

/**
 * 构造评测模型提示词：要求只输出 JSON 对象 `{passed, reason, evidenceQuote}`，
 * 且 evidenceQuote 必须是实际输出中的逐字引文（不得编造）。
 */
export function buildEvalJudgePrompt(req: EvalJudgeCallerRequest): string {
  return [
    "你是严格的评测裁判。请根据评分标准判断模型实际输出是否通过。",
    "只输出一个 JSON 对象，不要输出 Markdown 或解释。",
    '格式：{"passed": true|false, "reason": "判定理由", "evidenceQuote": "实际输出中的逐字引文"}',
    "若无法判断，passed 必须为 null，不得编造。",
    "",
    `评分标准：\n${req.rubric}`,
    `输入：\n${req.input}`,
    `期望输出（可为空）：\n${req.expectedOutput ?? ""}`,
    `实际输出：\n${req.actualOutput}`,
  ].join("\n");
}

/**
 * 解析模型原始文本为 `{passed, reason, evidenceQuote}`。
 *
 * 容错只做格式剥离（Markdown 代码块 / 前后杂文），不做语义猜测：
 * - `passed` 必须是 JSON boolean，否则整体判为解析失败（passed=null）；
 * - 解析失败时 reason / evidenceQuote 一律 null，绝不编造。
 */
export function parseEvalJudgeOutput(raw: unknown): ParsedJudgeOutput {
  const invalid: ParsedJudgeOutput = {
    ok: false,
    passed: null,
    reason: null,
    evidenceQuote: null,
  };
  if (typeof raw !== "string") return invalid;
  const text = raw.trim();
  if (!text) return invalid;

  const candidates: string[] = [text];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));

  for (const candidate of candidates) {
    let value: unknown;
    try {
      value = JSON.parse(candidate);
    } catch {
      continue;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const obj = value as Record<string, unknown>;
    if (typeof obj.passed !== "boolean") continue;
    return {
      ok: true,
      passed: obj.passed,
      reason: typeof obj.reason === "string" ? obj.reason : null,
      evidenceQuote:
        typeof obj.evidenceQuote === "string" ? obj.evidenceQuote : null,
    };
  }
  return invalid;
}

/**
 * LLM Judge 自动评分 + 阈值告警服务（Wave 19）。
 *
 * - `judgeCase(caseResult, rubric)`：调可注入 caller 拿原始文本，解析
 *   `{passed, reason, evidenceQuote}`；解析失败 / 无 caller 一律 passed=null。
 * - `judgeRun(runId)`：遍历 run 的 case results，写 `eval_judge_results`
 *   （caseResultId 唯一，重评覆盖）并回写 `eval_case_results` 的 passed 与
 *   settledAt；全部结算后重算 run 聚合（加权 passRate）并 complete。
 * - `evaluateAlerts(run)`：对每个 enabled 规则取最近 window 次已完成运行的
 *   通过率均值，严格低于 minPassRate 时写 `eval_alerts`；`(ruleId, runId)`
 *   唯一保证同一 run 只告警一次。
 */
@Injectable()
export class EvalJudgeService {
  private readonly logger = new Logger(EvalJudgeService.name);

  constructor(
    @InjectRepository(EvalDataset)
    private readonly datasets: Repository<EvalDataset>,
    @InjectRepository(EvalRun)
    private readonly runs: Repository<EvalRun>,
    @InjectRepository(EvalCaseResult)
    private readonly results: Repository<EvalCaseResult>,
    @InjectRepository(EvalJudgeResult)
    private readonly judgeResults: Repository<EvalJudgeResult>,
    @InjectRepository(EvalAlertRule)
    private readonly alertRules: Repository<EvalAlertRule>,
    @InjectRepository(EvalAlert)
    private readonly alerts: Repository<EvalAlert>,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    @Inject(EVAL_JUDGE_CALLER)
    private readonly caller: EvalJudgeCaller | null = null,
  ) {}

  // ── LLM Judge ─────────────────────────────────────────────────────────

  /**
   * 判定单条评测结果。无 caller / 无 rubric / 无 actualOutput 均返回
   * passed:null，不编造结论。
   */
  async judgeCase(
    caseResult: EvalCaseResult,
    rubric: string | null | undefined,
  ): Promise<EvalJudgeVerdict> {
    const rubricText = (rubric ?? caseResult.rubricSnapshot ?? "").trim();
    const actualOutput = (caseResult.actualOutput ?? "").trim();
    const base: EvalJudgeVerdict = {
      passed: null,
      reason: null,
      evidenceQuote: null,
      judgeModel: null,
      source: EVAL_JUDGE_SOURCE,
    };
    if (!rubricText) {
      return { ...base, reason: JUDGE_MISSING_RUBRIC_REASON };
    }
    if (!actualOutput) {
      return { ...base, reason: JUDGE_MISSING_OUTPUT_REASON };
    }
    if (!this.caller) {
      return { ...base, reason: JUDGE_NO_CALLER_REASON };
    }

    const request: EvalJudgeCallerRequest = {
      caseResultId: caseResult.id,
      input: caseResult.inputSnapshot,
      expectedOutput: caseResult.expectedSnapshot ?? null,
      rubric: rubricText,
      actualOutput: caseResult.actualOutput ?? "",
    };
    let response: EvalJudgeCallerResponse | string;
    try {
      response = await this.caller.judge(request);
    } catch (err: unknown) {
      this.logger.warn(
        `eval judge caller failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { ...base, reason: JUDGE_CALL_FAILED_REASON };
    }
    const content =
      typeof response === "string" ? response : (response?.content ?? "");
    const judgeModel =
      typeof response === "string" ? null : (response?.model ?? null);
    const parsed = parseEvalJudgeOutput(content);
    if (!parsed.ok) {
      return {
        ...base,
        judgeModel,
        reason: JUDGE_PARSE_FAILURE_REASON,
      };
    }
    return {
      passed: parsed.passed,
      reason: parsed.reason,
      evidenceQuote: parsed.evidenceQuote,
      judgeModel,
      source: EVAL_JUDGE_SOURCE,
    };
  }

  /** 带权限校验的 judgeRun 入口（controller 用）。 */
  async judgeRunForUser(
    user: AuthUser,
    runId: string,
  ): Promise<EvalJudgeRunResultDto> {
    const { run, dataset } = await this.loadVisibleRun(user, runId);
    if (!this.canManageDataset(user, dataset)) {
      throw new AgentEvalsError("AGENT_EVAL_FORBIDDEN");
    }
    const result = await this.judgeRun(runId);
    await this.writeAudit(user, "agent_eval.judge_run", run.id, {
      runId: run.id,
      total: result.total,
      judged: result.judged,
      passed: result.passed,
      failed: result.failed,
      undetermined: result.undetermined,
    });
    return result;
  }

  /**
   * 遍历某次运行的全部 case results，写 eval_judge_results 并回写
   * eval_case_results.passed / settledAt，重算运行聚合。
   */
  async judgeRun(runId: string): Promise<EvalJudgeRunResultDto> {
    const run = await this.runs.findOne({ where: { id: runId } });
    if (!run) throw new AgentEvalsError("AGENT_EVAL_RUN_NOT_FOUND");
    if (run.status === "cancelled") {
      throw new EvalAutomationError("EVAL_AUTOMATION_RUN_NOT_JUDGEABLE", {
        status: run.status,
      });
    }

    const rows = await this.results.find({
      where: { runId: run.id },
      order: { createdAt: "ASC", id: "ASC" },
    });
    const now = new Date();
    const views: EvalJudgeResultViewDto[] = [];

    for (const row of rows) {
      const verdict = await this.judgeCase(row, row.rubricSnapshot ?? null);
      const existing = await this.judgeResults.findOne({
        where: { caseResultId: row.id },
      });
      const record: Partial<EvalJudgeResult> = {
        datasetId: run.datasetId,
        runId: run.id,
        caseResultId: row.id,
        passed: verdict.passed,
        reason: verdict.reason,
        evidenceQuote: verdict.evidenceQuote,
        judgeModel: verdict.judgeModel,
        source: EVAL_JUDGE_SOURCE,
      };
      let saved: EvalJudgeResult;
      if (existing) {
        // adr-026-exempt: 按主键覆盖同一评分行，先读后写的幂等判分，无状态机并发
        await this.judgeResults.update({ id: existing.id }, record);
        saved = { ...existing, ...record } as EvalJudgeResult;
      } else {
        saved = this.judgeResults.create({
          ...record,
          id: randomUUID(),
          createdAt: now,
        } as EvalJudgeResult);
        await this.judgeResults.insert(saved);
      }
      views.push(this.toJudgeResultView(saved));

      if (verdict.passed !== null) {
        await this.results.update(
          { id: row.id, runId: run.id },
          {
            passed: verdict.passed,
            settledAt: now,
            note: verdict.reason ? verdict.reason.slice(0, 500) : null,
            updatedAt: now,
          },
        );
      }
    }

    const allAfter = await this.results.find({ where: { runId: run.id } });
    const aggregate = this.aggregateResults(allAfter);
    const complete =
      allAfter.length > 0 && aggregate.settledCases === allAfter.length;
    const patch: Partial<EvalRun> = {
      settledCases: aggregate.settledCases,
      passedCases: aggregate.passedCases,
      failedCases: aggregate.failedCases,
      passRate: aggregate.passRate,
      updatedAt: now,
    };
    if (complete && run.status === "running") {
      patch.status = "completed";
      patch.completedAt = now;
    }
    // adr-026-exempt: 本次运行刚完成判分后的收尾写，按主键只更新本流程持有的行
    await this.runs.update({ id: run.id }, patch);
    const refreshed = (await this.runs.findOne({ where: { id: run.id } })) ?? {
      ...run,
      ...patch,
    };
    if (refreshed.status === "completed") {
      await this.evaluateAlerts(refreshed);
    }
    return this.buildJudgeRunResult(refreshed.id, views);
  }

  // ── 阈值告警 ──────────────────────────────────────────────────────────

  /**
   * 对一次已完成运行评估全部 enabled 告警规则：
   * 取该评测集最近 `rule.window` 次已完成运行的 passRate 均值作为窗口通过率，
   * 严格低于 `rule.minPassRate` 时写一条 `eval_alerts`。
   * `(ruleId, runId)` 唯一 + 先查重，重复调用只告警一次。
   */
  async evaluateAlerts(run: EvalRun): Promise<EvalAlert[]> {
    const rules = await this.alertRules.find({
      where: { datasetId: run.datasetId, enabled: true },
    });
    const created: EvalAlert[] = [];
    for (const rule of rules) {
      const window = Math.max(1, Math.trunc(Number(rule.window) || 1));
      const recent = await this.runs.find({
        where: { datasetId: run.datasetId, status: "completed" },
        order: { completedAt: "DESC", createdAt: "DESC", id: "DESC" },
        take: window,
      });
      let windowRows = recent.slice(0, window);
      if (!windowRows.some((item) => item.id === run.id)) {
        windowRows = [run, ...windowRows].slice(0, window);
      }
      const rates = windowRows
        .map((item) => this.toNumberOrNull(item.passRate))
        .filter((value): value is number => value !== null);
      if (rates.length === 0) continue;
      const windowPassRate =
        Math.round(
          (rates.reduce((sum, value) => sum + value, 0) / rates.length) * 100,
        ) / 100;
      const threshold = Number(rule.minPassRate);
      if (!(windowPassRate < threshold)) continue;

      const existing = await this.alerts.findOne({
        where: { ruleId: rule.id, runId: run.id },
      });
      if (existing) continue;

      const alert = this.alerts.create({
        id: randomUUID(),
        ruleId: rule.id,
        runId: run.id,
        passRate: windowPassRate,
        message: `最近 ${window} 次运行通过率 ${windowPassRate.toFixed(2)}% 低于阈值 ${threshold.toFixed(2)}%`,
        createdAt: new Date(),
        notified: false,
      });
      try {
        await this.alerts.insert(alert);
        created.push(alert);
      } catch (err: unknown) {
        if (!isUniqueViolation(err)) throw err;
      }
    }
    return created;
  }

  // ── 告警规则 CRUD / 告警读面 ──────────────────────────────────────────

  async listAlertRules(
    user: AuthUser,
    query: ListEvalAlertRulesQueryDto,
  ): Promise<EvalAlertRuleListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const visible = await this.visibleDatasetIds(user);
    if (query.datasetId) {
      await this.loadVisibleDataset(user, query.datasetId);
      visible.splice(0, visible.length, query.datasetId);
    }
    if (visible.length === 0) {
      return { items: [], total: 0, page, pageSize, totalPages: 0 };
    }
    const where: FindOptionsWhere<EvalAlertRule> = {
      datasetId: In(visible),
    };
    const [rows, total] = await this.alertRules.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return {
      items: rows.map((row) => this.toAlertRuleView(row)),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async createAlertRule(
    user: AuthUser,
    dto: CreateEvalAlertRuleDto,
  ): Promise<EvalAlertRuleViewDto> {
    const dataset = await this.loadVisibleDataset(user, dto.datasetId);
    this.assertManageable(user, dataset);
    const now = new Date();
    const row = this.alertRules.create({
      id: randomUUID(),
      datasetId: dataset.id,
      minPassRate: Math.round(Number(dto.minPassRate) * 100) / 100,
      window: dto.window ?? 1,
      enabled: dto.enabled ?? true,
      createdAt: now,
      updatedAt: now,
    });
    await this.alertRules.insert(row);
    await this.writeAudit(user, "agent_eval.alert_rule_create", row.id, {
      datasetId: dataset.id,
      minPassRate: row.minPassRate,
      window: row.window,
      enabled: row.enabled,
    });
    return this.toAlertRuleView(row);
  }

  async updateAlertRule(
    user: AuthUser,
    id: string,
    dto: UpdateEvalAlertRuleDto,
  ): Promise<EvalAlertRuleViewDto> {
    const row = await this.alertRules.findOne({ where: { id } });
    if (!row) {
      throw new EvalAutomationError("EVAL_AUTOMATION_ALERT_RULE_NOT_FOUND");
    }
    const dataset = await this.loadVisibleDataset(user, row.datasetId);
    this.assertManageable(user, dataset);
    const patch: Partial<EvalAlertRule> = {};
    if (dto.minPassRate !== undefined) {
      patch.minPassRate = Math.round(Number(dto.minPassRate) * 100) / 100;
    }
    if (dto.window !== undefined) patch.window = dto.window;
    if (dto.enabled !== undefined) patch.enabled = dto.enabled;
    if (Object.keys(patch).length > 0) {
      patch.updatedAt = new Date();
      // adr-026-exempt: 规则更新刚通过 requireRule 读出的同一行，按主键幂等
      await this.alertRules.update({ id: row.id }, patch);
    }
    const updated = (await this.alertRules.findOne({
      where: { id: row.id },
    })) ?? {
      ...row,
      ...patch,
    };
    await this.writeAudit(user, "agent_eval.alert_rule_update", updated.id, {
      datasetId: updated.datasetId,
      fields: Object.keys(dto),
    });
    return this.toAlertRuleView(updated);
  }

  async listAlerts(
    user: AuthUser,
    query: ListEvalAlertsQueryDto,
  ): Promise<EvalAlertListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const visibleDatasetIds = await this.visibleDatasetIds(user);
    const ruleRows = await this.alertRules.find({
      where:
        visibleDatasetIds.length === 0
          ? { id: In([]) }
          : { datasetId: In(visibleDatasetIds) },
    });
    let ruleIds = ruleRows.map((row) => row.id);
    if (query.ruleId) {
      ruleIds = ruleIds.filter((id) => id === query.ruleId);
    }
    if (ruleIds.length === 0) {
      return { items: [], total: 0, page, pageSize, totalPages: 0 };
    }
    const where: FindOptionsWhere<EvalAlert> = { ruleId: In(ruleIds) };
    if (query.runId) where.runId = query.runId;
    const [rows, total] = await this.alerts.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return {
      items: rows.map((row) => this.toAlertView(row)),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  // ── 内部：权限、聚合与视图 ────────────────────────────────────────────

  private isAdmin(user: AuthUser): boolean {
    return user.role === UserRole.ADMIN;
  }

  private canViewDataset(user: AuthUser, dataset: EvalDataset): boolean {
    if (this.isAdmin(user)) return true;
    if (dataset.scope === "team") return true;
    return dataset.createdByUserId === String(user.id);
  }

  private canManageDataset(user: AuthUser, dataset: EvalDataset): boolean {
    return this.isAdmin(user) || dataset.createdByUserId === String(user.id);
  }

  private assertManageable(user: AuthUser, dataset: EvalDataset): void {
    if (!this.canManageDataset(user, dataset)) {
      throw new AgentEvalsError("AGENT_EVAL_FORBIDDEN");
    }
  }

  private async loadVisibleDataset(
    user: AuthUser,
    id: string,
  ): Promise<EvalDataset> {
    const row = await this.datasets.findOne({ where: { id } });
    if (!row || !this.canViewDataset(user, row)) {
      throw new AgentEvalsError("AGENT_EVAL_DATASET_NOT_FOUND");
    }
    return row;
  }

  private async loadVisibleRun(
    user: AuthUser,
    runId: string,
  ): Promise<{ run: EvalRun; dataset: EvalDataset }> {
    const run = await this.runs.findOne({ where: { id: runId } });
    if (!run) throw new AgentEvalsError("AGENT_EVAL_RUN_NOT_FOUND");
    const dataset = await this.datasets.findOne({
      where: { id: run.datasetId },
    });
    if (!dataset || !this.canViewDataset(user, dataset)) {
      throw new AgentEvalsError("AGENT_EVAL_RUN_NOT_FOUND");
    }
    return { run, dataset };
  }

  /** 当前用户可见的评测集 id 列表（ADMIN 返回全部可见）。 */
  private async visibleDatasetIds(user: AuthUser): Promise<string[]> {
    if (this.isAdmin(user)) {
      const all = await this.datasets.find({});
      return all.map((row) => row.id);
    }
    const rows = await this.datasets.find({
      where: [{ scope: "team" }, { createdByUserId: String(user.id) }],
    });
    return rows.map((row) => row.id);
  }

  private toNumberOrNull(raw: unknown): number | null {
    if (raw === null || raw === undefined) return null;
    const value = typeof raw === "number" ? raw : Number(raw);
    return Number.isFinite(value) ? value : null;
  }

  private aggregateResults(rows: EvalCaseResult[]): {
    settledCases: number;
    passedCases: number;
    failedCases: number;
    passRate: number | null;
  } {
    let settledCases = 0;
    let passedCases = 0;
    let failedCases = 0;
    let settledWeight = 0;
    let passedWeight = 0;
    for (const row of rows) {
      if (row.passed === null || row.passed === undefined) continue;
      settledCases += 1;
      settledWeight += row.weight;
      if (row.passed) {
        passedCases += 1;
        passedWeight += row.weight;
      } else {
        failedCases += 1;
      }
    }
    const passRate =
      settledWeight > 0
        ? Math.round((passedWeight / settledWeight) * 10000) / 100
        : null;
    return { settledCases, passedCases, failedCases, passRate };
  }

  private buildJudgeRunResult(
    runId: string,
    results: EvalJudgeResultViewDto[],
  ): EvalJudgeRunResultDto {
    const judged = results.filter((item) => item.passed !== null).length;
    const passed = results.filter((item) => item.passed === true).length;
    const failed = results.filter((item) => item.passed === false).length;
    return {
      runId,
      total: results.length,
      judged,
      passed,
      failed,
      undetermined: results.length - judged,
      results,
    };
  }

  private toJudgeResultView(row: EvalJudgeResult): EvalJudgeResultViewDto {
    return {
      id: row.id,
      datasetId: row.datasetId,
      runId: row.runId,
      caseResultId: row.caseResultId,
      passed: row.passed ?? null,
      reason: row.reason ?? null,
      evidenceQuote: row.evidenceQuote ?? null,
      judgeModel: row.judgeModel ?? null,
      source: row.source,
      createdAt: row.createdAt,
    };
  }

  private toAlertRuleView(row: EvalAlertRule): EvalAlertRuleViewDto {
    return {
      id: row.id,
      datasetId: row.datasetId,
      minPassRate: Number(row.minPassRate),
      window: row.window,
      enabled: row.enabled,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toAlertView(row: EvalAlert): EvalAlertViewDto {
    return {
      id: row.id,
      ruleId: row.ruleId,
      runId: row.runId,
      passRate: Number(row.passRate),
      message: row.message,
      createdAt: row.createdAt,
      notified: row.notified,
    };
  }

  private async writeAudit(
    user: AuthUser,
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "agent_eval",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(`audit ${action} failed (fail-open): ${String(err)}`);
    }
  }
}
