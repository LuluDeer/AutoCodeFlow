/**
 * Wave 60 / R16 净室借鉴：受控数据导出/销毁（closure）操作的检查点模型。
 *
 * 全部是纯函数：不读时钟、不碰数据库，供 `ClosureOperationService` 与单测共用。
 * 语义：
 *  - 每个操作绑定一个主体（subjectType + subjectKey）与一条代际检查点链；
 *  - 步骤顺序固定：delete = backup → purge → verify → finalize，
 *    export = backup → collect → finalize；
 *  - 步骤幂等：重复推进只在尚未 done 的步骤上继续，已 done 的步骤不会重跑；
 *  - 失败只写「该步未完成 + 最近错误」，恢复时沿原操作从该步继续（不新建操作）；
 *  - 固定保留项名清单（audit_logs / legal_holds / closure_operations）永不出现在清理目标里。
 */

export const CLOSURE_KINDS = ["export", "delete"] as const;
export type ClosureKind = (typeof CLOSURE_KINDS)[number];

export const CLOSURE_SUBJECT_TYPES = ["user", "employee", "task"] as const;
export type ClosureSubjectType = (typeof CLOSURE_SUBJECT_TYPES)[number];

export const CLOSURE_STATES = ["running", "completed", "failed"] as const;
export type ClosureState = (typeof CLOSURE_STATES)[number];

/**
 * 固定项名保留清单：受控销毁完成后仍然保留、只按固定项名上报（绝不带行内容）
 * 的账本类数据。
 */
export const CLOSURE_RETAINED_ITEM_NAMES = [
  "audit_logs",
  "legal_holds",
  "closure_operations",
] as const;

export interface ClosureStepEntry {
  done: boolean;
  /** ISO 时间（步骤完成/最近推进）。 */
  at?: string;
  /** 该步涉及的固定项名 → 行数（备份快照 / 删除 / 导出计数）。 */
  counts?: Record<string, number>;
  /** 该步最近一次失败原因（固定短码/短句，不含数据正文）。 */
  error?: string;
}

export interface ClosureCheckpoints {
  steps: Record<string, ClosureStepEntry>;
  lastError?: string;
}

export interface ClosureSummary {
  action: "deleted" | "exported";
  /** 最终生效的删除/导出行数（固定项名 → 行数）。 */
  counts: Record<string, number>;
  /** 固定保留项名清单（仅 delete 操作非空）。 */
  retainedItems: string[];
  /** 首份备份时的快照计数（backup 步骤）。 */
  snapshot: Record<string, number>;
}

/** 该 kind 的固定步骤序列。 */
export function closureStepsFor(kind: ClosureKind): readonly string[] {
  return kind === "delete"
    ? ["backup", "purge", "verify", "finalize"]
    : ["backup", "collect", "finalize"];
}

/** 把 jsonb 读回的未知值归一化为安全的检查点结构（损坏值一律回退为空）。 */
export function normalizeClosureCheckpoints(raw: unknown): ClosureCheckpoints {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { steps: {} };
  }
  const obj = raw as Record<string, unknown>;
  const rawSteps =
    obj.steps && typeof obj.steps === "object" && !Array.isArray(obj.steps)
      ? (obj.steps as Record<string, unknown>)
      : {};
  const steps: Record<string, ClosureStepEntry> = {};
  for (const [key, value] of Object.entries(rawSteps)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const v = value as Record<string, unknown>;
    const entry: ClosureStepEntry = { done: v.done === true };
    if (typeof v.at === "string") entry.at = v.at;
    if (typeof v.error === "string") entry.error = v.error;
    if (v.counts && typeof v.counts === "object" && !Array.isArray(v.counts)) {
      const counts: Record<string, number> = {};
      for (const [k, n] of Object.entries(
        v.counts as Record<string, unknown>,
      )) {
        if (typeof n === "number" && Number.isFinite(n) && n >= 0) {
          counts[k] = Math.trunc(n);
        }
      }
      entry.counts = counts;
    }
    steps[key] = entry;
  }
  const out: ClosureCheckpoints = { steps };
  if (typeof obj.lastError === "string") out.lastError = obj.lastError;
  return out;
}

/** 下一个尚未 done 的步骤；全部完成返回 null。 */
export function nextClosureStep(
  checkpoints: ClosureCheckpoints,
  kind: ClosureKind,
): string | null {
  for (const step of closureStepsFor(kind)) {
    if (checkpoints.steps[step]?.done !== true) return step;
  }
  return null;
}

/** 标记某步完成并清空 lastError；同一步重复调用结果一致（幂等）。 */
export function markClosureStepDone(
  checkpoints: ClosureCheckpoints,
  step: string,
  patch: { at?: string; counts?: Record<string, number> } = {},
): ClosureCheckpoints {
  const prev = checkpoints.steps[step] ?? { done: false };
  const entry: ClosureStepEntry = { done: true };
  const at = patch.at ?? prev.at;
  if (at) entry.at = at;
  const counts = patch.counts ?? prev.counts;
  if (counts) entry.counts = { ...counts };
  const steps = { ...checkpoints.steps, [step]: entry };
  return { steps };
}

/** 记录某步的进行中计数（done 仍为 false），用于失败恢复时累计已处理的量。 */
export function markClosureStepInProgress(
  checkpoints: ClosureCheckpoints,
  step: string,
  counts: Record<string, number>,
  at?: string,
): ClosureCheckpoints {
  const prev = checkpoints.steps[step] ?? { done: false };
  const entry: ClosureStepEntry = {
    done: prev.done === true,
    counts: { ...counts },
  };
  if (at) entry.at = at;
  return { steps: { ...checkpoints.steps, [step]: entry } };
}

/** 标记某步失败：该步保持未完成，lastError 写入固定短消息。 */
export function markClosureStepFailed(
  checkpoints: ClosureCheckpoints,
  step: string,
  message: string,
): ClosureCheckpoints {
  const prev = checkpoints.steps[step] ?? { done: false };
  const entry: ClosureStepEntry = {
    ...prev,
    done: false,
    error: message,
  };
  return { steps: { ...checkpoints.steps, [step]: entry }, lastError: message };
}

/** 清理完成后仍然保留的固定项名（仅 delete 操作有保留项）。 */
export function closureRetainedItemNames(kind: ClosureKind): string[] {
  return kind === "delete" ? [...CLOSURE_RETAINED_ITEM_NAMES] : [];
}
