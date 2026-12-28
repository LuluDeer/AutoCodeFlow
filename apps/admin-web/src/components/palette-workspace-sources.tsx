/**
 * CommandPalette 企业工作台实时检索源（数字员工 / 会话全文检索 / 团队运行预设 / 待我审批）。
 *
 * 设计纪律：
 *   1. 复用既有对普通用户开放的后端读面：
 *      - GET /api/employee-desk
 *      - GET /api/agent/session-query/search?q=...（辅以缓存的 /api/workbench/sessions 补全标题）
 *      - GET /api/run-presets
 *      - GET /api/agent/approvals/pending
 *   2. 全部携带 `skipGlobalToast: true` 与 `skipRetry: true`，单路失败或无权限时静默降级为空，
 *      不弹全局错误 toast、不阻塞其他分组、不影响既有运维检索体验。
 */
import { Fragment } from 'react';
import type { Dispatch, MutableRefObject, ReactNode, SetStateAction } from 'react';
import type { TFunction } from 'i18next';
import {
  AppstoreOutlined,
  AuditOutlined,
  ClusterOutlined,
  HistoryOutlined,
  HomeOutlined,
  MessageOutlined,
  PlusOutlined,
  RobotOutlined,
  RocketOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { client } from '../api/client';
import type { EmployeeDeskItem, EmployeeDeskList } from '../api/employee-desk';
import type { AgentPendingApprovalRow, AgentPendingApprovalsResponse } from '../api/agent';
import type { RunPreset } from '../pages/run-presets/types';
import { employeeWorkbenchHash } from '../routes/workbench-employee-link';
import type { EntityKind, PaletteItem, SearchResults } from './palette-sections';

/** 跨会话全文检索单条命中（对齐 GET /api/agent/session-query/search）。 */
export interface SessionQueryPaletteHit {
  sessionId: string;
  seq: number;
  role: string;
  toolName: string | null;
  snippet: string;
  createdAt: string;
  /** 由服务端或最近会话标题缓存补齐的会话标题。 */
  sessionTitle?: string | null;
}

interface SessionQueryApiResponse {
  items?: Array<{
    sessionId: string;
    seq: number;
    role: string;
    toolName?: string | null;
    snippet: string;
    createdAt: string;
    sessionTitle?: string | null;
    title?: string | null;
  }>;
  nextCursor?: string | null;
  total?: number;
}

interface RunPresetApiPage {
  items?: RunPreset[];
  total?: number;
}

interface WorkbenchSessionSummaryRow {
  sessionId?: string;
  id?: string;
  title?: string | null;
}

interface WorkbenchSessionSummaryPage {
  items?: WorkbenchSessionSummaryRow[];
  data?: WorkbenchSessionSummaryRow[];
}

export interface PaletteWorkspaceLabels {
  sessionGroup: string;
  pendingApprovalGroup: string;
  employeeGroup: string;
  runPresetGroup: string;
  visibilityTeam: string;
  visibilityPrivate: string;
  targetSop: string;
  targetTaskTemplate: string;
  stepPrefix: (seq: number) => string;
  sessionFallbackTitle: (shortId: string, seq: number) => string;
  roleLabels: Record<string, string>;
}

const PRESET_INTENT_KEYWORDS = new Set(['预设', '运行预设', '团队预设', 'preset', 'presets', 'run preset', 'run-preset']);
const APPROVAL_INTENT_KEYWORDS = new Set(['审批', '待审批', '待我审批', '批准', 'approval', 'approvals', 'approve', 'pending']);
const EMPLOYEE_INTENT_KEYWORDS = new Set(['员工', '数字员工', '助手', 'employee', 'employees', 'digital employee']);

export function isPresetIntentKeyword(kwLower: string): boolean {
  return PRESET_INTENT_KEYWORDS.has(kwLower);
}

export function isApprovalIntentKeyword(kwLower: string): boolean {
  return APPROVAL_INTENT_KEYWORDS.has(kwLower);
}

export function isEmployeeIntentKeyword(kwLower: string): boolean {
  return EMPLOYEE_INTENT_KEYWORDS.has(kwLower);
}

/** 根据当前语言生成企业工作台分组文案（zh/en 双语，既有 shell 词条优先复用 t()）。 */
export function getWorkspacePaletteLabels(language: string | undefined, t: TFunction): PaletteWorkspaceLabels {
  const isZh = (language ?? '').toLowerCase().startsWith('zh');
  return {
    employeeGroup: t('nav.employees'),
    runPresetGroup: t('nav.runPresets'),
    sessionGroup: isZh ? '会话全文检索' : 'Session search',
    pendingApprovalGroup: isZh ? '待我审批' : 'Pending approvals',
    visibilityTeam: isZh ? '团队共享' : 'Team',
    visibilityPrivate: isZh ? '私有' : 'Private',
    targetSop: 'SOP',
    targetTaskTemplate: isZh ? '任务模板' : 'Task template',
    stepPrefix: (seq: number) => (isZh ? `第 ${seq} 步` : `Step #${seq}`),
    sessionFallbackTitle: (shortId: string, seq: number) =>
      isZh ? `会话 ${shortId} · 第 ${seq} 步` : `Session ${shortId} · #${seq}`,
    roleLabels: isZh
      ? { user: '用户', assistant: '助手', tool: '工具', system: '系统' }
      : { user: 'User', assistant: 'Assistant', tool: 'Tool', system: 'System' },
  };
}

/** 路由解析：统一所有 8 类实体条目的回车 / 点击直达路径。 */
export function resolvePaletteTarget(kind: EntityKind, item: PaletteItem): string {
  switch (kind) {
    case 'employee':
      return `/workbench${employeeWorkbenchHash(item.id)}`;
    case 'session':
      return `/workbench?session=${encodeURIComponent(item.id)}`;
    case 'runPreset':
      return `/run-presets?presetId=${encodeURIComponent(item.id)}&run=1`;
    case 'pendingApproval': {
      const qs = new URLSearchParams({
        sections: 'agentApprovals',
        approvalKey: item.approvalKey ?? item.id,
      });
      if (item.sessionId) qs.set('sessionId', item.sessionId);
      return `/inbox?${qs.toString()}`;
    }
    case 'task':
      return `/tasks/${item.id}`;
    case 'executor':
      return `/executors/${item.id}`;
    case 'application':
      return `/applications/${item.id}`;
    case 'execution':
    default:
      return `/tasks/${item.taskId}/executions/${item.id}`;
  }
}

/** 渲染会话全文检索摘要，把后端返回的 `[[命中词]]` 渲染为高亮片段（纯文本安全拆分）。 */
export function renderSnippetHighlight(
  text: string,
  highlightBg: string,
  highlightColor: string,
): ReactNode {
  if (!text.includes('[[')) return text;
  const parts = text.split(/(\[\[[^\]]+\]\])/g);
  return parts.map((part, idx) => {
    if (part.startsWith('[[') && part.endsWith(']]') && part.length > 4) {
      return (
        <mark
          key={idx}
          style={{
            background: highlightBg,
            color: highlightColor,
            padding: '0 2px',
            borderRadius: 3,
            fontWeight: 600,
          }}
        >
          {part.slice(2, -2)}
        </mark>
      );
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
}

/** 拉取当前用户已授权的数字员工列表（静默容错）。 */
export async function fetchPaletteEmployees(signal?: AbortSignal): Promise<EmployeeDeskItem[]> {
  try {
    const res = await client.get<EmployeeDeskList>('/employee-desk', {
      params: { page: 1, pageSize: 50 },
      signal,
      skipGlobalToast: true,
      skipRetry: true,
    });
    return Array.isArray(res?.data) ? res.data : [];
  } catch {
    return [];
  }
}

/** 拉取当前用户最近工作台会话标题映射（静默容错，用于补全全文检索命中的会话标题）。 */
export async function fetchPaletteSessionTitleMap(
  signal?: AbortSignal,
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const res = await client.get<WorkbenchSessionSummaryPage>('/workbench/sessions', {
      params: { page: 1, pageSize: 50 },
      signal,
      skipGlobalToast: true,
      skipRetry: true,
    });
    const rows = Array.isArray(res?.items) ? res.items : Array.isArray(res?.data) ? res.data : [];
    for (const row of rows) {
      const sid = row.sessionId ?? row.id;
      const title = typeof row.title === 'string' ? row.title.trim() : '';
      if (sid && title) map.set(sid, title);
    }
  } catch {
    /* 静默降级：无标题缓存时回落会话短标识 */
  }
  return map;
}

/** 调用 GET /api/agent/session-query/search?q=...，按会话去重并补齐标题（静默容错）。 */
export async function fetchPaletteSessionHits(
  kw: string,
  titleMap: ReadonlyMap<string, string>,
  signal?: AbortSignal,
): Promise<{ items: SessionQueryPaletteHit[]; total: number }> {
  try {
    const res = await client.get<SessionQueryApiResponse>('/agent/session-query/search', {
      params: { q: kw, limit: 15 },
      signal,
      skipGlobalToast: true,
      skipRetry: true,
    });
    const rawItems = Array.isArray(res?.items) ? res.items : [];
    const seen = new Set<string>();
    const deduped: SessionQueryPaletteHit[] = [];
    for (const row of rawItems) {
      if (!row?.sessionId || seen.has(row.sessionId)) continue;
      seen.add(row.sessionId);
      const resolvedTitle =
        row.sessionTitle?.trim() || row.title?.trim() || titleMap.get(row.sessionId) || null;
      deduped.push({
        sessionId: row.sessionId,
        seq: row.seq,
        role: row.role,
        toolName: row.toolName ?? null,
        snippet: row.snippet ?? '',
        createdAt: row.createdAt ?? '',
        sessionTitle: resolvedTitle,
      });
    }
    return { items: deduped, total: typeof res?.total === 'number' ? res.total : deduped.length };
  } catch {
    return { items: [], total: 0 };
  }
}

/** 调用 GET /api/run-presets 检索团队与个人运行预设（静默容错）。 */
export async function fetchPaletteRunPresets(
  kw: string,
  signal?: AbortSignal,
): Promise<{ items: RunPreset[]; total: number }> {
  try {
    const kwLower = kw.trim().toLowerCase();
    const params: Record<string, string | number> = { page: 1, pageSize: 20 };
    if (!isPresetIntentKeyword(kwLower)) {
      params.keyword = kw;
    }
    const res = await client.get<RunPresetApiPage>('/run-presets', {
      params,
      signal,
      skipGlobalToast: true,
      skipRetry: true,
    });
    const items = Array.isArray(res?.items) ? res.items : [];
    return { items, total: typeof res?.total === 'number' ? res.total : items.length };
  } catch {
    return { items: [], total: 0 };
  }
}

/** 调用 GET /api/agent/approvals/pending 拉取待我审批条目（静默容错）。 */
export async function fetchPalettePendingApprovals(
  signal?: AbortSignal,
): Promise<{ items: AgentPendingApprovalRow[]; total: number }> {
  try {
    const res = await client.get<AgentPendingApprovalsResponse>('/agent/approvals/pending', {
      params: { limit: 30 },
      signal,
      skipGlobalToast: true,
      skipRetry: true,
    });
    const items = Array.isArray(res?.items) ? res.items : [];
    const total = typeof res?.total === 'number' ? res.total : items.length;
    return { items, total };
  } catch {
    return { items: [], total: 0 };
  }
}

/** 一次派发四路企业工作台检索（员工 / 会话全文 / 运行预设 / 待审批），单路静默容错落库。 */
export function dispatchWorkspaceSearch(options: {
  kw: string;
  signal: AbortSignal;
  alive: () => boolean;
  sessionTitlesRef: MutableRefObject<Promise<Map<string, string>> | null>;
  setResults: Dispatch<SetStateAction<SearchResults>>;
}): void {
  const { kw, signal, alive, sessionTitlesRef, setResults } = options;

  void fetchPaletteEmployees(signal).then((items) => {
    if (!alive()) return;
    setResults((prev) => ({ ...prev, employee: { status: 'ok', items } }));
  });

  if (!sessionTitlesRef.current) {
    sessionTitlesRef.current = fetchPaletteSessionTitleMap();
  }
  const titlePromise = sessionTitlesRef.current;
  void fetchPaletteSessionHits(kw, new Map(), signal).then((hitPage) => {
    if (!alive()) return;
    setResults((prev) => ({ ...prev, session: { status: 'ok', items: hitPage.items } }));
    if (hitPage.items.length === 0) return;
    void titlePromise.then((titleMap) => {
      if (!alive() || titleMap.size === 0) return;
      setResults((prev) => ({
        ...prev,
        session: {
          ...prev.session,
          items: prev.session.items.map((item) => ({
            ...item,
            sessionTitle: item.sessionTitle || titleMap.get(item.sessionId) || null,
          })),
        },
      }));
    });
  });

  void fetchPaletteRunPresets(kw, signal).then((page) => {
    if (!alive()) return;
    setResults((prev) => ({ ...prev, runPreset: { status: 'ok', items: page.items } }));
  });

  void fetchPalettePendingApprovals(signal).then((page) => {
    if (!alive()) return;
    setResults((prev) => ({ ...prev, pendingApproval: { status: 'ok', items: page.items } }));
  });
}

/** 各分组对应图标（统一收口：动作/页面/工作台四组/运维四组）。 */
export const PALETTE_GROUP_ICON: Record<EntityKind, ReactNode> = {
  action: <PlusOutlined />,
  page: <HomeOutlined />,
  employee: <RobotOutlined />,
  session: <MessageOutlined />,
  runPreset: <RocketOutlined />,
  pendingApproval: <AuditOutlined />,
  task: <ThunderboltOutlined />,
  execution: <HistoryOutlined />,
  executor: <ClusterOutlined />,
  application: <AppstoreOutlined />,
};

/** 根据分组 kind 取展示标题（静态字面量 i18n 键 + 工作台双语标签）。 */
export function resolveGroupTitle(
  kind: EntityKind,
  workspaceLabels: PaletteWorkspaceLabels,
  t: TFunction,
): string {
  switch (kind) {
    case 'action':
      return t('palette.group.action');
    case 'page':
      return t('palette.group.pages');
    case 'employee':
      return workspaceLabels.employeeGroup;
    case 'session':
      return workspaceLabels.sessionGroup;
    case 'runPreset':
      return workspaceLabels.runPresetGroup;
    case 'pendingApproval':
      return workspaceLabels.pendingApprovalGroup;
    case 'task':
      return t('palette.group.task');
    case 'execution':
      return t('palette.group.execution');
    case 'executor':
      return t('palette.group.executor');
    case 'application':
      return t('palette.group.application');
  }
}

