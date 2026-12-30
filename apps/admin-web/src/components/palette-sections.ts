/**
 * CommandPalette 的分组归并纯数据层（无 hook、无 setState、无跳转、无 JSX）。
 *
 * 从 CommandPalette.tsx 外提：分组归并是确定性派生数据，与交互状态解耦；
 * 组件体只保留请求编排、键盘导航与渲染。类型与空态常量一并落在这里，
 * 供组件与本文件双向复用，避免组件文件继续膨胀（体量棘轮：逐文件只许降）。
 */
import type { ReactNode } from 'react';
// P3-2（2026-10-26 审计）：执行记录行的开始时间此前裸 ISO 串（与全站格式
// 不一致），统一走共享 formatDateTime（locale 跟随 i18n）。
import { formatDateTime } from '../utils/timeFormat';
import type { Task, TaskExecution } from '../api/tasks';
import type { Executor } from '../api/executors';
import type { Application } from '../api/applications';
import type { EmployeeDeskItem } from '../api/employee-desk';
import type { AgentPendingApprovalRow } from '../api/agent';
import type { RunPreset } from '../pages/run-presets/types';
import {
  isApprovalIntentKeyword,
  isEmployeeIntentKeyword,
  isPresetIntentKeyword,
  type PaletteWorkspaceLabels,
  type SessionQueryPaletteHit,
} from './palette-workspace-sources';
import {
  PALETTE_EMPLOYEE_CAPABILITY_SUMMARY_LIMIT,
  PALETTE_ENTRY_LIMIT,
  PALETTE_MAX_PER_GROUP,
} from './palette-limits';

/** 每组最多展示条数（组内截断，不做虚拟滚动） */
export const MAX_PER_GROUP = PALETTE_MAX_PER_GROUP;

/** 面向企业员工的高频工作台分组（单路失败静默降级，不阻塞运维搜索）。 */
type WorkspaceEntityKind = 'employee' | 'session' | 'runPreset' | 'pendingApproval';
/** 既有运维四路分组（保留原有加载中 / 加载失败重试行）。 */
type CoreEntityKind = 'task' | 'execution' | 'executor' | 'application';
/** 有后端结果组的实体类型（action/page 为静态分组，不进 results） */
type EntityResultsKind = WorkspaceEntityKind | CoreEntityKind;
type EntityKind = 'action' | 'page' | EntityResultsKind;

/** 静默容错的工作台分组集合（渲染期不展示空载「搜索中…」占位行，避免 8 组跳动）。 */
const WORKSPACE_ENTITY_KINDS: ReadonlySet<EntityKind> = new Set<WorkspaceEntityKind>([
  'employee',
  'session',
  'runPreset',
  'pendingApproval',
]);

/** 分组渲染顺序：操作 → 管理页面 → 数字员工 → 会话全文 → 运行预设 → 待我审批 → 任务 → 执行记录 → 执行器 → 应用 */
const GROUP_ORDER: EntityKind[] = [
  'action',
  'page',
  'employee',
  'session',
  'runPreset',
  'pendingApproval',
  'task',
  'execution',
  'executor',
  'application',
];

interface PaletteItem {
  key: string;
  id: string;
  title: string;
  description?: string;
  /** execution 跳转需要所属任务 id */
  taskId?: string;
  /** pendingApproval / session 跳转需要所属会话 id */
  sessionId?: string;
  /** pendingApproval 跳转定位审批单 */
  approvalKey?: string;
  /** task 条目按 status 动态附带的行内动作键（触发/暂停/恢复） */
  actions?: TaskActionKind[];
}

/** UI-11 任务行内动作键 */
type TaskActionKind = 'trigger' | 'pause' | 'resume';

/** 静态动作（操作分组，始终可见） */
interface StaticAction {
  key: string;
  /** 与 PaletteItem.id 对齐，供扁平条目占位复用 */
  id: string;
  title: string;
  description: string;
  to?: string;
  /** admin-only 动作（写面后端全链 @Roles(ADMIN)，对齐 ApplicationListPage 门控） */
  adminOnly?: boolean;
  icon: ReactNode;
}

interface GroupResult<T> {
  status: 'idle' | 'loading' | 'ok' | 'error';
  items: T[];
}

interface SearchResults {
  employee: GroupResult<EmployeeDeskItem>;
  session: GroupResult<SessionQueryPaletteHit>;
  runPreset: GroupResult<RunPreset>;
  pendingApproval: GroupResult<AgentPendingApprovalRow>;
  task: GroupResult<Task>;
  execution: GroupResult<TaskExecution>;
  executor: GroupResult<Executor>;
  application: GroupResult<Application>;
}

interface Section {
  kind: EntityKind;
  items: PaletteItem[];
  /**
   * R195（P3-2）：本组**实际命中**的条数（截断**前**的真实数量）。
   * 与 `items.length` 的差 = 被 `.slice(0, MAX_PER_GROUP)` 截掉的部分 ⇒
   * 用来告诉用户「还剩多少、怎么找全」，避免把「只列 5 条」读成「**系统里就这么些**」。
   */
  total?: number;
  /** 静态动作分组专用（kind==='action' | 'page' 时生效） */
  statics?: StaticAction[];
  offset: number;
}

const IDLE_RESULTS: SearchResults = {
  employee: { status: 'idle', items: [] },
  session: { status: 'idle', items: [] },
  runPreset: { status: 'idle', items: [] },
  pendingApproval: { status: 'idle', items: [] },
  task: { status: 'idle', items: [] },
  execution: { status: 'idle', items: [] },
  executor: { status: 'idle', items: [] },
  application: { status: 'idle', items: [] },
};

const LOADING_RESULTS: SearchResults = {
  employee: { status: 'loading', items: [] },
  session: { status: 'loading', items: [] },
  runPreset: { status: 'loading', items: [] },
  pendingApproval: { status: 'loading', items: [] },
  task: { status: 'loading', items: [] },
  execution: { status: 'loading', items: [] },
  executor: { status: 'loading', items: [] },
  application: { status: 'loading', items: [] },
};

const DEFAULT_WORKSPACE_LABELS: PaletteWorkspaceLabels = {
  employeeGroup: 'Digital employees',
  runPresetGroup: 'Run Presets',
  sessionGroup: 'Session search',
  pendingApprovalGroup: 'Pending approvals',
  visibilityTeam: 'Team',
  visibilityPrivate: 'Private',
  targetSop: 'SOP',
  targetTaskTemplate: 'Task template',
  stepPrefix: (seq: number) => `#${seq}`,
  sessionFallbackTitle: (shortId: string, seq: number) => `Session ${shortId} · #${seq}`,
  roleLabels: { user: 'User', assistant: 'Assistant', tool: 'Tool', system: 'System' },
};

/**
 * 把八路搜索结果 + 静态动作/页面导航收成渲染分组（纯计算：无 hook、无 setState、无跳转）。
 */
function computeSections(input: {
  results: SearchResults;
  kwLower: string;
  visibleActions: StaticAction[];
  pageNavActions: StaticAction[];
  workspaceLabels?: PaletteWorkspaceLabels;
}): Section[] {
  const { results, kwLower, visibleActions, pageNavActions } = input;
  const labels = input.workspaceLabels ?? DEFAULT_WORKSPACE_LABELS;
  const contains = (s?: string | null) => !!s && s.toLowerCase().includes(kwLower);
  // R195（P3-2）：每组**命中数**（截断前）——`.slice` 之前先量一次，否则「被截掉多少」
  // 在渲染期就再也算不出来。`hit` 记下命中数并返回**截断后**的数组。
  const matched: Record<EntityKind, number> = {
    action: 0,
    page: 0,
    employee: 0,
    session: 0,
    runPreset: 0,
    pendingApproval: 0,
    task: 0,
    execution: 0,
    executor: 0,
    application: 0,
  };
  const hit = <T,>(kind: EntityKind, arr: T[]): T[] => (
    (matched[kind] = arr.length), arr.slice(0, MAX_PER_GROUP)
  );
  const employeeIntent = isEmployeeIntentKeyword(kwLower);
  const presetIntent = isPresetIntentKeyword(kwLower);
  const approvalIntent = isApprovalIntentKeyword(kwLower);

  const byKind: Record<EntityKind, PaletteItem[]> = {
    action: [],
    page: [],
    employee: hit(
      'employee',
      results.employee.items.filter(
        (e) =>
          employeeIntent ||
          contains(e.name) ||
          contains(e.title) ||
          (e.capabilities ?? []).some((c) => contains(c.label) || contains(c.key)),
      ),
    ).map((e) => {
      const capSummary = (e.capabilities ?? [])
        .slice(0, PALETTE_EMPLOYEE_CAPABILITY_SUMMARY_LIMIT)
        .map((c) => c.label || c.key)
        .filter(Boolean)
        .join(' / ');
      return {
        key: `employee-${e.employeeId}`,
        id: e.employeeId,
        title: e.name,
        description: [e.title, capSummary].filter(Boolean).join(' · ') || undefined,
      };
    }),
    session: hit('session', results.session.items).map((h) => {
      const roleLabel = h.toolName || labels.roleLabels[h.role] || h.role;
      const meta = [roleLabel, h.createdAt ? formatDateTime(h.createdAt) : null]
        .filter(Boolean)
        .join(' · ');
      const title =
        h.sessionTitle?.trim() || labels.sessionFallbackTitle(h.sessionId.slice(0, 8), h.seq);
      return {
        key: `session-${h.sessionId}-${h.seq}`,
        id: h.sessionId,
        sessionId: h.sessionId,
        title,
        description: [h.snippet, meta].filter(Boolean).join(' · ') || undefined,
      };
    }),
    runPreset: hit(
      'runPreset',
      results.runPreset.items.filter(
        (p) => presetIntent || contains(p.name) || contains(p.description) || contains(p.targetKind),
      ),
    ).map((p) => {
      const visLabel = p.visibility === 'team' ? labels.visibilityTeam : labels.visibilityPrivate;
      const kindLabel = p.targetKind === 'sop' ? labels.targetSop : labels.targetTaskTemplate;
      return {
        key: `runPreset-${p.id}`,
        id: p.id,
        title: p.name,
        description: [visLabel, kindLabel, p.description].filter(Boolean).join(' · '),
      };
    }),
    pendingApproval: hit(
      'pendingApproval',
      results.pendingApproval.items.filter(
        (a) =>
          approvalIntent ||
          contains(a.sessionTitle) ||
          contains(a.toolName) ||
          contains(a.reason) ||
          contains(a.approvalKey) ||
          contains(a.preview) ||
          contains(a.sessionId),
      ),
    ).map((a) => {
      const title = a.sessionTitle?.trim() || a.toolName;
      return {
        key: `pendingApproval-${a.approvalKey}`,
        id: a.approvalKey,
        approvalKey: a.approvalKey,
        sessionId: a.sessionId,
        title,
        description:
          [
            a.sessionTitle?.trim() ? a.toolName : null,
            a.reason,
            a.createdAt ? formatDateTime(a.createdAt) : null,
          ]
            .filter(Boolean)
            .join(' · ') || undefined,
      };
    }),
    task: hit(
      'task',
      results.task.items.filter((t) => contains(t.name) || contains(t.description)),
    ).map((t) => ({
      key: `task-${t.id}`,
      id: t.id,
      title: t.name,
      description: [t.status, t.triggerType].filter(Boolean).join(' · '),
      // UI-11 行内动作：触发不限 status（对齐 TaskListPage 列表按钮）；
      // 暂停/恢复按 status 二选一（active→暂停，paused→恢复）
      actions: t.status === 'paused' ? ['trigger', 'resume'] : ['trigger', 'pause'],
    })),
    execution: hit(
      'execution',
      results.execution.items.filter((x) => contains(x.taskName) || contains(x.id)),
    ).map((x) => ({
      key: `execution-${x.id}`,
      id: x.id,
      taskId: x.taskId,
      title: x.taskName || x.taskId,
      // P3-2：startTime 此前裸 ISO 串（如 `failed · 2026-10-25T15:35:00.014Z`），
      // 与全站时间格式不一致——统一 formatDateTime（locale 跟随 i18n）。
      description: [x.status, x.startTime ? formatDateTime(x.startTime) : null]
        .filter(Boolean)
        .join(' · '),
    })),
    executor: hit(
      'executor',
      results.executor.items.filter((e) => contains(e.appName) || contains(e.address)),
    ).map((e) => ({
      key: `executor-${e.id}`,
      id: e.id,
      title: e.appName,
      description: [e.address, e.status].filter(Boolean).join(' · '),
    })),
    application: hit(
      'application',
      results.application.items.filter((a) => contains(a.name) || contains(a.description)),
    ).map((a) => ({
      key: `application-${a.id}`,
      id: a.id,
      title: a.name,
      description: a.description || a.version,
    })),
  };
  let offset = 0;
  return GROUP_ORDER.map((kind) => {
    const section: Section = {
      kind,
      items: byKind[kind],
      // R195（P3-2）：命中数（截断前）——给「组内截断提示」用。
      total: matched[kind],
      // 操作分组 = 始终可见的主操作；管理页面分组 = 全部可达静态页面
      statics: kind === 'action' ? visibleActions : kind === 'page' ? pageNavActions : undefined,
      offset,
    };
    offset += byKind[kind].length;
    return section;
  });
}

/** 单一条目模型：全面板最多 120 条，按稳定 id 去重，常用命令永不被裁掉。 */
const ENTRY_LIMIT = PALETTE_ENTRY_LIMIT;
const COMMON_ENTRY_IDS: ReadonlySet<string> = new Set([
  'action:new-task', 'action:new-application',
  'page:/workbench', 'page:/tasks', 'page:/inbox', 'page:/dashboard',
]);

function stableEntryId(kind: EntityKind, action: StaticAction | undefined, item: PaletteItem | undefined): string {
  let id = 'unknown';
  if (action) id = kind === 'action' ? action.id || id : action.to || action.id || id;
  else if (item) id = item.id || item.key || id;
  return `${kind}:${id}`;
}

function applyEntryBudget(sections: Section[]): Section[] {
  const ids = sections.flatMap((s) => [
    ...(s.statics ?? []).map((a) => stableEntryId(s.kind, a, undefined)),
    ...s.items.map((i) => stableEntryId(s.kind, undefined, i)),
  ]);
  const unique = [...new Set(ids)];
  const ordered = [
    ...unique.filter((id) => COMMON_ENTRY_IDS.has(id)),
    ...unique.filter((id) => !COMMON_ENTRY_IDS.has(id)),
  ];
  const keep = new Set(ordered.slice(0, ENTRY_LIMIT));
  let offset = 0;
  return sections.map((s) => {
    const statics = s.statics?.filter((a) => keep.has(stableEntryId(s.kind, a, undefined)));
    const items = s.items.filter((i) => keep.has(stableEntryId(s.kind, undefined, i)));
    const next = { ...s, statics, items, offset };
    offset += (statics?.length ?? 0) + items.length;
    return next;
  });
}

export type {
  EntityKind,
  EntityResultsKind,
  CoreEntityKind,
  WorkspaceEntityKind,
  PaletteItem,
  TaskActionKind,
  StaticAction,
  GroupResult,
  SearchResults,
  Section,
};
export {
  GROUP_ORDER,
  WORKSPACE_ENTITY_KINDS,
  IDLE_RESULTS,
  LOADING_RESULTS,
  computeSections,
  applyEntryBudget,
};
