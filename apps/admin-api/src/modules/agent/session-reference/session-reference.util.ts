/**
 * W20 session-reference slice：跨会话引用的纯函数工具。
 *
 * 三件事，全部无副作用（不查库、不写审计）：
 *   · `snapshotFromSteps` —— 把源会话的 steps 摘要成**只读**文本快照（≤4000 字）；
 *   · `buildSessionReferenceBlock` —— 注入时用的固定引用块格式；
 *   · `normalizeSeqs` / `invalidSeqEntries` —— 引用 seq 的归一与校验。
 *
 * 快照口径（与 checkpoint slice 的 snapshotJson 刻意不同）：
 *   · 只取 **role + content**，丢弃 reasoning / toolCallsJson / toolCallId 等
 *     原始大 payload —— 引用的目的是「把结论带过来」，不是复制整条轨迹；
 *   · 单步正文上限 `SESSION_REFERENCE_STEP_MAX_LENGTH`，整块上限
 *     `SESSION_REFERENCE_MAX_TEXT_LENGTH`（4000），超限截断并在末尾标
 *     `…[truncated]`，同时把 `truncated` 置真（不静默丢内容）。
 *
 * 快照是**只读**的：读取侧永远直接用存下来的 `snapshotText`，
 * 不会拿 `messageSeqs` 回源会话重新解释（源会话后续追加的步骤不得改变已完成
 * 的引用内容）——这是 `capturedThroughSeq` 存在的理由。
 */

/** 单个引用块正文上限（字符）。 */
export const SESSION_REFERENCE_MAX_TEXT_LENGTH = 4000;

/** 快照内单步正文上限（字符）：足够保留结论，挡掉工具结果的大 payload。 */
export const SESSION_REFERENCE_STEP_MAX_LENGTH = 600;

/** 截断标记（写进快照正文，读取侧据它判定 truncated）。 */
export const SESSION_REFERENCE_TRUNCATED_MARK = "…[truncated]";

/** `snapshotFromSteps` 的入参形状：AgentStep 是它的超集，测试可直接传字面量。 */
export interface SessionReferenceStepLike {
  seq: number;
  role: string;
  content?: string | null;
}

export interface SessionReferenceSnapshot {
  /** 拼好的摘要正文（已按上限截断并带标记）。 */
  text: string;
  /** 有任何一步被单步上限裁剪、或整块被上限截断 ⇒ true。 */
  truncated: boolean;
  /** 实际写进正文的步数（正文为空的步骤被跳过，不计入）。 */
  stepCount: number;
}

/** 注入目标会话时用的固定引用块：`[session-reference:<id>]\n<snapshotText>`。 */
export function buildSessionReferenceBlock(ref: {
  id: string;
  snapshotText: string;
}): string {
  const id = typeof ref?.id === "string" ? ref.id.trim() : "";
  const snapshotText =
    typeof ref?.snapshotText === "string" ? ref.snapshotText : "";
  return `[session-reference:${id}]\n${snapshotText}`;
}

/**
 * 按上限裁剪文本：超限时在末尾追加截断标记（标记本身计入上限）。
 *
 * 代理对保护：按 UTF-16 码元切片可能留下半个 emoji（PG 的 text 不接受
 * 孤立代理项），所以结尾落在高位代理时再退一个码元。
 */
export function clipSnapshotText(
  text: string,
  max: number = SESSION_REFERENCE_MAX_TEXT_LENGTH,
): string {
  if (typeof text !== "string") return "";
  const limit =
    Number.isInteger(max) && max > 0 ? max : SESSION_REFERENCE_MAX_TEXT_LENGTH;
  if (text.length <= limit) return text;
  const mark = SESSION_REFERENCE_TRUNCATED_MARK;
  // 上限装不下标记时只做硬裁剪（宁可无标记，也不越过上限）。
  const withMark = limit > mark.length;
  const budget = withMark ? limit - mark.length : limit;
  let head = text.slice(0, budget);
  if (/[\uD800-\uDBFF]$/.test(head)) head = head.slice(0, -1);
  return withMark ? `${head}${mark}` : head;
}

/**
 * 把 steps 摘要成只读文本快照：只取 `seq ≤ maxSeq` 的步骤（省略 maxSeq ⇒ 全部），
 * 按 seq 升序，每行 `<role>: <content>`。正文为空的步骤直接跳过。
 */
export function snapshotFromSteps(
  steps: readonly SessionReferenceStepLike[] | null | undefined,
  maxSeq?: number | null,
): SessionReferenceSnapshot {
  const list = Array.isArray(steps) ? steps : [];
  const limit =
    typeof maxSeq === "number" && Number.isFinite(maxSeq) ? maxSeq : null;
  const selected = list
    .filter(
      (step) =>
        step !== null &&
        step !== undefined &&
        Number.isInteger(step.seq) &&
        (limit === null || step.seq <= limit),
    )
    .slice()
    .sort((a, b) => a.seq - b.seq);

  const pieces: string[] = [];
  let stepClipped = false;
  for (const step of selected) {
    let body = typeof step.content === "string" ? step.content.trim() : "";
    if (!body) continue;
    if (body.length > SESSION_REFERENCE_STEP_MAX_LENGTH) {
      body = body.slice(0, SESSION_REFERENCE_STEP_MAX_LENGTH);
      stepClipped = true;
    }
    const role =
      typeof step.role === "string" && step.role.trim()
        ? step.role.trim()
        : "unknown";
    pieces.push(`${role}: ${body}`);
  }

  const full = pieces.join("\n\n");
  const clipped = clipSnapshotText(full);
  const text =
    stepClipped && !clipped.endsWith(SESSION_REFERENCE_TRUNCATED_MARK)
      ? clipSnapshotText(clipped + SESSION_REFERENCE_TRUNCATED_MARK)
      : clipped;
  return {
    text,
    truncated: stepClipped || clipped.length < full.length, // mutation-residue-ok: 长度比较是截断判定的真实边界，不是翻转变异体
    stepCount: pieces.length,
  };
}

/** 是否「正整数 seq」（引用只能指向真实存在过的步骤序号）。 */
function isPositiveSeq(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/** 归一为「去重 + 升序」的正整数 seq 列表；非正整数一律丢弃。 */
export function normalizeSeqs(
  seqs: readonly unknown[] | null | undefined,
): number[] {
  if (!Array.isArray(seqs)) return [];
  const seen = new Set<number>();
  for (const raw of seqs) {
    if (isPositiveSeq(raw)) seen.add(raw as number);
  }
  return [...seen].sort((a, b) => a - b);
}

/**
 * 列出不合法的 seq 条目（调用方据此拒绝请求，而不是静默丢弃）。
 *
 * 语义边界：`null` / `undefined` / 空数组 ⇒ 无非法条目（= 未指定，走缺省选择）；
 * 非数组的入参整体算一条非法条目。
 */
export function invalidSeqEntries(
  seqs: readonly unknown[] | null | undefined,
): unknown[] {
  if (seqs === null || seqs === undefined) return [];
  if (!Array.isArray(seqs)) return [seqs];
  return seqs.filter((raw) => !isPositiveSeq(raw));
}
