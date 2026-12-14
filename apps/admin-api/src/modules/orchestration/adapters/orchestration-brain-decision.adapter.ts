import { Injectable, Logger } from "@nestjs/common";
import { DataSource } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { BrainDecisionService } from "../../employee/decision/brain-decision.service";
import {
  DECISION_SLA_MS,
  EmployeeDecisionService,
} from "../../employee/decision/employee-decision.service";
import type { EmployeeDecisionResponseDto } from "../../employee/decision/dto/employee-decision.dto";
import {
  EmployeeDecision,
  type EmployeeDecisionOption,
  type EmployeeDecisionPayload,
} from "../../employee/entities/employee-decision.entity";
import type {
  OrchestrationBrainDecision,
  OrchestrationBrainDecisionInput,
  OrchestrationBrainDecisionPort,
} from "../join/dto/join.dto";

/**
 * P4-B · brain join 的裁决适配器。
 *
 * 只做「编排输入 → 一条 employee_decision 行 → 既有 BrainDecisionService」的
 * 契约搬运：红档判定、置信阈值、AI JSON 校验、needsHuman 收敛全部由既有引擎
 * 负责，本文件不复制任何一条裁决判据。
 *
 * 失败语义：一切分类失败（缺员工上下文、入参畸形、DB/AI 异常）返回 null，
 * 由 join 侧 `ORCH_BRAIN_DECISION_REQUIRED` 走 409 fail-closed；不抛未分类异常。
 */

const SELECT_NODE_RUN_SQL = `
  SELECT "id","run_id","node_id","assigned_employee_id","assigned_clone_id","input_snapshot"
    FROM "orchestration_node_run" WHERE "id" = $1::uuid
`;
const SELECT_BINDING_SQL = `
  SELECT "employee_id","clone_id" FROM "employee_node" WHERE "node_id" = $1::uuid LIMIT 1
`;

/** options 条数上限（join 传入的 branchResults.length + "none"）。 */
const MAX_OPTIONS = 32;
/** option key 列宽（chosen varchar(128) 同一口径）。 */
const MAX_OPTION_KEY = 128;
/** evidence 条数/单条字符上限：只承载分支键名级事实。 */
const MAX_EVIDENCE = 8;
const MAX_EVIDENCE_CHARS = 256;
const MAX_QUESTION = 4000;
/** policy_version 列宽（employee_decision.policy_version varchar(64)）。 */
const MAX_POLICY_VERSION = 64;

interface NodeRunRow {
  id: string;
  run_id: string;
  node_id: string;
  assigned_employee_id: string | null;
  assigned_clone_id: string | null;
  input_snapshot: Record<string, unknown> | null;
}

interface BindingRow {
  employee_id: string | null;
  clone_id: string | null;
}

interface EmployeeContext {
  employeeId: string;
  cloneId: string | null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** pg / TypeORM 两种返回形状（裸数组与 [rows, affected]）统一取首行。 */
function firstRow<T>(value: unknown): T | null {
  if (!Array.isArray(value)) return null;
  const rows = Array.isArray(value[0]) ? (value[0] as unknown[]) : value;
  const row = rows[0];
  return row && typeof row === "object" ? (row as T) : null;
}

function firstUuid(values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value !== "string") continue;
    const text = value.trim();
    if (isUuidShape(text)) return text;
  }
  return null;
}

function clampedText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text ? text.slice(0, max) : null;
}

/**
 * join 给的 options 是分支 nodeRunId 列表（通常再带一个 "none"）。
 * 至少 2 项（employee_decision 的 options 契约）才可建行；去重并按上限截断。
 */
function buildOptions(raw: unknown): EmployeeDecisionOption[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const options: EmployeeDecisionOption[] = [];
  for (const item of raw) {
    const key = clampedText(item, MAX_OPTION_KEY);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    options.push({
      key,
      label: `候选分支 ${key}`.slice(0, 200),
      impact: key === "none" ? "不采用任何分支结果" : "采用该分支结果",
    });
    if (options.length >= MAX_OPTIONS) break;
  }
  return options.length >= 2 ? options : null;
}

/**
 * evidence 只记「分支键名 + 状态 + 预算」这类脱敏事实，
 * 绝不把 branchResults[].result 原文串进裁决上下文。
 */
function buildEvidence(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const evidence: string[] = [];
  for (const item of raw) {
    if (!isObject(item)) continue;
    const nodeRunId =
      typeof item.nodeRunId === "string" ? item.nodeRunId : "unknown";
    const state = typeof item.state === "string" ? item.state : "unknown";
    const budget = typeof item.budgetRu === "string" ? `:${item.budgetRu}` : "";
    evidence.push(
      `branch:${nodeRunId}:${state}${budget}`.slice(0, MAX_EVIDENCE_CHARS),
    );
    if (evidence.length >= MAX_EVIDENCE) break;
  }
  return evidence;
}

function buildQuestion(
  input: OrchestrationBrainDecisionInput,
  options: EmployeeDecisionOption[],
): string {
  const keys = options.map((option) => option.key).join(",");
  return `orchestration brain join ${input.nodeRunId}（run ${input.runId}，policy=${
    input.policyVersion ?? "none"
  }）：在 [${keys}] 中裁决采用哪个分支`.slice(0, MAX_QUESTION);
}

/** 裁决结果 → join 端口出参；needsHuman 时不回报 chosen/decidedBy。 */
function mapDecision(
  result: EmployeeDecisionResponseDto | null | undefined,
  input: OrchestrationBrainDecisionInput,
): OrchestrationBrainDecision | null {
  if (!result || typeof result.id !== "string" || !result.id) return null;
  const needsHuman = Boolean(result.needsHuman);
  return {
    decisionId: result.id,
    chosen: needsHuman ? null : (result.chosen ?? null),
    rationale: result.rationale ?? null,
    decidedBy: needsHuman ? null : (result.decidedBy ?? null),
    policyVersion:
      result.policyVersion ?? (input.policyVersion as string | null) ?? null,
    brainVersion: null,
    needsHuman,
    slaAt: result.slaAt ?? null,
  };
}

@Injectable()
export class OrchestrationBrainDecisionAdapter implements OrchestrationBrainDecisionPort {
  private readonly logger = new Logger(OrchestrationBrainDecisionAdapter.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly decisions: EmployeeDecisionService,
    private readonly brain: BrainDecisionService,
  ) {}

  async decide(
    input: OrchestrationBrainDecisionInput,
  ): Promise<OrchestrationBrainDecision | null> {
    try {
      if (
        !input ||
        typeof input !== "object" ||
        !isUuidShape(input.nodeRunId) ||
        !clampedText(input.runId, 64)
      ) {
        return null;
      }
      const context = await this.resolveContext(input);
      if (!context) {
        this.logger.warn(
          `brain join ${input.nodeRunId}: 缺员工上下文，fail-closed`,
        );
        return null;
      }
      const options = buildOptions(input.options);
      if (!options) return null;

      const evidence = buildEvidence(input.branchResults);
      const payload: EmployeeDecisionOption[] | EmployeeDecisionPayload =
        evidence.length > 0 ? { v: 1, options, evidence } : options;
      const repository = this.dataSource.getRepository(EmployeeDecision);
      const saved = await repository.save(
        repository.create({
          employeeId: context.employeeId,
          cloneId: context.cloneId,
          threadId: null,
          kind: "strategy",
          // subjectType 固定为 "decision"：既有 isRedTier 的 decision / decision.*
          // 规则一定覆盖本行，adapter 不给自己留红档豁免口子。
          subjectType: "decision",
          subjectId: input.nodeRunId.slice(0, 128),
          question: buildQuestion(input, options),
          options: payload,
          chosen: null,
          rationale: null,
          policyVersion: clampedText(input.policyVersion, MAX_POLICY_VERSION),
          status: "proposed",
          decidedBy: null,
          needsHuman: false,
          slaAt: new Date(Date.now() + DECISION_SLA_MS),
          decidedAt: null,
        }),
      );

      const decided = await this.brain.decide(saved.id);
      const mapped = mapDecision(decided, input);
      if (!mapped) {
        this.logger.warn(
          `brain join ${input.nodeRunId}: 裁决结果不可映射，fail-closed`,
        );
      }
      return mapped;
    } catch (err: unknown) {
      this.logger.warn(
        `brain join adapter fail-closed (nodeRunId=${String(
          (input as { nodeRunId?: unknown } | null)?.nodeRunId ?? "?",
        )}): ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /**
   * 员工上下文来源（按可信度降序）：编排侧显式传入的 context →
   * node_run 的 assigned_employee_id/assigned_clone_id → input_snapshot →
   * 节点绑定 employee_node。全部缺失 ⇒ null（join 409）。
   */
  private async resolveContext(
    input: OrchestrationBrainDecisionInput,
  ): Promise<EmployeeContext | null> {
    const run = firstRow<NodeRunRow>(
      await this.dataSource.query(SELECT_NODE_RUN_SQL, [input.nodeRunId]),
    );
    if (!run || run.run_id !== input.runId) return null;

    const rawContext = (
      input as OrchestrationBrainDecisionInput & {
        context?: unknown;
      }
    ).context;
    const context = isObject(rawContext) ? rawContext : null;
    const snapshot = isObject(run.input_snapshot) ? run.input_snapshot : null;
    const binding = isUuidShape(run.node_id)
      ? firstRow<BindingRow>(
          await this.dataSource.query(SELECT_BINDING_SQL, [run.node_id]),
        )
      : null;

    const employeeId = firstUuid([
      context?.employeeId,
      run.assigned_employee_id,
      snapshot?.employeeId,
      binding?.employee_id,
    ]);
    if (!employeeId) return null;
    const cloneId = firstUuid([
      context?.cloneId,
      run.assigned_clone_id,
      snapshot?.cloneId,
      binding?.clone_id,
    ]);
    return { employeeId, cloneId };
  }
}
