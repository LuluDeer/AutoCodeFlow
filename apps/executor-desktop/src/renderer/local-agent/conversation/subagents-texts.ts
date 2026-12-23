/**
 * R16 派生子会话内联表单文案（zh/en 成对，跟随 getRendererLocale 同一 locale 机制）。
 * 不编辑全局 texts.ts；缺键回退键名。
 */
import { getRendererLocale } from '../../i18n';
import type { LocalSessionStatus } from '../types';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'subagent.launch': '派生子会话',
  'subagent.launchAria': '派生子会话',
  'subagent.title': '新建子会话',
  'subagent.goalLabel': '子任务目标',
  'subagent.goalPlaceholder': '描述这个子任务要完成什么（不超过 500 字）',
  'subagent.submit': '确认创建',
  'subagent.cancel': '取消',
  'subagent.hint': '工作目录、模型与权限将从当前会话继承',
  'subagent.error.empty': '请输入子任务目标',
  'subagent.error.tooLong': '子任务目标不能超过 500 字',
  'subagent.error.noBridge': '本地执行器桥不可用，无法创建子会话',
  'subagent.error.busy': '操作进行中，暂不能创建子会话',
  'subagent.error.failed': '创建子会话失败',
  'subagent.directory.aria': '子会话目录',
  'subagent.directory.empty': '当前会话没有子会话',
  'subagent.directory.untitled': '（无标题）',
  'subagent.directory.open': '打开',
  'subagent.directory.cancel': '取消',
  'subagent.directory.openAria': (title) => `打开子会话 ${title}`,
  'subagent.directory.cancelAria': (title) => `取消子会话 ${title}`,
  'subagent.directory.cancelBusy': '操作进行中，暂不能取消子会话',
  'subagent.directory.cancelNoBridge': '本地执行器桥不可用，无法取消子会话',
  'subagent.directory.cancelTerminal': '终态会话不可取消',
  'subagent.directory.elapsed': (value) => `时长 ${value}`,
  'subagent.directory.elapsedUnknown': '时长未知',
  'subagent.activity.aria': '子代理活动',
  'subagent.activity.count': (n, m) => `子代理 ${n} 个（${m} 运行中）`,
  'subagent.originStep.label': '来源步骤',
  'subagent.originStep.none': '不指定来源步骤',
  'subagent.originStep.step': (seq) => `来自第 ${seq} 步`,
  'subagent.originStep.unknown': '来源步骤未知',
  'subagent.status.idle': '空闲',
  'subagent.status.queued': '排队中',
  'subagent.status.running': '运行中',
  'subagent.status.waiting_approval': '等待审批',
  'subagent.status.succeeded': '已完成',
  'subagent.status.failed': '失败',
  'subagent.status.cancelled': '已取消',
  'subagent.status.unknown': '未知状态',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'subagent.launch': 'Launch subsession',
  'subagent.launchAria': 'Launch subsession',
  'subagent.title': 'New subsession',
  'subagent.goalLabel': 'Subtask goal',
  'subagent.goalPlaceholder': 'Describe what this subtask should do (up to 500 characters)',
  'subagent.submit': 'Create',
  'subagent.cancel': 'Cancel',
  'subagent.hint': 'Workspace, model and permissions are inherited from this session',
  'subagent.error.empty': 'Enter a subtask goal',
  'subagent.error.tooLong': 'The subtask goal cannot exceed 500 characters',
  'subagent.error.noBridge': 'The local executor bridge is unavailable; a subsession cannot be created',
  'subagent.error.busy': 'An operation is in progress; a subsession cannot be created right now',
  'subagent.error.failed': 'Failed to create the subsession',
  'subagent.directory.aria': 'Sub-session directory',
  'subagent.directory.empty': 'This session has no sub-sessions',
  'subagent.directory.untitled': '(Untitled)',
  'subagent.directory.open': 'Open',
  'subagent.directory.cancel': 'Cancel',
  'subagent.directory.openAria': (title) => `Open sub-session ${title}`,
  'subagent.directory.cancelAria': (title) => `Cancel sub-session ${title}`,
  'subagent.directory.cancelBusy': 'An operation is in progress; the sub-session cannot be cancelled right now',
  'subagent.directory.cancelNoBridge': 'The local executor bridge is unavailable; the sub-session cannot be cancelled',
  'subagent.directory.cancelTerminal': 'A terminal session cannot be cancelled',
  'subagent.directory.elapsed': (value) => `Elapsed ${value}`,
  'subagent.directory.elapsedUnknown': 'Duration unknown',
  'subagent.activity.aria': 'Subagent activity',
  'subagent.activity.count': (n, m) => `${n} subagent${n === 1 ? '' : 's'} (${m} running)`,
  'subagent.originStep.label': 'Origin step',
  'subagent.originStep.none': 'No origin step',
  'subagent.originStep.step': (seq) => `From step ${seq}`,
  'subagent.originStep.unknown': 'Origin step unknown',
  'subagent.status.idle': 'Idle',
  'subagent.status.queued': 'Queued',
  'subagent.status.running': 'Running',
  'subagent.status.waiting_approval': 'Waiting for approval',
  'subagent.status.succeeded': 'Succeeded',
  'subagent.status.failed': 'Failed',
  'subagent.status.cancelled': 'Cancelled',
  'subagent.status.unknown': 'Unknown status',
};

export type SubagentsTextKey = keyof typeof ZH;

export const SUBAGENTS_TEXTS_ZH = ZH;
export const SUBAGENTS_TEXTS_EN = EN;

export function subagentsT(
  key: SubagentsTextKey,
  ...args: (string | number | boolean)[]
): string {
  const table: Record<string, TextEntry> = getRendererLocale() === 'en' ? EN : ZH;
  const entry = table[key] ?? key;
  return typeof entry === 'function' ? String(entry(...args)) : String(entry);
}

const SUBAGENT_STATUS_KEY: Partial<Record<LocalSessionStatus, SubagentsTextKey>> = {
  idle: 'subagent.status.idle',
  queued: 'subagent.status.queued',
  running: 'subagent.status.running',
  waiting_approval: 'subagent.status.waiting_approval',
  succeeded: 'subagent.status.succeeded',
  failed: 'subagent.status.failed',
  cancelled: 'subagent.status.cancelled',
};

/** 真实状态文案；未知 / 脏状态统一走稳定占位，不编造进度。 */
export function subagentsStatusText(status: unknown): string {
  const key = (typeof status === 'string'
    ? SUBAGENT_STATUS_KEY[status as LocalSessionStatus]
    : undefined) ?? 'subagent.status.unknown';
  return subagentsT(key);
}

/** 毫秒 → 稳定时长文案；null / 非法值统一占位，不读系统时钟。 */
export function subagentsDurationText(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return subagentsT('subagent.directory.elapsedUnknown');
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  const value = hours > 0 ? `${hours}h ${minutes}m` : minutes > 0 ? `${minutes}m ${rest}s` : `${rest}s`;
  return subagentsT('subagent.directory.elapsed', value);
}
