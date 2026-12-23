/**
 * Plan 模式步骤解析：把 Markdown 任务列表归一成有序 PlanStep[]。
 * 纯函数、零依赖、零网络；只认任务列表与编号列表，其余文本返回空数组。
 */
export type PlanStepState = 'pending' | 'in_progress' | 'completed';

export interface PlanStep {
  id: string;
  text: string;
  state: PlanStepState;
}

// 带勾选框：- [x] / * [ ] / 1. [✓]；编号后缀同时兼容 `1.`。
const CHECKBOX_RE = /^\s{0,3}(?:[-*+]\s+|\d+[.)]\s+)\[([ xX✓])\]\s+(.+?)\s*$/;
// 裸勾：- ✓ text / 1. ✓ text
const TICK_RE = /^\s{0,3}(?:[-*+]\s+|\d+[.)]\s+)✓\s+(.+?)\s*$/;
// 普通编号列表：1. text（无勾选框一律 pending）
const NUMBER_RE = /^\s{0,3}\d+[.)]\s+(.+?)\s*$/;

/** 稳定短 hash（FNV-1a 32 位）：同一文本恒定，不依赖运行时状态。 */
function hashText(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

/**
 * 解析计划步骤。
 * - 状态缺省 pending；只有 `[x]` / `[X]` / `[✓]` / `✓` 计为 completed；
 * - 按原文顺序输出，空白行不产步骤；
 * - id = `plan-${序号}-${文本 hash}`，序号只按识别出的步骤递增。
 */
export function parsePlanSteps(input: string | null | undefined): PlanStep[] {
  if (typeof input !== 'string' || input.trim() === '') return [];
  const steps: PlanStep[] = [];
  for (const raw of input.split(/\r?\n/)) {
    if (raw.trim() === '') continue;
    const box = CHECKBOX_RE.exec(raw);
    const tick = box ? null : TICK_RE.exec(raw);
    const numbered = box || tick ? null : NUMBER_RE.exec(raw);
    const text = box?.[2] ?? tick?.[1] ?? numbered?.[1];
    if (text === undefined || text.trim() === '') continue;
    const completed = Boolean(box && box[1] !== ' ') || Boolean(tick);
    const index = steps.length + 1;
    steps.push({
      id: `plan-${index}-${hashText(text)}`,
      text,
      state: completed ? 'completed' : 'pending',
    });
  }
  return steps;
}
