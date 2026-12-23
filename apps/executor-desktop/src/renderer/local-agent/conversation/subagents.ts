/**
 * 派生子会话纯逻辑：目标校验 / 真实子会话列表筛选 / 徽标投影。
 * 只读 LocalSession[Summary].parentId 这一真实字段：不发 IPC、不伪造进度或数量。
 */
import type { LocalSessionStatus, LocalSessionSummary, LocalStep } from '../types';
import type { SubagentsTextKey } from './subagents-texts';

/** 子任务目标上限（码点）；与 api.createSubsession / 输入表单同一口径。 */
export const SUBAGENT_GOAL_MAX = 500;
/** 父会话 id 上限，与主进程 localAgentString('parentId') 一致。 */
export const SUBAGENT_PARENT_ID_MAX = 128;
/** 子会话目录最多展示的真实行数；只截断，不补占位。 */
export const SUBAGENT_DIRECTORY_MAX = 20;
/** 来源步骤 ID 上限；与主进程 localAgentString('originStepId') 同一口径。 */
const SUBAGENT_ORIGIN_STEP_ID_MAX = 128;

/** 文案注入口：默认中文稳定文案；调用方可传 subagentsT 跟随 zh/en locale。 */
export type OriginStepLabeler = (
  key: Extract<SubagentsTextKey, 'subagent.originStep.step' | 'subagent.originStep.unknown'>,
  ...args: (string | number | boolean)[]
) => string;

const DEFAULT_ORIGIN_STEP_LABELER: OriginStepLabeler = (key, ...args) => (
  key === 'subagent.originStep.step'
    ? `来自第 ${String(args[0])} 步`
    : '来源步骤未知'
);

/** 活跃状态闭集，与 view-model.isActiveStatus 同口径；本模块保持纯函数、不依赖 view-model。 */
const ACTIVE_SUBAGENT_STATUSES: readonly LocalSessionStatus[] = ['queued', 'running', 'waiting_approval'];

export type SubagentGoalIssue = 'empty' | 'tooLong';

export interface SubagentGoalResult {
  ok: boolean;
  goal: string;
  issue?: SubagentGoalIssue;
}

/** 折叠首尾空白；非字符串一律回落到空串（脏输入不上屏、不发 IPC）。 */
export function normalizeSubagentGoal(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : '';
}

export function validateSubagentGoal(raw: unknown): SubagentGoalResult {
  const goal = normalizeSubagentGoal(raw);
  if (!goal) return { ok: false, goal: '', issue: 'empty' };
  if (Array.from(goal).length > SUBAGENT_GOAL_MAX) return { ok: false, goal, issue: 'tooLong' };
  return { ok: true, goal };
}

/** 非空字符串才视为有效父 id；超长按主进程口径截断。 */
export function normalizeSubagentParentId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const text = raw.trim();
  return text ? text.slice(0, SUBAGENT_PARENT_ID_MAX) : '';
}

/** 来源步骤锚点归一化；脏值/空白统一收敛成「未提供」，绝不伪造 stepId。 */
function normalizeSubagentOriginStepId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, SUBAGENT_ORIGIN_STEP_ID_MAX);
}

/** 徽标投影的唯一事实源：会话带非空 parentId 即为子会话。 */
export function isSubsession(session: unknown): boolean {
  if (!session || typeof session !== 'object') return false;
  return normalizeSubagentParentId((session as { parentId?: unknown }).parentId) !== '';
}

/** 严格匹配父会话：只有 parentId === 当前会话 id 的真实会话才算「当前会话的子会话」。 */
export function isSubsessionOf(session: unknown, parentId: unknown): boolean {
  const parent = normalizeSubagentParentId(parentId);
  if (!parent || !session || typeof session !== 'object') return false;
  return (session as { parentId?: unknown }).parentId === parent;
}

export interface SubagentSessionRef {
  id: string;
  title: string;
  goal: string;
  status: LocalSessionStatus;
  createdAt: string;
  updatedAt: string;
  /** 父会话 stepId 锚点；旧数据/旧桥缺省，不伪造来源。 */
  originStepId?: string;
}

/**
 * 来源步骤 → 用户可读标签：只用真实 stepId 精确匹配，seq 只负责展示序号。
 * 未知 / 脏值 / 非法 seq 一律走稳定占位，不编造步骤。
 */
export function subagentOriginStepLabel(
  originStepId: unknown,
  steps: readonly LocalStep[] | null | undefined,
  label: OriginStepLabeler = DEFAULT_ORIGIN_STEP_LABELER,
): string {
  const target = normalizeSubagentOriginStepId(originStepId);
  if (!target || !Array.isArray(steps)) return label('subagent.originStep.unknown');
  const step = steps.find((item) => item && typeof item.stepId === 'string' && item.stepId === target);
  const seq = step?.seq;
  if (typeof seq !== 'number' || !Number.isFinite(seq) || seq <= 0) {
    return label('subagent.originStep.unknown');
  }
  return label('subagent.originStep.step', Math.floor(seq));
}

/**
 * 子会话列表：只来自真实 sessions 中 parentId === 当前会话 id 的项；
 * 软删 / 脏 id / 无效父 id 一律排除，空列表不编造占位项。
 */
export function projectSubagentSessions(
  sessions: readonly LocalSessionSummary[] | null | undefined,
  parentId: unknown,
): SubagentSessionRef[] {
  const parent = normalizeSubagentParentId(parentId);
  const out: SubagentSessionRef[] = [];
  if (!parent || !Array.isArray(sessions)) return out;
  for (const session of sessions) {
    if (!session || typeof session !== 'object') continue;
    if (typeof session.id !== 'string' || !session.id || session.deletedAt) continue;
    if ((session as { parentId?: unknown }).parentId !== parent) continue;
    if (out.length >= SUBAGENT_DIRECTORY_MAX) break;
    const originStepId = normalizeSubagentOriginStepId(
      (session as { originStepId?: unknown }).originStepId,
    );
    out.push({
      id: session.id,
      title: typeof session.title === 'string' ? session.title : '',
      goal: typeof session.goal === 'string' ? session.goal : '',
      status: session.status,
      createdAt: typeof session.createdAt === 'string' ? session.createdAt : '',
      updatedAt: typeof session.updatedAt === 'string' ? session.updatedAt : '',
      ...(originStepId ? { originStepId } : {}),
    });
  }
  return out;
}

/** Inspector badge 只数真实活跃子会话（queued / running / waiting_approval）。 */
export function countActiveSubagents(
  refs: readonly Partial<SubagentSessionRef>[] | null | undefined,
): number {
  if (!Array.isArray(refs)) return 0;
  let count = 0;
  for (const ref of refs) {
    if (ref && isActiveSubagentStatus(ref.status)) count += 1;
  }
  return count;
}

/** 只有真实活跃子会话才可取消；终态/脏状态一律按不可取消处理。 */
export function isActiveSubagentStatus(status: unknown): boolean {
  return typeof status === 'string' && ACTIVE_SUBAGENT_STATUSES.includes(status as LocalSessionStatus);
}

/** 时长只由 createdAt / updatedAt 派生：非法时间或时间倒挂返回 null，由文案层给稳定占位。 */
export function subagentElapsedMs(
  ref: Pick<SubagentSessionRef, 'createdAt' | 'updatedAt'> | null | undefined,
): number | null {
  if (!ref) return null;
  const start = Date.parse(ref.createdAt);
  const end = Date.parse(ref.updatedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return end - start;
}

export interface SubagentActivityView {
  items: SubagentSessionRef[];
  count: number;
  activeCount: number;
}

/** 活动条投影：复用直接子会话过滤，计数只取真实活跃状态，不读系统时钟。 */
export function projectSubagentActivity(
  sessions: readonly LocalSessionSummary[] | null | undefined,
  parentId: unknown,
): SubagentActivityView {
  const items = projectSubagentSessions(sessions, parentId);
  return { items, count: items.length, activeCount: countActiveSubagents(items) };
}
