/**
 * 计划卡逐步骤勾选审批、权限范围收紧与实时步骤进度流转纯引擎（零 DB 迁移）。
 *
 * 复用 `agent_plan_cards."steps"` JSONB 列承载规范化后的步骤条目，兼容既有仅含
 * `{ title, detail }` 的历史提案行：
 *  - 为缺失 `id` 的步骤分配确定性编号（`step-1`、`step-2`…）并保证同卡唯一；
 *  - 校验逐步骤勾选决定（未知 stepId 400、重复 stepId 400、零批准 400）；
 *  - 对用户修订的 `editedDetail` 与进度 `note` 统一经全仓 `sanitizeSecrets` 脱敏并限长；
 *  - 计算 `tightenedAllowedTools`：移除**仅**被 `skipped` 步骤引用的工具，不放宽原提案范围；
 *  - 生成确定性 SHA-256 `approvedStepsDigest` 与显式禁止跳过步骤的系统约束指令。
 */
import { createHash } from "node:crypto";

import { AppError } from "../../../common/errors/app-error";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";

export const PLAN_STEP_STATUSES = [
  "proposed",
  "approved",
  "skipped",
  "in_progress",
  "completed",
  "failed",
] as const;
export type PlanChecklistStepStatus = (typeof PLAN_STEP_STATUSES)[number];

export const PLAN_STEP_RISK_TIERS = ["read", "write", "high_risk"] as const;
export type PlanStepRiskTier = (typeof PLAN_STEP_RISK_TIERS)[number];

export const PLAN_STEP_DECISIONS = ["approve", "skip"] as const;
export type PlanStepDecisionAction = (typeof PLAN_STEP_DECISIONS)[number];

export const PLAN_STEP_PROGRESS_STATUSES = [
  "in_progress",
  "completed",
  "failed",
] as const;
export type PlanStepProgressStatus =
  (typeof PLAN_STEP_PROGRESS_STATUSES)[number];

export const MAX_STEP_DETAIL_LENGTH = 2000;
export const MAX_STEP_NOTE_LENGTH = 1000;
export const MAX_STEP_DECISIONS = 200;
export const MAX_STEP_ID_LENGTH = 128;

const PLAN_STEP_STATUS_SET: ReadonlySet<string> = new Set(PLAN_STEP_STATUSES);
const PLAN_STEP_RISK_TIER_SET: ReadonlySet<string> = new Set(
  PLAN_STEP_RISK_TIERS,
);
const PLAN_STEP_DECISION_SET: ReadonlySet<string> = new Set(
  PLAN_STEP_DECISIONS,
);
const PLAN_STEP_PROGRESS_STATUS_SET: ReadonlySet<string> = new Set(
  PLAN_STEP_PROGRESS_STATUSES,
);

const EXECUTABLE_APPROVED_STATUSES: ReadonlySet<PlanChecklistStepStatus> =
  new Set(["approved", "in_progress", "completed", "failed"]);

const STARTED_PROGRESS_STATUSES: ReadonlySet<PlanChecklistStepStatus> = new Set(
  ["in_progress", "completed", "failed"],
);

/** 规范化后的计划检查清单步骤（与既有 `AgentPlanStep` 结构兼容）。 */
export interface PlanChecklistStep {
  id: string;
  title: string;
  detail: string;
  status: PlanChecklistStepStatus;
  requiredTools?: string[];
  riskTier?: PlanStepRiskTier;
  editedByUser?: boolean;
  note?: string;
  updatedAt?: string;
}

/** 单条逐步骤审批决策输入。 */
export interface PlanStepDecisionInput {
  stepId: string;
  decision: PlanStepDecisionAction;
  editedDetail?: string;
}

/** 检查清单计数聚合。 */
export interface StepChecklistCounts {
  totalSteps: number;
  approvedCount: number;
  skippedCount: number;
  completedCount: number;
  failedCount: number;
}

/** 收紧后的工具白名单结果。 */
export interface TightenedToolsResult {
  tightenedAllowedTools: string[];
  removedTools: string[];
}

/** 应用逐步骤审批决策后的完整纯计算产物。 */
export interface ApplyStepDecisionsResult {
  steps: PlanChecklistStep[];
  counts: StepChecklistCounts;
  approvedStepsDigest: string;
  tightenedAllowedTools: string[];
  removedTools: string[];
  editedCount: number;
  checklistDirective: string;
}

/** 更新单步实时执行进度后的完整纯计算产物。 */
export interface UpdateStepProgressResult {
  steps: PlanChecklistStep[];
  updatedStep: PlanChecklistStep;
  previousStatus: PlanChecklistStepStatus;
  counts: StepChecklistCounts;
  approvedStepsDigest: string;
  tightenedAllowedTools: string[];
}

export interface NormalizePlanStepsOptions {
  /** 原始步骤未携带有效 `status` 时的回落状态（默认 `proposed`）。 */
  defaultStatus?: PlanChecklistStepStatus;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** 稳定序列化（键排序、跳过 undefined），确保摘要计算跨调用确定性一致。 */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(record[k])}`)
    .join(",")}}`;
}

/** 规范化并去重字符串数组（保留首次出现顺序）。 */
function normalizeStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/** 判定该步骤状态是否属于“已批准可执行”集合（含进行中 / 已完成 / 失败）。 */
export function isApprovedExecutableStatus(
  status: PlanChecklistStepStatus,
): boolean {
  return EXECUTABLE_APPROVED_STATUSES.has(status);
}

/** 对用户输入的步骤说明或进度备注执行全仓密钥脱敏并强制长度上限。 */
export function scrubStepText(raw: string, maxLength: number): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return sanitizeSecrets(trimmed, { maxLength });
}

/**
 * 将 `agent_plan_cards."steps"` 的原始 JSONB 数组规范化为结构化检查清单步骤。
 *
 * 兼容既有 `{ title, detail }` 步骤条目：缺失 `id` 时按 1-based 顺序生成确定性编号
 * （`step-1`、`step-2`…），若存在重名编号自动追加后缀消歧。
 */
export function normalizePlanSteps(
  rawSteps: unknown,
  options: NormalizePlanStepsOptions = {},
): PlanChecklistStep[] {
  if (!Array.isArray(rawSteps)) return [];

  const defaultStatus: PlanChecklistStepStatus =
    options.defaultStatus && PLAN_STEP_STATUS_SET.has(options.defaultStatus)
      ? options.defaultStatus
      : "proposed";

  const seenIds = new Set<string>();
  const normalized: PlanChecklistStep[] = [];

  for (let i = 0; i < rawSteps.length; i += 1) {
    const entry = rawSteps[i];
    const rec = isRecord(entry) ? entry : {};

    const rawId =
      typeof rec.id === "string" && rec.id.trim().length > 0
        ? rec.id.trim().slice(0, MAX_STEP_ID_LENGTH)
        : `step-${i + 1}`;
    let id = rawId;
    if (seenIds.has(id)) {
      let suffix = i + 1;
      while (seenIds.has(`${rawId}-${suffix}`)) {
        suffix += 1;
      }
      id = `${rawId}-${suffix}`;
    }
    seenIds.add(id);

    const title =
      typeof rec.title === "string" && rec.title.trim().length > 0
        ? rec.title.trim()
        : `步骤 ${i + 1}`;
    const detail = typeof rec.detail === "string" ? rec.detail : "";
    const status: PlanChecklistStepStatus =
      typeof rec.status === "string" && PLAN_STEP_STATUS_SET.has(rec.status)
        ? (rec.status as PlanChecklistStepStatus)
        : defaultStatus;

    const requiredTools = normalizeStringList(rec.requiredTools);
    const riskTier: PlanStepRiskTier | undefined =
      typeof rec.riskTier === "string" &&
      PLAN_STEP_RISK_TIER_SET.has(rec.riskTier)
        ? (rec.riskTier as PlanStepRiskTier)
        : undefined;

    const step: PlanChecklistStep = {
      id,
      title,
      detail,
      status,
    };

    if (requiredTools.length > 0) {
      step.requiredTools = requiredTools;
    }
    if (riskTier) {
      step.riskTier = riskTier;
    }
    if (typeof rec.editedByUser === "boolean") {
      step.editedByUser = rec.editedByUser;
    }
    if (typeof rec.note === "string" && rec.note.trim().length > 0) {
      step.note = rec.note.trim();
    }
    if (typeof rec.updatedAt === "string" && rec.updatedAt.trim().length > 0) {
      step.updatedAt = rec.updatedAt.trim();
    }

    normalized.push(step);
  }

  return normalized;
}

/** 统计检查清单各状态步骤数量。 */
export function computeStepChecklistCounts(
  steps: readonly PlanChecklistStep[],
): StepChecklistCounts {
  let approvedCount = 0;
  let skippedCount = 0;
  let completedCount = 0;
  let failedCount = 0;

  for (const step of steps) {
    if (isApprovedExecutableStatus(step.status)) {
      approvedCount += 1;
    }
    if (step.status === "skipped") {
      skippedCount += 1;
    } else if (step.status === "completed") {
      completedCount += 1;
    } else if (step.status === "failed") {
      failedCount += 1;
    }
  }

  return {
    totalSteps: steps.length,
    approvedCount,
    skippedCount,
    completedCount,
    failedCount,
  };
}

/**
 * 计算收紧后的允许工具列表：移除**仅**被 `skipped` 步骤引用的工具。
 *
 *  - 若传入 `baseAllowedTools` 数组（含空数组），严格在该子集内收紧，绝不放宽；
 *  - 若未传入 `baseAllowedTools`（`undefined`），则从全部步骤声明的 `requiredTools`
 *    构建候选池并移除仅属于跳过步骤的工具；
 *  - 若某工具同时被跳过步骤与非跳过步骤引用，则予以保留。
 */
export function computeTightenedAllowedTools(
  steps: readonly PlanChecklistStep[],
  baseAllowedTools?: readonly string[],
): TightenedToolsResult {
  const skippedTools = new Set<string>();
  const nonSkippedTools = new Set<string>();

  for (const step of steps) {
    const tools = step.requiredTools ?? [];
    for (const rawTool of tools) {
      const tool = rawTool.trim();
      if (!tool) continue;
      if (step.status === "skipped") {
        skippedTools.add(tool);
      } else {
        nonSkippedTools.add(tool);
      }
    }
  }

  const exclusivelySkippedTools = new Set<string>();
  for (const tool of skippedTools) {
    if (!nonSkippedTools.has(tool)) {
      exclusivelySkippedTools.add(tool);
    }
  }

  let candidateTools: string[];
  if (Array.isArray(baseAllowedTools)) {
    candidateTools = normalizeStringList(baseAllowedTools);
  } else {
    const derived: string[] = [];
    const seen = new Set<string>();
    for (const step of steps) {
      for (const rawTool of step.requiredTools ?? []) {
        const tool = rawTool.trim();
        if (!tool || seen.has(tool)) continue;
        seen.add(tool);
        derived.push(tool);
      }
    }
    candidateTools = derived;
  }

  const tightenedAllowedTools: string[] = [];
  const removedTools: string[] = [];
  for (const tool of candidateTools) {
    if (exclusivelySkippedTools.has(tool)) {
      removedTools.push(tool);
    } else {
      tightenedAllowedTools.push(tool);
    }
  }

  return { tightenedAllowedTools, removedTools };
}

/**
 * 计算已批准步骤集合的确定性 SHA-256 摘要（64 位小写 hex）。
 *
 * 摘要覆盖每条已批准可执行步骤的 `id`、`title`、`detail`、排序后的 `requiredTools`
 * 与 `riskTier`；单步在执行中从 `approved` 推进到 `in_progress`/`completed`/`failed`
 * 时保持已批准计划指纹稳定。
 */
export function computeApprovedStepsDigest(
  steps: readonly PlanChecklistStep[],
): string {
  const approvedEntries = steps
    .filter((step) => isApprovedExecutableStatus(step.status))
    .map((step) => ({
      id: step.id,
      title: step.title,
      detail: step.detail,
      requiredTools: [...(step.requiredTools ?? [])].sort(),
      riskTier: step.riskTier ?? null,
    }));

  return createHash("sha256")
    .update(canonicalJson(approvedEntries))
    .digest("hex");
}

function sanitizeDirectiveInline(raw: string, maxLength: number): string {
  const scrubbed = sanitizeSecrets(raw, { maxLength });
  return scrubbed.replace(/\r?\n+/g, " ").trim();
}

/**
 * 生成结构化计划检查清单系统约束指令，显式列出已批准步骤、强制禁止跳过步骤与收紧后的工具集。
 */
export function buildChecklistSystemDirective(params: {
  cardId?: string;
  steps: readonly PlanChecklistStep[];
  approvedStepsDigest: string;
  tightenedAllowedTools: readonly string[];
  removedTools?: readonly string[];
}): string {
  const approvedSteps = params.steps.filter((s) =>
    isApprovedExecutableStatus(s.status),
  );
  const skippedSteps = params.steps.filter((s) => s.status === "skipped");
  const proposedSteps = params.steps.filter((s) => s.status === "proposed");
  const removedTools = params.removedTools ?? [];

  const lines: string[] = ["[PLAN_CHECKLIST_DIRECTIVE]"];
  if (params.cardId) {
    lines.push(`cardId: ${params.cardId}`);
  }
  lines.push(`approvedStepsDigest: ${params.approvedStepsDigest}`);
  lines.push(
    "Execute ONLY the user-approved steps listed below. Never widen scope, and strictly obey all forbidden/skipped step restrictions.",
  );

  lines.push("");
  lines.push(`APPROVED STEPS (${approvedSteps.length}):`);
  if (approvedSteps.length === 0) {
    lines.push("- (none)");
  } else {
    for (const step of approvedSteps) {
      const metaParts: string[] = [`status: ${step.status}`];
      if (step.riskTier) metaParts.push(`risk: ${step.riskTier}`);
      if (step.requiredTools && step.requiredTools.length > 0) {
        metaParts.push(`tools: ${step.requiredTools.join(", ")}`);
      }
      const safeTitle = sanitizeDirectiveInline(step.title, 200);
      lines.push(`- [${step.id}] ${safeTitle} (${metaParts.join("; ")})`);
      if (step.detail.trim().length > 0) {
        const safeDetail = sanitizeDirectiveInline(
          step.detail,
          MAX_STEP_DETAIL_LENGTH,
        );
        lines.push(`  Detail: ${safeDetail}`);
      }
    }
  }

  lines.push("");
  lines.push(
    `FORBIDDEN / SKIPPED STEPS (${skippedSteps.length}) — DO NOT EXECUTE:`,
  );
  if (skippedSteps.length === 0) {
    lines.push("- (none)");
  } else {
    for (const step of skippedSteps) {
      const safeTitle = sanitizeDirectiveInline(step.title, 200);
      lines.push(
        `- [${step.id}] ${safeTitle} — EXPLICITLY SKIPPED BY USER. Do NOT execute, simulate, or work around this step.`,
      );
    }
  }

  if (proposedSteps.length > 0) {
    lines.push("");
    lines.push(
      `UNAPPROVED / PROPOSED STEPS (${proposedSteps.length}) — DO NOT EXECUTE UNTIL APPROVED:`,
    );
    for (const step of proposedSteps) {
      const safeTitle = sanitizeDirectiveInline(step.title, 200);
      lines.push(`- [${step.id}] ${safeTitle}`);
    }
  }

  if (removedTools.length > 0) {
    lines.push("");
    lines.push("REVOKED TOOLS (EXCLUSIVELY FROM SKIPPED STEPS — DO NOT CALL):");
    lines.push(removedTools.join(", "));
  }

  lines.push("");
  lines.push("ALLOWED TOOLS (TIGHTENED):");
  lines.push(
    params.tightenedAllowedTools.length > 0
      ? params.tightenedAllowedTools.join(", ")
      : "(none — write tools restricted by plan scope)",
  );

  return lines.join("\n");
}

/**
 * 将用户的逐步骤批准 / 跳过 / 修订决定应用到规范化步骤列表。
 *
 * 校验口径：
 *  1. `stepDecisions` 非空且不超过上限；
 *  2. 每条 `stepId` 必须存在于当前计划卡且无重复；
 *  3. 不允许跳过已进入执行（`in_progress` / `completed` / `failed`）的步骤（409）；
 *  4. 任何提供的 `editedDetail` 统一经 `sanitizeSecrets` 脱敏并截断至 2000 字符；
 *  5. 应用完成后至少保留 1 个已批准步骤，否则抛出 400。
 */
export function applyPlanStepDecisions(params: {
  steps: readonly PlanChecklistStep[];
  stepDecisions: readonly PlanStepDecisionInput[];
  baseAllowedTools?: readonly string[];
  cardId?: string;
  nowIso?: string;
}): ApplyStepDecisionsResult {
  const { steps, stepDecisions, baseAllowedTools, cardId } = params;
  const nowIso = params.nowIso ?? new Date().toISOString();

  if (!Array.isArray(stepDecisions) || stepDecisions.length === 0) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "stepDecisions 不能为空，至少提交 1 条步骤决定",
    });
  }
  if (stepDecisions.length > MAX_STEP_DECISIONS) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `stepDecisions 数量超出上限（最多 ${MAX_STEP_DECISIONS} 条）`,
    });
  }

  const indexById = new Map<string, number>();
  steps.forEach((step, idx) => {
    indexById.set(step.id, idx);
  });

  const decisionByStepId = new Map<string, PlanStepDecisionInput>();
  const unknownStepIds: string[] = [];

  for (const item of stepDecisions) {
    if (!item || typeof item.stepId !== "string" || !item.stepId.trim()) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "stepDecisions 包含空的 stepId",
      });
    }
    const stepId = item.stepId.trim();
    if (!PLAN_STEP_DECISION_SET.has(item.decision)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `步骤 ${stepId} 的 decision 不合法，仅允许 approve 或 skip`,
      });
    }
    if (decisionByStepId.has(stepId)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `stepDecisions 包含重复的 stepId：${stepId}`,
      });
    }
    if (!indexById.has(stepId)) {
      unknownStepIds.push(stepId);
      continue;
    }
    decisionByStepId.set(stepId, {
      stepId,
      decision: item.decision,
      editedDetail: item.editedDetail,
    });
  }

  if (unknownStepIds.length > 0) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `存在不属于当前计划卡的步骤 ID：${unknownStepIds.join(", ")}`,
    });
  }

  let editedCount = 0;
  const nextSteps: PlanChecklistStep[] = steps.map((existing) => {
    const decision = decisionByStepId.get(existing.id);
    if (!decision) {
      return { ...existing };
    }

    if (
      decision.decision === "skip" &&
      STARTED_PROGRESS_STATUSES.has(existing.status)
    ) {
      throw new AppError("STATUS_CONFLICT", {
        detail: `步骤 ${existing.id} 当前处于 ${existing.status} 状态，不能再改为跳过`,
      });
    }

    let nextStatus: PlanChecklistStepStatus;
    if (decision.decision === "skip") {
      nextStatus = "skipped";
    } else if (STARTED_PROGRESS_STATUSES.has(existing.status)) {
      // 保留已经开始的进度态，不回退为 approved。
      nextStatus = existing.status;
    } else {
      nextStatus = "approved";
    }

    const updated: PlanChecklistStep = {
      ...existing,
      status: nextStatus,
      updatedAt: nowIso,
    };

    if (decision.editedDetail !== undefined) {
      if (typeof decision.editedDetail !== "string") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `步骤 ${existing.id} 的 editedDetail 必须是字符串`,
        });
      }
      updated.detail = scrubStepText(
        decision.editedDetail,
        MAX_STEP_DETAIL_LENGTH,
      );
      updated.editedByUser = true;
      editedCount += 1;
    }

    return updated;
  });

  const counts = computeStepChecklistCounts(nextSteps);
  if (counts.approvedCount < 1) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "至少需要保留 1 个已批准的步骤，不能批准 0 个步骤",
    });
  }

  const { tightenedAllowedTools, removedTools } = computeTightenedAllowedTools(
    nextSteps,
    baseAllowedTools,
  );
  const approvedStepsDigest = computeApprovedStepsDigest(nextSteps);
  const checklistDirective = buildChecklistSystemDirective({
    cardId,
    steps: nextSteps,
    approvedStepsDigest,
    tightenedAllowedTools,
    removedTools,
  });

  return {
    steps: nextSteps,
    counts,
    approvedStepsDigest,
    tightenedAllowedTools,
    removedTools,
    editedCount,
    checklistDirective,
  };
}

/**
 * 推进单个已批准步骤的实时执行状态（`in_progress` | `completed` | `failed`）。
 *
 * 严格拦截：
 *  - 不存在的 `stepId` -> 404；
 *  - `skipped` 步骤 -> 409（明确禁止对已跳过步骤做进度迁移）；
 *  - `proposed` 步骤 -> 409（尚未批准不得执行）；
 *  - `completed` 步骤回退至 `in_progress` / `failed` -> 409；
 *  - 可选 `note` 统一经 `sanitizeSecrets` 脱敏并限长。
 */
export function applyPlanStepProgress(params: {
  steps: readonly PlanChecklistStep[];
  stepId: string;
  status: PlanStepProgressStatus;
  note?: string;
  baseAllowedTools?: readonly string[];
  nowIso?: string;
}): UpdateStepProgressResult {
  const stepId = typeof params.stepId === "string" ? params.stepId.trim() : "";
  if (!stepId) {
    throw new AppError("STATUS_BAD_REQUEST", { detail: "stepId 不能为空" });
  }
  if (!PLAN_STEP_PROGRESS_STATUS_SET.has(params.status)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `步骤进度状态不合法，仅允许 ${PLAN_STEP_PROGRESS_STATUSES.join(" / ")}`,
    });
  }

  const targetIndex = params.steps.findIndex((s) => s.id === stepId);
  if (targetIndex === -1) {
    throw new AppError("STATUS_NOT_FOUND", {
      detail: `计划步骤 ${stepId} 不存在`,
    });
  }

  const target = params.steps[targetIndex];
  if (target.status === "skipped") {
    throw new AppError("STATUS_CONFLICT", {
      detail: `步骤 ${stepId} 已被用户跳过，禁止流转至 ${params.status}`,
    });
  }
  if (target.status === "proposed") {
    throw new AppError("STATUS_CONFLICT", {
      detail: `步骤 ${stepId} 尚未获得批准，禁止流转至 ${params.status}`,
    });
  }
  if (target.status === "completed" && params.status !== "completed") {
    throw new AppError("STATUS_CONFLICT", {
      detail: `步骤 ${stepId} 已完成，禁止回退至 ${params.status}`,
    });
  }

  const nowIso = params.nowIso ?? new Date().toISOString();
  const updatedStep: PlanChecklistStep = {
    ...target,
    status: params.status,
    updatedAt: nowIso,
  };

  if (params.note !== undefined) {
    if (typeof params.note !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", { detail: "note 必须是字符串" });
    }
    const scrubbedNote = scrubStepText(params.note, MAX_STEP_NOTE_LENGTH);
    if (scrubbedNote) {
      updatedStep.note = scrubbedNote;
    } else {
      delete updatedStep.note;
    }
  }

  const nextSteps = params.steps.map((step, idx) =>
    idx === targetIndex ? updatedStep : { ...step },
  );
  const counts = computeStepChecklistCounts(nextSteps);
  const approvedStepsDigest = computeApprovedStepsDigest(nextSteps);
  const { tightenedAllowedTools } = computeTightenedAllowedTools(
    nextSteps,
    params.baseAllowedTools,
  );

  return {
    steps: nextSteps,
    updatedStep,
    previousStatus: target.status,
    counts,
    approvedStepsDigest,
    tightenedAllowedTools,
  };
}
