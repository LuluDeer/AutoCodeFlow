/**
 * W3 步骤行人话派生（纯函数，数据形状不变只改呈现）。
 *
 * 折叠行只回答「做了什么、成没成」：summary 本就是人话时保留（路径只留
 * 文件名），summary 是工具名/命令/路径时换成动作短语。工具名、完整路径、
 * 命令、耗时、token 由调用方放进展开的技术详情层，不在这里出现。
 */
import { tStepRow, type StepRowTextKey } from '../texts-step-row';
import type { LocalStep } from '../types';

export type StepHumanStatus = 'running' | 'ok' | 'error' | 'cancelled' | null;
export type StepActionKind = 'read' | 'search' | 'edit' | 'run' | 'verify' | 'file' | 'tool' | 'system';

const CANCEL_RE = /(cancel|abort|已取消|取消了|已中止|中止了|被中断)/i;
const CJK_RE = /[㐀-鿿]/;
const COMMAND_RE = /^(npm|pnpm|yarn|node|npx|git|make|cargo|pytest|python3?|bash|sh|cd|ls|cat|grep|rm|mv|cp|mkdir|touch|echo|curl|docker|kubectl)\b/;
const SHELL_CHARS_RE = /(\|\||&&|[|<>$`]|--\w)/;

export function stepHumanStatus(step: LocalStep): StepHumanStatus {
  const status = step.toolPart?.status;
  if (!status) return null;
  if (status === 'error' && CANCEL_RE.test(`${step.summary ?? ''} ${step.toolPart?.output ?? ''}`)) {
    return 'cancelled';
  }
  return status;
}

export function stepActionKind(step: LocalStep): StepActionKind {
  const hint = `${step.toolName ?? ''} ${step.toolPart?.tool ?? ''} ${step.summary ?? ''}`.toLowerCase();
  if (step.kind === 'verify') return 'verify';
  if (step.kind === 'system') return 'system';
  if (step.kind === 'trial' || /(run_command|exec|shell|bash|terminal|cmd|npm|pnpm|yarn|node|pytest|cargo|make\b|trial)/.test(hint)) return 'run';
  if (step.kind === 'file' || /(edit_file|write_file|\bedit\b|\bwrite\b|patch|create_file|delete_file|rename|modify|\bdiff\b)/.test(hint)) return 'edit';
  if (/(explore|grep|search|\bfind\b|\bglob\b|query|codegraph|list_dir|lookup)/.test(hint)) return 'search';
  if (/(read|view|cat|open|inspect|head|tail|list)/.test(hint)) return 'read';
  return 'tool';
}

export function basenameOf(value: string): string {
  const clean = value.trim().replace(/[/\\]+$/, '');
  const parts = clean.split(/[/\\]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : clean;
}

/** 人话摘要里的路径只留文件名；完整路径在展开详情里。 */
function basenamesInText(text: string): string {
  return text.replace(/[^\s，。；：、（）「」"'`]*[/\\][^\s，。；：、（）「」"'`]*/g, (token) => basenameOf(token));
}

function clipTitle(text: string, max = 72): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max).join('')}…`;
}

function looksLikeSentence(text: string): boolean {
  if (CJK_RE.test(text)) return true;
  if (!/\s/.test(text)) return false;
  if (COMMAND_RE.test(text) || SHELL_CHARS_RE.test(text)) return false;
  // 多数词是路径/参数时不是句子（如 "src/a.ts src/b.ts --flag"）。
  const words = text.split(/\s+/).filter(Boolean);
  const pathy = words.filter((w) => w.includes('/') || w.includes('\\') || w.startsWith('-')).length;
  return pathy < words.length / 2;
}

const ACTION_KEY: Record<StepActionKind, StepRowTextKey> = {
  read: 'stepRow.action.read',
  search: 'stepRow.action.search',
  edit: 'stepRow.action.edit',
  run: 'stepRow.action.run',
  verify: 'stepRow.action.verify',
  file: 'stepRow.action.file',
  tool: 'stepRow.action.tool',
  system: 'stepRow.action.system',
};
const ACTION_NAMED_KEY: Partial<Record<StepActionKind, StepRowTextKey>> = {
  read: 'stepRow.action.readNamed',
  edit: 'stepRow.action.editNamed',
  file: 'stepRow.action.fileNamed',
};

/**
 * 一步的人话标题。diffPath / target 只贡献文件名，不暴露完整路径或命令。
 */
export function humanStepTitle(step: LocalStep, diffPath?: string, target?: string): string {
  const summary = (step.summary ?? '').trim();
  const tool = (step.toolName ?? step.toolPart?.tool ?? '').trim();
  let rest = summary;
  if (tool && summary.toLowerCase().startsWith(tool.toLowerCase())) {
    rest = summary.slice(tool.length).replace(/^[\s:：·\-–—→]+/, '').trim();
  }
  if (rest && rest !== tool && looksLikeSentence(rest)) {
    return clipTitle(basenamesInText(rest));
  }
  const kind = stepActionKind(step);
  const namedKey = ACTION_NAMED_KEY[kind];
  const objectPath = (diffPath ?? '').trim()
    || (target && /[/\\]/.test(target) && !/\s/.test(target.trim()) ? target.trim() : '');
  if (namedKey && objectPath) return tStepRow(namedKey, basenameOf(objectPath));
  return tStepRow(ACTION_KEY[kind]);
}

export function stepDurationMs(step: LocalStep): number | null {
  const stepRec = step as unknown as Record<string, unknown>;
  const partRec = step.toolPart as unknown as Record<string, unknown> | undefined;
  const raw = typeof stepRec.durationMs === 'number'
    ? stepRec.durationMs
    : typeof partRec?.durationMs === 'number'
      ? partRec.durationMs
      : null;
  return raw !== null && Number.isFinite(raw) && raw >= 0 ? raw : null;
}

export function humanDuration(ms: number): string {
  if (ms < 1000) return tStepRow('stepRow.duration.underSecond');
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return tStepRow('stepRow.duration.seconds', totalSeconds);
  return tStepRow('stepRow.duration.minutes', Math.floor(totalSeconds / 60), totalSeconds % 60);
}

export interface StepGroupSummary {
  text: string;
  tone: 'done' | 'failed' | 'cancelled' | 'running';
}

export interface StepGroupSummaryOptions {
  /**
   * 调用方已算好的组耗时（对话流 unit.latencyMs：墙钟扣除审批等待）。
   * 给出（含 null）即以它为准、不再从 steps 推导，避免与既有耗时口径打架。
   */
  elapsedMs?: number | null;
  /** 调用方已算好的失败/取消计数（对话流 unit 口径，与徽标同源）。 */
  failedCount?: number;
  cancelledCount?: number;
}

/** 一组步骤收成一条的人话摘要：成没成优先，耗时只在全部完成时约数带出。 */
export function stepGroupSummary(steps: LocalStep[], options: StepGroupSummaryOptions = {}): StepGroupSummary {
  const total = steps.length;
  const statuses = steps.map(stepHumanStatus);
  const failed = options.failedCount ?? statuses.filter((s) => s === 'error').length;
  const cancelled = options.cancelledCount ?? statuses.filter((s) => s === 'cancelled').length;
  const running = statuses.filter((s) => s === 'running').length;
  if (running > 0) {
    const done = statuses.filter((s) => s === 'ok').length;
    return { text: tStepRow('stepRow.group.running', done, total), tone: 'running' };
  }
  if (failed > 0) return { text: tStepRow('stepRow.group.failed', failed, total), tone: 'failed' };
  if (cancelled > 0) return { text: tStepRow('stepRow.group.cancelled', total), tone: 'cancelled' };
  const durations = steps.map(stepDurationMs).filter((v): v is number => v !== null);
  let elapsed: number | null = options.elapsedMs !== undefined
    ? options.elapsedMs
    : durations.length > 0 ? durations.reduce((a, b) => a + b, 0) : null;
  if (elapsed === null && options.elapsedMs === undefined && total > 1) {
    const times = steps.map((s) => Date.parse(s.timestamp)).filter((v) => Number.isFinite(v));
    if (times.length === total) {
      const span = Math.max(...times) - Math.min(...times);
      if (span >= 1000) elapsed = span;
    }
  }
  return elapsed !== null && elapsed >= 1000
    ? { text: tStepRow('stepRow.group.doneTimed', total, humanDuration(elapsed)), tone: 'done' }
    : { text: tStepRow('stepRow.group.done', total), tone: 'done' };
}
