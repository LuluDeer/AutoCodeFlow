/**
 * D21 后台工作投影：只取当前会话之外的真实活跃会话（queued/running/waiting_approval）。
 * 不新增 IPC、不编造 agent/进度/ETA/子代理数；每条只展示既有会话字段。
 */
import type { LocalSessionStatus, LocalSessionSummary } from '../types';
import { isActiveStatus, workspaceBasename } from '../view-model';
import { isSubsession } from './subagents';

export interface BackgroundWorkItem {
  id: string;
  title: string;
  status: LocalSessionStatus;
  workspaceName: string;
  /** 真实会话带非空 parentId 时为真；只做徽标投影，不编造父子关系。 */
  isSubsession: boolean;
}

export interface BackgroundWorksView {
  items: BackgroundWorkItem[];
  count: number;
}

export const BACKGROUND_WORK_TITLE_MAX = 42;

/** 折叠空白并按码点截断；脏输入一律回落到空标题，由调用方再取 goal。 */
export function clipBackgroundWorkText(raw: unknown, max = BACKGROUND_WORK_TITLE_MAX): string {
  if (typeof raw !== 'string') return '';
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text || !Number.isFinite(max) || max <= 0) return '';
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, Math.floor(max)).join('')}…` : text;
}

export function projectBackgroundWorks(
  sessions: readonly LocalSessionSummary[] | null | undefined,
  selectedId: string | null | undefined,
): BackgroundWorksView {
  const items: BackgroundWorkItem[] = [];
  if (!Array.isArray(sessions)) return { items, count: 0 };
  for (const session of sessions) {
    if (!session || typeof session !== 'object') continue;
    if (typeof session.id !== 'string' || !session.id || session.id === selectedId) continue;
    if (session.deletedAt) continue;
    if (!isActiveStatus(session.status)) continue;
    const title = clipBackgroundWorkText(session.title) || clipBackgroundWorkText(session.goal);
    if (!title) continue;
    items.push({
      id: session.id,
      title,
      status: session.status,
      workspaceName: workspaceBasename(session.workspaceRoot),
      isSubsession: isSubsession(session),
    });
  }
  return { items, count: items.length };
}
