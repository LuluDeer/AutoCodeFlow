/**
 * Plan 模式批准：纯判定 + 按会话隔离的 localStorage 已批准标记。
 * 不碰 IPC / 不改主进程只读闸；只消费真实 plan step 的稳定 id 与有界文本。
 */
import { parsePlanSteps, type PlanStep } from './planSteps';

export const PLAN_APPROVAL_STORAGE_KEY = 'acf.localAgent.planApprovals.v1';
export const PLAN_APPROVAL_SEND_TEXT = '已批准，请按计划执行';
export const PLAN_APPROVAL_SNIPPET_MAX = 240;

export type PlanApprovalStepStatus = 'idle' | 'running' | 'waiting_approval' | 'queued';

export interface PlanApprovalEligibility {
  sessionId: string;
  permissionMode: string | null | undefined;
  status: string | null | undefined;
  step: PlanStep | null | undefined;
  approved: boolean;
}

export interface PlanApprovalSnippetInput {
  id?: string;
  text?: string;
  state?: string;
  detail?: string | null;
  summary?: string | null;
}

const ACTIVE_STATUS = new Set<PlanApprovalStepStatus>([
  'running', 'waiting_approval', 'queued',
]);

function normalizeSessionId(value: unknown): string {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : '';
}

function normalizeStepId(value: unknown): string {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : '';
}

function parseMarks(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [sessionId, value] of Object.entries(raw)) {
    const sid = normalizeSessionId(sessionId);
    if (!sid || !Array.isArray(value)) continue;
    const ids: string[] = [];
    for (const item of value) {
      const id = normalizeStepId(item);
      if (id && !ids.includes(id)) ids.push(id);
    }
    if (ids.length > 0) out[sid] = ids;
  }
  return out;
}

function readMarks(storage: Storage | null | undefined): Record<string, string[]> {
  if (!storage || typeof storage.getItem !== 'function') return {};
  let raw: unknown = null;
  try {
    const text = storage.getItem(PLAN_APPROVAL_STORAGE_KEY);
    if (typeof text !== 'string' || text.trim() === '') return {};
    raw = JSON.parse(text);
  } catch {
    return {};
  }
  return parseMarks(raw);
}

/** 坏值（非对象 / 非数组 / 非法 id / 非法 JSON）一律回落空表，不抛。 */
export function isPlanApprovalVisible(input: PlanApprovalEligibility): boolean {
  if (input.permissionMode !== 'plan') return false;
  if (ACTIVE_STATUS.has(input.status as PlanApprovalStepStatus)) return false;
  const stepId = normalizeStepId(input.step?.id);
  if (!stepId || !normalizeSessionId(input.sessionId)) return false;
  return !input.approved;
}

export function hasPlanApproval(
  sessionId: string,
  stepId: string,
  storage: Storage | null | undefined,
): boolean {
  const sid = normalizeSessionId(sessionId);
  const id = normalizeStepId(stepId);
  if (!sid || !id) return false;
  return readMarks(storage)[sid]?.includes(id) ?? false;
}

/** 幂等写入：同一 session+step 重复写不产生重复项；坏值原位回落为空表。 */
export function markPlanApproved(
  sessionId: string,
  stepId: string,
  storage: Storage | null | undefined,
): boolean {
  const sid = normalizeSessionId(sessionId);
  const id = normalizeStepId(stepId);
  if (!sid || !id || !storage || typeof storage.setItem !== 'function') return false;
  const marks = readMarks(storage);
  const ids = marks[sid] ? [...marks[sid]] : [];
  if (!ids.includes(id)) ids.push(id);
  marks[sid] = ids;
  try {
    storage.setItem(PLAN_APPROVAL_STORAGE_KEY, JSON.stringify(marks));
    return true;
  } catch {
    return false;
  }
}

/** 只取真实 plan step 的有界截断；PlanStep.text 优先，其次 detail/summary，不拼造完整计划。 */
export function planApprovalSnippet(step: PlanApprovalSnippetInput | null | undefined): string {
  if (!step) return '';
  const raw = typeof step.text === 'string' && step.text.trim() !== ''
    ? step.text
    : typeof step.detail === 'string' && step.detail.trim() !== ''
      ? step.detail
      : (typeof step.summary === 'string' ? step.summary : '');
  const text = raw.replace(/\s+/g, ' ').trim();
  if (text === '') return '';
  const chars = Array.from(text);
  return chars.length > PLAN_APPROVAL_SNIPPET_MAX
    ? `${chars.slice(0, PLAN_APPROVAL_SNIPPET_MAX).join('')}…`
    : text;
}

export const PLAN_APPROVAL_CONTEXT_MAX = 20_000;
export const PLAN_APPROVAL_INJECTED_MAX = 50;

export interface PlanApprovalContextInput {
  /** PlanStep.text（已解析的单步文本）。 */
  text?: string | null;
  detail?: string | null;
  summary?: string | null;
}

const PLAN_APPROVAL_CONTEXT_HEADER = '已批准的计划正文：\n';
const PLAN_APPROVAL_CONTEXT_TRUNCATED = '\n…（计划正文已截断）';
const PLAN_APPROVAL_INJECTED_TRUNCATED = '\n…（注入内容已截断）';

/** 按 UTF-16 预算裁剪，不把代理对切半。 */
function clipPlanText(text: string, max: number): string {
  if (text.length <= max) return text;
  let out = '';
  for (const char of text) {
    if (out.length + char.length > max) break;
    out += char;
  }
  return out;
}

/**
 * 计划正文来自真实 plan step 的 text：与批准卡同源的 parsePlanSteps 解析 detail
 * （空白时回退 summary）后，按原顺序编号拼回全文。runner 的 entry 候选串
 * （如 "python main.py — notes"）解析不出任何 plan step → 返回 ''，绝不把它当计划正文。
 */
export function planApprovalPlanBody(step: PlanApprovalContextInput | null | undefined): string {
  if (!step) return '';
  const raw = typeof step.detail === 'string' && step.detail.trim() !== ''
    ? step.detail
    : (typeof step.summary === 'string' ? step.summary : '');
  const parsed = parsePlanSteps(raw);
  if (parsed.length > 0) {
    return parsed.map((item, index) => `${index + 1}. ${item.text}`).join('\n');
  }
  if (typeof step.text === 'string' && step.text.trim() !== '') return step.text.trim();
  return '';
}

/**
 * 批准后要注入下一轮模型上下文的完整计划正文（含前缀/截断标记 ≤ 20_000 字符）。
 * 超过上限时显式追加截断标记，不静默丢正文；没有正文返回 ''，调用方仍按旧行为
 * 发送固定批准文本。
 */
export function planApprovalInjectedMessage(
  step: PlanApprovalContextInput | null | undefined,
): string {
  const body = planApprovalPlanBody(step);
  if (body === '') return '';
  const budget = PLAN_APPROVAL_CONTEXT_MAX - PLAN_APPROVAL_CONTEXT_HEADER.length;
  if (body.length <= budget) return `${PLAN_APPROVAL_CONTEXT_HEADER}${body}`;
  const clipped = clipPlanText(body, budget - PLAN_APPROVAL_CONTEXT_TRUNCATED.length);
  return `${PLAN_APPROVAL_CONTEXT_HEADER}${clipped}${PLAN_APPROVAL_CONTEXT_TRUNCATED}`;
}

function normalizeInjectedList(list: readonly unknown[] | null | undefined): string[] {
  const out: string[] = [];
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const text = item.trim();
    if (text === '') continue;
    out.push(text.length <= PLAN_APPROVAL_CONTEXT_MAX
      ? text
      : `${clipPlanText(text, PLAN_APPROVAL_CONTEXT_MAX - PLAN_APPROVAL_INJECTED_TRUNCATED.length)}${PLAN_APPROVAL_INJECTED_TRUNCATED}`);
  }
  return out;
}

/**
 * 合并既有文件注入与调用方附加注入（如计划正文）：过滤空值/非字符串、去重保序，
 * 并遵守主进程 sendMessage 契约（≤50 条、单条 ≤20_000 字符）。附加注入（计划正文）
 * 先预留槽位——base 再多也不能把计划正文挤掉；base 被上限截断时追加一条可见的
 * 省略说明。不修改入参。
 */
export function mergeInjectedMessages(
  base: readonly unknown[] | null | undefined,
  extra: readonly unknown[] | null | undefined,
): string[] {
  const seen = new Set<string>();
  const extras: string[] = [];
  for (const text of normalizeInjectedList(extra)) {
    if (seen.has(text)) continue;
    seen.add(text);
    extras.push(text);
    if (extras.length >= PLAN_APPROVAL_INJECTED_MAX) break;
  }
  const baseItems: string[] = [];
  for (const text of normalizeInjectedList(base)) {
    if (seen.has(text)) continue;
    seen.add(text);
    baseItems.push(text);
  }
  const baseBudget = Math.max(0, PLAN_APPROVAL_INJECTED_MAX - extras.length);
  let keptBase = Math.min(baseItems.length, baseBudget);
  let notice = '';
  if (keptBase < baseItems.length && baseBudget > 0) {
    keptBase = Math.max(0, baseBudget - 1);
    notice = `…（另有 ${baseItems.length - keptBase} 条上下文注入因 ${PLAN_APPROVAL_INJECTED_MAX} 条上限未发送）`;
  }
  const out = baseItems.slice(0, keptBase);
  if (notice) out.push(notice);
  out.push(...extras);
  return out;
}

export interface PlanApprovalCommitDeps {
  /** controller 的内存幂等锁集合（按 session+step）。 */
  inFlight: Set<string>;
  lockKey: string;
  /** 切权限模式；true = 已生效。 */
  setMode: (mode: 'guarded' | 'plan') => Promise<boolean>;
  /** 发送批准消息；true = 已成功送出（或已入队）。 */
  send: () => Promise<boolean>;
  /** 成功发送后才落「已批准」标记。 */
  markApproved: () => boolean;
}

/**
 * R31：批准提交顺序——内存锁 → 切 guarded → 成功 send → 才写已批准标记。
 * 发送失败/抛错回滚到 plan 模式并释放内存锁（可重试），绝不先标记导致「卡消失
 * 但批准消息没发」；成功发送后保留内存锁，阻止重复发送。
 */
export async function commitPlanApproval(deps: PlanApprovalCommitDeps): Promise<boolean> {
  if (deps.inFlight.has(deps.lockKey)) return false;
  deps.inFlight.add(deps.lockKey);
  let sent = false;
  try {
    if (!(await deps.setMode('guarded'))) return false;
    sent = await deps.send();
    if (!sent) {
      try { await deps.setMode('plan'); } catch { /* 回滚失败时保留原错误 */ }
      return false;
    }
    return deps.markApproved();
  } catch {
    if (!sent) {
      try { await deps.setMode('plan'); } catch { /* 回滚失败时保留原错误 */ }
    }
    return false;
  } finally {
    if (!sent) deps.inFlight.delete(deps.lockKey);
  }
}
