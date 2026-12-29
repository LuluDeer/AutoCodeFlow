/**
 * 本地 Agent 终态结论：从已有 steps / 错误事实归纳一句用户能读懂的汇报。
 *
 * 纯函数，不调 LLM、不发 IPC、不写盘。结论只描述已经发生的事实：
 * plan candidate 里的 files 路径、试跑轮数与结果、验收结果、错误文本。
 * summary ≤300 字、detail ≤2000 字在出口统一收敛（落盘层还有二次 clamp）。
 */
import { extractJsonObject } from '../agent/runtime';
import type { LocalStep } from './types';

export const CONCLUSION_SUMMARY_MAX = 300;
export const CONCLUSION_DETAIL_MAX = 2_000;

const GOAL_DIGEST_MAX = 200;
const FILE_PATH_MAX = 200;
const MAX_FILES = 12;
const ERROR_MAX = 600;

export type ConclusionStatus = 'succeeded' | 'failed' | 'cancelled';

export interface ConclusionInput {
  goal: string;
  status: ConclusionStatus;
  error?: string;
  steps: readonly LocalStep[];
  /** runner 从 runtime 的 `file` 事件同步捕获的已落盘路径（步骤落盘可能有竞态丢失）。 */
  files?: readonly string[];
  /**
   * SOP acceptance 中 `kind:'command'` 的机器可验项（未来接线用）。
   * 未提供时按「仅有人工验收」保守处理：绝不说成机器已验证通过。
   */
  commandAcceptance?: readonly unknown[];
}

export interface ConclusionContent {
  summary: string;
  detail: string;
}

function clip(value: string, max: number): string {
  const text = value.trim();
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** 用户 goal → 单行摘要：空白折叠 + 200 字上限，空值回落业务文案。 */
export function goalDigest(goal: string, max = GOAL_DIGEST_MAX): string {
  if (typeof goal !== 'string') return '本次任务';
  const flat = goal.trim().replace(/\s+/g, ' ');
  return flat === '' ? '本次任务' : clip(flat, Math.max(1, max));
}

/** 路径归一：trim / 空白折叠 / 200 字上限 / 去重保序 / 最多 12 条。 */
function normalizePaths(values: readonly unknown[], max = MAX_FILES): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    if (typeof raw !== 'string') continue;
    const path = raw.trim().replace(/\s+/g, ' ').slice(0, FILE_PATH_MAX);
    if (path === '' || seen.has(path)) continue;
    seen.add(path);
    out.push(path);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * plan step 的 candidate JSON → 文件路径列表。
 * candidate 被 step 落盘截断时 JSON 不成对，退化为逐条抽 `"path"` 字段；
 * 另有 runtime 的 `file` 事件 detail（逗号分隔的已落盘路径）也走同一口径。
 */
export function filesFromSteps(steps: readonly LocalStep[], max = MAX_FILES): string[] {
  const candidates: string[] = [];
  const collect = (obj: Record<string, unknown>): void => {
    const files = obj.files;
    if (!Array.isArray(files)) return;
    for (const item of files) {
      if (typeof item === 'string') candidates.push(item);
      else if (item && typeof item === 'object' && !Array.isArray(item)) {
        const path = (item as Record<string, unknown>).path;
        if (typeof path === 'string') candidates.push(path);
      }
    }
  };
  for (const step of Array.isArray(steps) ? steps : []) {
    if (typeof step?.detail !== 'string') continue;
    if (step.kind === 'plan') {
      const obj = extractJsonObject(step.detail);
      if (obj) collect(obj);
      else {
        const re = /"path"\s*:\s*"([^"\n]+)"/g;
        let match: RegExpExecArray | null;
        while ((match = re.exec(step.detail)) !== null) candidates.push(match[1]);
      }
    } else if (step.kind === 'file') {
      candidates.push(...step.detail.split(/[,;\n]/));
    }
  }
  return normalizePaths(candidates, max);
}

function trialFacts(steps: readonly LocalStep[]): { rounds: number; passed: number } {
  let rounds = 0;
  let passed = 0;
  for (const step of steps) {
    if (step?.kind !== 'trial') continue;
    rounds += 1;
    if (typeof step.summary === 'string' && step.summary.trim().endsWith('试跑通过')) passed += 1;
  }
  return { rounds, passed };
}

function hasCommandAcceptance(items: readonly unknown[] | undefined): boolean {
  return Array.isArray(items) && items.some(
    (item) => Boolean(item) && typeof item === 'object'
      && (item as Record<string, unknown>).kind === 'command',
  );
}

/**
 * 最后一条 verify step 才是本次验收口径；没有 verify 只说「验收完成」。
 * 本地 SOP acceptance 当前只有 manual 项且 runtime.verify 无 command 项恒 true，
 * 因此无机器可验项时即便 verify step 记录「验收通过」，也只报「待人工验收」。
 */
function verifyFact(steps: readonly LocalStep[], machineVerified: boolean): string {
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (step?.kind !== 'verify') continue;
    return typeof step.summary === 'string' && step.summary.includes('验收通过')
      ? (machineVerified ? '通过' : '待人工验收')
      : '未通过';
  }
  return '完成';
}

/** runtime `file` 事件的 detail（逗号分隔路径）→ 已落盘文件列表，去重保序。 */
export function captureWrittenFiles(detail: string, out: string[]): void {
  for (const part of detail.split(/[,;\n]/)) {
    const path = part.trim().replace(/\s+/g, ' ').slice(0, FILE_PATH_MAX);
    if (path !== '' && !out.includes(path)) out.push(path);
    if (out.length >= 24) break;
  }
}

/** 终态结论的唯一入口：succeeded 汇报交付物，failed/cancelled 汇报错误与部分进展。 */
export function buildConclusion(input: ConclusionInput): ConclusionContent {
  const steps = Array.isArray(input.steps) ? input.steps : [];
  const files = normalizePaths([
    ...filesFromSteps(steps),
    ...(Array.isArray(input.files) ? input.files : []),
  ]);
  const { rounds, passed } = trialFacts(steps);
  const verify = verifyFact(steps, hasCommandAcceptance(input.commandAcceptance));
  const succeeded = input.status === 'succeeded';
  const digest = goalDigest(input.goal);

  const fileText = files.length > 0
    ? `${succeeded ? '已创建/修改' : '已完成'} ${files.length} 个文件：${files.join('、')}`
    : '未产生文件变更';
  const trialText = rounds === 0
    ? '未进入试跑'
    : rounds === passed
      ? `试跑 ${rounds} 轮通过`
      : `试跑 ${rounds} 轮（${passed} 轮通过）`;

  const rawError = typeof input.error === 'string' && input.error.trim() !== ''
    ? input.error
    : input.status === 'cancelled' ? '用户取消' : '未知原因';
  const acceptanceText = verify === '待人工验收' ? '待人工验收' : `验收${verify}`;
  const detail = succeeded
    ? `${fileText}；${trialText}，${acceptanceText}。`
    : `错误：${clip(rawError, ERROR_MAX)}；${fileText}；${trialText}，${acceptanceText}。`;

  return {
    summary: clip(`${succeeded ? '已完成' : '未能完成'}：${digest}`, CONCLUSION_SUMMARY_MAX),
    detail: clip(detail, CONCLUSION_DETAIL_MAX),
  };
}
