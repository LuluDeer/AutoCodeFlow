/**
 * W4-6：防循环补强（纯函数、无 DB / 状态依赖）。
 *
 * 在既有「连续重复」守卫（agent-doom-loop.guard.ts）之外，补两类判据：
 *   ① 同工具加规范化参数在滑动窗口内连续重复 N 次以上；
 *   ② A-B-A-B 周期交替震荡：周期 2 / 3，同一模式连续重复 N 轮以上，且结果预览相似。
 *
 * 规范化口径：对象键排序、数组顺序保留；字符串值折叠无意义空白并去首尾空格，
 * 大小写保持原样（大小写差异可能是真实语义，不做小写归并）。
 */

/** 循环判定原因码（联合类型，不落 DB、不与 PG enum 对齐）。 */
export type LoopReasonCode = "TOOL_LOOP_REPEAT" | "TOOL_LOOP_CYCLE";

/** 一次工具调用的可观测指纹输入。 */
export interface LoopObservation {
  toolName: string;
  args: unknown;
  /** 回执预览（可选；存在时参与结果相似性比对）。 */
  resultPreview?: string;
}

function normalizeString(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function canonicalValue(value: unknown, depth: number): string {
  if (depth > 12) return "[depth]";
  if (value === null) return "null";
  if (value === undefined) return "[undefined]";
  switch (typeof value) {
    case "string":
      return JSON.stringify(normalizeString(value));
    case "number":
      return Number.isFinite(value) ? String(value) : "[number]";
    case "boolean":
      return value ? "true" : "false";
    case "bigint":
      return JSON.stringify(String(value));
    case "function":
      return "[function]";
    case "symbol":
      return "[symbol]";
  }
  if (Array.isArray(value)) {
    return (
      "[" + value.map((item) => canonicalValue(item, depth + 1)).join(",") + "]"
    );
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return (
    "{" +
    keys
      .map(
        (key) =>
          JSON.stringify(key) + ":" + canonicalValue(obj[key], depth + 1),
      )
      .join(",") +
    "}"
  );
}

/** 规范化指纹：工具名加规范化参数。 */
export function canonicalLoopKey(obs: LoopObservation): string {
  return obs.toolName + ":" + canonicalValue(obs.args, 0);
}

/** 回执预览相似性：双方都有预览时按规范化文本比对；缺一侧视为相似（fail-open）。 */
function previewSimilar(a: LoopObservation, b: LoopObservation): boolean {
  if (a.resultPreview == null || b.resultPreview == null) return true;
  return normalizeString(a.resultPreview) === normalizeString(b.resultPreview);
}

export interface RepeatVerdict {
  hit: boolean;
  repeats: number;
  fingerprint: string | null;
}

/** 连续重复判定：从末尾向前统计同指纹连续次数。 */
export function detectRepeat(
  history: readonly LoopObservation[],
  minRepeats: number,
): RepeatVerdict {
  if (history.length === 0)
    return { hit: false, repeats: 0, fingerprint: null };
  const last = history[history.length - 1];
  const fingerprint = canonicalLoopKey(last);
  let repeats = 1;
  for (let i = history.length - 2; i >= 0; i -= 1) {
    if (canonicalLoopKey(history[i]) !== fingerprint) break;
    if (!previewSimilar(history[i], last)) break;
    repeats += 1;
  }
  return { hit: repeats >= minRepeats, repeats, fingerprint };
}

export interface CycleVerdict {
  hit: boolean;
  reasonCode: LoopReasonCode | null;
  period: number | null;
  repeats: number | null;
  fingerprint: string | null;
}

/** 周期震荡判定：周期 2 / 3，模式连续重复达到 minRepeats 轮。 */
export function detectLoopCycle(
  history: readonly LoopObservation[],
  minRepeats: number,
): CycleVerdict {
  const empty: CycleVerdict = {
    hit: false,
    reasonCode: null,
    period: null,
    repeats: null,
    fingerprint: null,
  };
  if (history.length === 0) return empty;
  const periods = [2, 3];
  for (const period of periods) {
    const window = period * minRepeats;
    if (history.length < window) continue;
    const slice = history.slice(history.length - window);
    let matched = true;
    for (let i = 0; i < window; i += 1) {
      const current = slice[i];
      const anchor = slice[i % period];
      if (
        canonicalLoopKey(current) !== canonicalLoopKey(anchor) ||
        !previewSimilar(current, anchor)
      ) {
        matched = false;
        break;
      }
    }
    if (matched) {
      return {
        hit: true,
        reasonCode: "TOOL_LOOP_CYCLE",
        period,
        repeats: minRepeats,
        fingerprint: canonicalLoopKey(slice[slice.length - 1]),
      };
    }
  }
  return empty;
}
