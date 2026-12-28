// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 949 > 900、SessionRail@L721 函数体 301 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 窗口左侧唯一侧栏（S1 UI 切片）：状态机按「状态 / 派生 / 动作」拆成小 hook，
 * 渲染部件在 session-rail-parts / session-row。静态依赖表与既有 selftest 注入表
 * 逐字一致（C1 新增的 employee-attention 共享 store 已同步补进注入表）。
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  cn,
} from '../../ui';
import foxImg from '../../assets/acf-fox.png';
import ModeSwitch from '../../components/shell/ModeSwitch';
import { useEmployeeAttentionBadge } from '../../components/shell/employee-attention';
import ExecutorMetrics from './ExecutorMetrics';
import { useShellChrome } from '../../components/shell/ShellChromeContext';
import type { LocalSessionView, SessionStatusFilter } from '../api';
import { railLoadErrorKeyOf } from '../error-copy';
import { t } from './shared';
import { lt } from '../texts';
import { tSession } from '../texts-session';
import type {
  RailGroup, RailListMode, RailSession, RailSessionFields, RailSortMode, RailViewMode,
} from './rail-organization';
import {
  RailDiagnosticsButton, RailEmptyState, RailFooter, RailHeader,
  RailToolbar, emptyRailReasonOf, focusableIn, handleRailPanelRef, nextSessionIndex, resolveRovingSessionId,
  useRailRuntime,
} from './session-rail-parts';
import {
  groupIdOf, isUnread, loadOrganization, moveIds, projectKeyOfSession, railSessionIndex, reconcileOrder, sameOrder, sortSessions, unreadAtOf,
  type StoredOrganization,
} from './session-rail-ordering';
import { RailChromeFooter, RailLoadingSkeleton } from './session-rail-shell';
import { RailListBody } from './session-rail-list';
import { SessionRow, useStableRowHandlers } from './session-row';
import {
  WORKSPACE_ORDER_STORAGE_KEY, normalizeWorkspaceOrder,
} from '../workspace-order';

type RailRuntime = ReturnType<typeof useRailRuntime>;
type RailNoticeKey = Parameters<RailRuntime['rt']>[0];

export { forkLabelOf, nextSessionIndex, resolveRovingSessionId, emptyRailReasonOf } from './session-rail-parts';
export type { EmptyRailReason } from './session-rail-parts';

/** 工作区本地偏好（名称 / 隐藏 / 分组顺序）；纯本地持久化，无 IPC。 */
function useWorkspacePreferences(): {
  workspaceNames: Record<string, string>;
  setWorkspaceNames: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  hiddenWorkspaces: string[];
  setHiddenWorkspaces: React.Dispatch<React.SetStateAction<string[]>>;
  workspaceOrder: string[];
  changeWorkspaceOrder: (next: string[]) => void;
} {
  const [workspaceNames, setWorkspaceNames] = useState<Record<string, string>>(() => {
    const saved = readStored<Record<string, string>>('acf-wb-workspace-names-v1', {});
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  });
  const [hiddenWorkspaces, setHiddenWorkspaces] = useState<string[]>(() => {
    const saved = readStored<string[]>('acf-wb-workspace-hidden-v1', []);
    return Array.isArray(saved) ? saved.filter((root): root is string => typeof root === 'string') : [];
  });
  const [workspaceOrder, setWorkspaceOrder] = useState<string[]>(() => (
    normalizeWorkspaceOrder(readStored<unknown>(WORKSPACE_ORDER_STORAGE_KEY, []))
  ));
  useEffect(() => { writeStored('acf-wb-workspace-names-v1', workspaceNames); }, [workspaceNames]);
  useEffect(() => { writeStored('acf-wb-workspace-hidden-v1', hiddenWorkspaces); }, [hiddenWorkspaces]);
  useEffect(() => {
    if (workspaceOrder.length === 0) return;
    writeStored(WORKSPACE_ORDER_STORAGE_KEY, workspaceOrder);
  }, [workspaceOrder]);
  function changeWorkspaceOrder(next: string[]): void {
    const normalized = normalizeWorkspaceOrder(next);
    if (normalized.length === 0) return;
    setWorkspaceOrder(normalized);
    writeStored(WORKSPACE_ORDER_STORAGE_KEY, normalized);
  }
  return {
    workspaceNames, setWorkspaceNames, hiddenWorkspaces, setHiddenWorkspaces,
    workspaceOrder, changeWorkspaceOrder,
  };
}

export interface SessionRailProps {
  sessions: LocalSessionView[]; selectedId: string | null; query: string;
  onQueryChange: (value: string) => void; onSelect: (id: string) => void; onNewSession: () => void;
  onRename: (id: string, title: string) => void; onExport: (id: string) => void | Promise<string | null>;
  onAskDelete: (id: string) => void; onCancelDelete: () => void; onRemove: (id: string) => void;
  onRestore: (id: string) => void; confirmDeleteId: string | null; showDeleted: boolean; deletedCount?: number;
  onToggleShowDeleted: () => void; onExportAll: () => void; busy: boolean; loading: boolean;
  listError: string | null; providerError?: string | null; onRetry?: () => void; panelId?: string;
  drawerOpen?: boolean; onClose?: () => void; panelInert?: boolean; panelAriaHidden?: boolean;
  emptyRail?: boolean; showNewSession: boolean; statusFilter: SessionStatusFilter;
  onStatusFilterChange: (value: SessionStatusFilter) => void; collapsed?: boolean; onToggleCollapse?: () => void;
  onAddWorkspace?: () => void;
  /** 已添加但可能还没有会话的工作区目录（来自 recentWorkspaces）。 */
  workspaceRoots?: readonly string[]; onNewSessionInWorkspace?: (root: string) => void;
}

type RailControllerInput = SessionRailProps;

function readStored<T>(key: string, fallback: T): T {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fallback;
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) as T : fallback;
  } catch { return fallback; }
}

function writeStored(key: string, value: unknown): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch { /* 忽略受限环境写入失败 */ }
}

interface RailState {
  renamingId: string | null; renameDraft: string; organization: StoredOrganization;
  view: RailViewMode; listMode: RailListMode; sort: RailSortMode; unreadOnly: boolean;
  activeGroupId: string | null; expanded: Record<string, boolean>; cleared: Record<string, string>;
  overrides: Record<string, RailSessionFields>; archiveSelected: Set<string>; notice: string | null;
  /** 失败 notice 的可重试动作；点击后重发原 RPC（成功/新失败会覆盖）。 */
  noticeRetry: { run: () => void } | null;
  diagnostics: { busy: boolean; message: string | null; supported: boolean };
  setRenamingId: React.Dispatch<React.SetStateAction<string | null>>; setRenameDraft: React.Dispatch<React.SetStateAction<string>>;
  setOrganization: React.Dispatch<React.SetStateAction<StoredOrganization>>; setView: React.Dispatch<React.SetStateAction<RailViewMode>>;
  setSort: React.Dispatch<React.SetStateAction<RailSortMode>>; setUnreadOnly: React.Dispatch<React.SetStateAction<boolean>>;
  setActiveGroupId: React.Dispatch<React.SetStateAction<string | null>>; setExpanded: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  setCleared: React.Dispatch<React.SetStateAction<Record<string, string>>>; setOverrides: React.Dispatch<React.SetStateAction<Record<string, RailSessionFields>>>;
  setArchiveSelected: React.Dispatch<React.SetStateAction<Set<string>>>; setNotice: React.Dispatch<React.SetStateAction<string | null>>;
  setNoticeRetry: React.Dispatch<React.SetStateAction<{ run: () => void } | null>>;
  setDiagnostics: React.Dispatch<React.SetStateAction<{ busy: boolean; message: string | null; supported: boolean }>>;
  setListMode: (value: RailListMode) => void;
}

/** 统一 notice 口径：写文案时同步挂上/清掉重试动作，避免文案与按钮错位。 */
function setRailNotice(state: RailState, text: string | null, retry?: () => void): void {
  state.setNotice(text);
  state.setNoticeRetry(text !== null && retry ? { run: retry } : null);
}

function useRailState(input: RailControllerInput, canDiagnostics: boolean): RailState {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [organization, setOrganization] = useState<StoredOrganization>(() => loadOrganization(readStored));
  const [view, setView] = useState<RailViewMode>('all');
  const [listMode, setListMode] = useState<RailListMode>(() => {
    const value = readStored<string>('acf-wb-rail-grouping', 'project');
    return value === 'recent' || value === 'timeline' ? value : 'project';
  });
  const [sort, setSort] = useState<RailSortMode>('updated');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [cleared, setCleared] = useState<Record<string, string>>({});
  const [overrides, setOverrides] = useState<Record<string, RailSessionFields>>({});
  const [archiveSelected, setArchiveSelected] = useState<Set<string>>(() => new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeRetry, setNoticeRetry] = useState<{ run: () => void } | null>(null);
  const [diagnostics, setDiagnostics] = useState<{ busy: boolean; message: string | null; supported: boolean }>({
    busy: false, message: null, supported: false,
  });

  useEffect(() => { writeStored('acf-wb-rail-groups-v1', organization.groups); }, [organization.groups]);
  useEffect(() => { writeStored('acf-wb-rail-membership-v1', organization.membership); }, [organization.membership]);
  useEffect(() => { writeStored('acf-wb-rail-order-v1', organization.order); }, [organization.order]);
  useEffect(() => {
    setExpanded({});
    setArchiveSelected(new Set());
  }, [view, listMode, sort, input.statusFilter, unreadOnly, input.query, activeGroupId]);
  useEffect(() => { setDiagnostics((prev) => ({ ...prev, supported: canDiagnostics })); }, [canDiagnostics]);

  return {
    renamingId, renameDraft, organization, view, listMode, sort, unreadOnly,
    activeGroupId, expanded, cleared, overrides, archiveSelected, notice, noticeRetry, diagnostics,
    setRenamingId, setRenameDraft, setOrganization, setView, setSort, setUnreadOnly,
    setActiveGroupId, setExpanded, setCleared, setOverrides, setArchiveSelected,
    setNotice, setNoticeRetry, setDiagnostics,
    setListMode: (value) => {
      setListMode(value);
      writeStored('acf-wb-rail-grouping', value);
    },
  };
}

interface RailDerived {
  railSessions: RailSession[]; base: RailSession[]; statusCounts: Record<SessionStatusFilter, number>;
  unreadCount: number; visible: RailSession[]; ordered: RailSession[]; pinned: RailSession[];
  rest: RailSession[]; queuedPositions: Map<string, number>;
  rovingId: string | null;
  emptyRailReason: ReturnType<typeof emptyRailReasonOf>; linkSelection: boolean;
}

function useRailDerived(input: RailControllerInput, state: RailState, hiddenWorkspaces: readonly string[]): RailDerived {
  const railSessions = useMemo(() => input.sessions.map((item) => {
    const session = item as RailSession;
    const override = state.overrides[session.id];
    return override ? { ...session, ...override } as RailSession : session;
  }), [input.sessions, state.overrides]);
  const base = useMemo(() => {
    const hidden = new Set(hiddenWorkspaces);
    return railSessions.filter((item) => {
      if (state.view === 'archived') return item.archived === true;
      if (item.archived) return false;
      if (state.view === 'groups') return groupIdOf(item, state.organization.membership) === state.activeGroupId;
      // 工作区隐藏仅作用于项目桶；置顶、按时间和时间线仍沿用各自的范围。
      return item.pinned || state.listMode !== 'project' || !hidden.size
        || !hidden.has((item.workspaceRoot || '').replace(/[\\/]+$/, '') || '__default_workspace__');
    });
  }, [railSessions, state.view, state.activeGroupId, state.organization.membership, state.listMode, hiddenWorkspaces]);
  const statusCounts = useMemo(() => {
    const counts: Record<SessionStatusFilter, number> = {
      all: base.length, waiting_approval: 0, failed: 0, succeeded: 0,
    };
    for (const item of base) {
      if (item.status === 'waiting_approval' || item.status === 'failed' || item.status === 'succeeded') counts[item.status] += 1;
    }
    return counts;
  }, [base]);
  const unreadCount = useMemo(() => base.filter((item) => isUnread(item, state.cleared)).length, [base, state.cleared]);
  const visible = useMemo(() => {
    const filtered = input.statusFilter === 'all' ? base : base.filter((item) => item.status === input.statusFilter);
    return state.unreadOnly ? filtered.filter((item) => isUnread(item, state.cleared)) : filtered;
  }, [base, input.statusFilter, state.unreadOnly, state.cleared]);
  const ordered = useMemo(
    () => sortSessions(visible, state.sort, state.organization.order),
    [visible, state.sort, state.organization.order],
  );
  const pinned = useMemo(() => ordered.filter((item) => item.pinned === true), [ordered]);
  const rest = useMemo(() => ordered.filter((item) => item.pinned !== true), [ordered]);
  const queuedPositions = useMemo(() => {
    const map = new Map<string, number>();
    let count = 0;
    for (const item of visible) if (item.status === 'queued') map.set(item.id, ++count);
    return map;
  }, [visible]);
  const rovingId = resolveRovingSessionId(ordered, input.selectedId);
  const emptyRailReason = emptyRailReasonOf({
    firstRun: Boolean(input.emptyRail),
    query: input.query,
    statusFilter: input.statusFilter,
    hasLoadError: Boolean(input.listError || input.providerError),
  });
  const linkSelection = !input.drawerOpen && !input.panelAriaHidden && !!input.selectedId;

  useEffect(() => {
    if (!linkSelection || visible.length === 0 || visible.some((item) => item.id === input.selectedId)) return;
    input.onSelect(visible[0].id);
  }, [linkSelection, visible, input.selectedId, input.onSelect]);
  useEffect(() => {
    // 搜索结果只是子集，不能用它覆盖其他会话的手动顺序。
    if (input.query.trim()) return;
    const order = reconcileOrder(railSessions, state.organization.order);
    if (sameOrder(order, state.organization.order)) return;
    state.setOrganization((prev) => ({ ...prev, order }));
  }, [input.query, railSessions, state.organization, state.setOrganization]);

  return {
    railSessions, base, statusCounts, unreadCount, visible, ordered, pinned, rest,
    queuedPositions, rovingId, emptyRailReason, linkSelection,
  };
}

interface RailCoreActions {
  handleSelect: (id: string) => void; changeStatusFilter: (value: SessionStatusFilter) => void;
  changeListMode: (mode: RailListMode) => void; beginRename: (item: LocalSessionView) => void;
  commitRename: () => void; cancelRename: () => void;
  moveSessionFocus: (event: React.KeyboardEvent<HTMLButtonElement>, id: string) => void;
  handlePin: (id: string, value: boolean) => void; handleArchive: (id: string, value: boolean) => void;
  handleRestoreArchive: (id: string) => void; handleSetGroup: (id: string, value: string | null) => void;
  handleDiagnostics: () => void;
}

function useRailCoreActions(
  input: RailControllerInput,
  state: RailState,
  derived: RailDerived,
  runtime: ReturnType<typeof useRailRuntime>,
  can: { pin: boolean; archive: boolean; group: boolean; diagnostics: boolean },
): RailCoreActions {
  const { rt } = runtime;
  async function invokeRpc(
    operation: (() => Promise<{ ok: boolean; unsupported?: boolean }>) | null,
    failKey: RailNoticeKey,
    onSuccess?: () => void,
  ): Promise<void> {
    if (!operation) { setRailNotice(state, rt('rail.bridgeMissing')); return; }
    // 重试按钮重新执行同一个操作闭包；业务失败与 reject 都留可见文案，绝不静默吞错。
    const retry = (): void => { void invokeRpc(operation, failKey, onSuccess); };
    try {
      const result = await operation();
      if (result.unsupported) setRailNotice(state, rt('rail.bridgeMissing'));
      else if (!result.ok) setRailNotice(state, rt(failKey), retry);
      else { setRailNotice(state, null); onSuccess?.(); }
    } catch {
      setRailNotice(state, rt(failKey), retry);
    }
  }

  function handleSelect(id: string): void {
    const marker = unreadAtOf(derived.railSessions.find((item) => item.id === id) as RailSession);
    if (marker) state.setCleared((prev) => ({ ...prev, [id]: marker }));
    input.onSelect(id);
  }

  function changeStatusFilter(value: SessionStatusFilter): void {
    input.onStatusFilterChange(value);
    if (!derived.linkSelection) return;
    const next = value === 'all' ? derived.base : derived.base.filter((item) => item.status === value);
    if (next.length === 0 || next.some((item) => item.id === input.selectedId)) return;
    input.onSelect(next[0].id);
  }

  function changeListMode(mode: RailListMode): void {
    state.setListMode(mode);
  }

  function beginRename(item: LocalSessionView): void {
    state.setRenamingId(item.id);
    state.setRenameDraft(item.title || item.goal || '');
  }
  function commitRename(): void {
    const id = state.renamingId;
    const title = state.renameDraft.trim();
    state.setRenamingId(null);
    if (id && title) input.onRename(id, title);
  }
  function cancelRename(): void { state.setRenamingId(null); }

  function moveSessionFocus(event: React.KeyboardEvent<HTMLButtonElement>): void {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    // 分组可折叠、分页和重排；按实际呈现顺序移动，不选中不可见的历史项。
    const rows = Array.from(event.currentTarget.closest('aside')?.querySelectorAll<HTMLButtonElement>('.wb-session-main') ?? []);
    const current = rows.indexOf(event.currentTarget);
    const next = nextSessionIndex(current, rows.length, event.key);
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    if (next === current) return;
    const target = rows[next];
    target.focus();
    // 抽屉内方向键只预览；Enter 才提交选择并关抽屉。
    const id = target.closest('li')?.dataset.sessionId;
    if (id && !input.drawerOpen) handleSelect(id);
  }

  function handlePin(id: string, value: boolean): void {
    void invokeRpc(
      can.pin && runtime.bridge ? () => runtime.bridge!.setSessionPinnedRpc(id, value) : null,
      value ? 'rail.pin.fail' : 'rail.unpin.fail',
      () => state.setOverrides((prev) => ({ ...prev, [id]: { ...prev[id], pinned: value } })),
    );
  }
  function handleArchive(id: string, value: boolean): void {
    void invokeRpc(
      can.archive && runtime.bridge ? () => runtime.bridge!.setSessionArchivedRpc(id, value) : null,
      value ? 'rail.archive.fail' : 'rail.archive.restoreFail',
      () => state.setOverrides((prev) => ({ ...prev, [id]: { ...prev[id], archived: value } })),
    );
  }
  /** 归档恢复：只处理已归档项，成功才改本地投影并给出可见反馈；失败/缺桥不伪造成功。 */
  function handleRestoreArchive(id: string): void {
    const item = derived.railSessions.find((candidate) => candidate.id === id);
    if (!item || item.archived !== true) return;
    void invokeRpc(
      can.archive && runtime.bridge ? () => runtime.bridge!.setSessionArchivedRpc(id, false) : null,
      'rail.archive.restoreFail',
      () => {
        state.setOverrides((prev) => ({ ...prev, [id]: { ...prev[id], archived: false } }));
        setRailNotice(state, rt('rail.archive.restored'));
      },
    );
  }
  function handleSetGroup(id: string, value: string | null): void {
    void invokeRpc(
      can.group && runtime.bridge ? () => runtime.bridge!.setSessionGroupRpc(id, value) : null,
      'rail.group.fail',
      () => {
        state.setOrganization((prev) => ({ ...prev, membership: { ...prev.membership, [id]: value } }));
        state.setOverrides((prev) => ({ ...prev, [id]: { ...prev[id], groupId: value } }));
      },
    );
  }

  function handleDiagnostics(): void {
    if (!can.diagnostics || !runtime.bridge) {
      state.setDiagnostics({ busy: false, supported: false, message: rt('rail.diagnostics.unsupported') });
      return;
    }
    state.setDiagnostics({ busy: true, supported: true, message: null });
    void runtime.bridge.exportDiagnosticsRpc()
      .then((result) => ({
        busy: false,
        supported: can.diagnostics,
        message: result.unsupported
          ? rt('rail.diagnostics.unsupported')
          : result.canceled
            ? rt('rail.diagnostics.canceled')
            : result.ok ? rt('rail.diagnostics.ok') : rt('rail.diagnostics.fail'),
      }))
      .catch(() => ({ busy: false, supported: can.diagnostics, message: rt('rail.diagnostics.fail') }))
      .then((next) => state.setDiagnostics(next));
  }

  return {
    handleSelect, changeStatusFilter, changeListMode, beginRename, commitRename,
    cancelRename, moveSessionFocus, handlePin, handleArchive, handleRestoreArchive,
    handleSetGroup, handleDiagnostics,
  };
}

interface RailGroupActions {
  handleCreateGroup: (name: string, color: string) => void; handleRenameGroup: (id: string, name: string) => void;
  handleRecolorGroup: (id: string, color: string) => void; handleDeleteGroup: (id: string) => void;
  handleToggleArchive: (id: string) => void;
  handleDeleteArchiveSelected: (ids?: string[]) => void;
}

function useRailGroupActions(
  input: RailControllerInput,
  state: RailState,
  derived: RailDerived,
  canGroup: boolean,
  runtime: ReturnType<typeof useRailRuntime>,
): RailGroupActions {
  const { rt } = runtime;
  function updateGroup(mutate: (groups: RailGroup[]) => RailGroup[]): void {
    state.setOrganization((prev) => ({ ...prev, groups: mutate(prev.groups) }));
  }

  /** 删组后的成员归属同步也走真实 RPC；失败文案与重试都按分组操作给，不借诊断报告。 */
  function resetGroupsRpc(ids: string[]): void {
    if (ids.length === 0 || !canGroup || !runtime.bridge) return;
    const bridge = runtime.bridge;
    const retry = (): void => { resetGroupsRpc(ids); };
    void Promise.all(ids.map((sessionId) => bridge.setSessionGroupRpc(sessionId, null)))
      .then((results) => {
        if (results.some((result) => result.unsupported)) setRailNotice(state, rt('rail.bridgeMissing'));
        else if (results.some((result) => !result.ok)) setRailNotice(state, rt('rail.group.fail'), retry);
        else setRailNotice(state, null);
      })
      .catch(() => setRailNotice(state, rt('rail.group.fail'), retry));
  }

  function handleCreateGroup(name: string, color: string): void {
    const id = `group-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    updateGroup((groups) => [...groups, { id, name, color }]);
    state.setActiveGroupId(id);
  }
  function handleDeleteGroup(id: string): void {
    const affected = derived.railSessions
      .filter((item) => groupIdOf(item, state.organization.membership) === id)
      .map((item) => item.id);
    updateGroup((groups) => groups.filter((group) => group.id !== id));
    state.setOrganization((prev) => {
      const membership = { ...prev.membership };
      for (const sessionId of affected) membership[sessionId] = null;
      return { ...prev, membership };
    });
    state.setOverrides((prev) => {
      const next = { ...prev };
      for (const sessionId of affected) next[sessionId] = { ...next[sessionId], groupId: null };
      return next;
    });
    resetGroupsRpc(affected);
    state.setActiveGroupId(null);
  }
  function handleToggleArchive(id: string): void {
    const next = new Set(state.archiveSelected);
    if (next.has(id)) next.delete(id); else next.add(id);
    state.setArchiveSelected(next);
  }
  /** 批量删除只收 ArchivePanel 当前搜索/排序后可见的选中集；看不见的旧选中保持不动。 */
  function handleDeleteArchiveSelected(ids?: string[]): void {
    const targets = (ids ?? Array.from(state.archiveSelected))
      .filter((id) => state.archiveSelected.has(id));
    if (targets.length === 0) return;
    for (const id of targets) input.onRemove(id);
    state.setArchiveSelected((prev) => {
      const next = new Set(prev);
      for (const id of targets) next.delete(id);
      return next;
    });
  }
  return {
    handleCreateGroup,
    handleRenameGroup: (id, name) => updateGroup((groups) => groups.map((g) => g.id === id ? { ...g, name } : g)),
    handleRecolorGroup: (id, color) => updateGroup((groups) => groups.map((g) => g.id === id ? { ...g, color } : g)),
    handleDeleteGroup,
    handleToggleArchive,
    handleDeleteArchiveSelected,
  };
}

interface RailMoveActions {
  handleMove: (fromId: string, beforeId: string | null) => void;
  handleKeyboardMove: (id: string, direction: -1 | 1) => void;
  handleToggleGroup: (key: string) => void; handleToggleExpand: (key: string) => void;
}

function useRailMoveActions(
  state: RailState,
  derived: RailDerived,
  canReorder: boolean,
  runtime: ReturnType<typeof useRailRuntime>,
): RailMoveActions {
  const { rt } = runtime;
  function handleMove(fromId: string, beforeId: string | null): void {
    const source = derived.railSessions.find((item) => item.id === fromId);
    const target = beforeId ? derived.railSessions.find((item) => item.id === beforeId) : null;
    if (source && target && projectKeyOfSession(source) !== projectKeyOfSession(target)) {
      state.setNotice(rt('rail.move.crossProject'));
      return;
    }
    const moved = moveIds(derived.ordered.map((item) => item.id), fromId, beforeId);
    if (!moved) return;
    state.setOrganization((prev) => {
      const nextOrder = { ...prev.order };
      moved.forEach((id, index) => { nextOrder[id] = index; });
      return { ...prev, order: nextOrder };
    });
    if (!canReorder || !runtime.bridge) {
      setRailNotice(state, rt('rail.bridgeMissing'));
      return;
    }
    function sendReorder(): void {
      void runtime.bridge!.reorderSessionRpc(fromId, beforeId)
        .then((result) => {
          if (result.unsupported) setRailNotice(state, rt('rail.bridgeMissing'));
          else if (!result.ok) setRailNotice(state, rt('rail.move.fail'), sendReorder);
          else setRailNotice(state, null);
        })
        .catch(() => setRailNotice(state, rt('rail.move.fail'), sendReorder));
    }
    sendReorder();
  }
  function handleKeyboardMove(id: string, direction: -1 | 1): void {
    const ids = derived.ordered.map((item) => item.id);
    const index = ids.indexOf(id);
    if (index < 0) return;
    handleMove(id, direction < 0 ? ids[index - 1] ?? null : ids[index + 2] ?? null);
  }
  return {
    handleMove,
    handleKeyboardMove,
    handleToggleGroup: (key) => state.setExpanded((prev) => ({
      ...prev, [`collapsed:${key}`]: !prev[`collapsed:${key}`],
    })),
    handleToggleExpand: (key) => state.setExpanded((prev) => ({ ...prev, [key]: !prev[key] })),
  };
}

interface SessionRailController extends RailDerived {
  state: RailState; canPin: boolean; canArchive: boolean; canGroup: boolean;
  canReorder: boolean; canDiagnostics: boolean; core: RailCoreActions;
  groups: RailGroupActions; move: RailMoveActions;
  setView: (value: RailViewMode) => void; setSort: (value: RailSortMode) => void;
  setUnreadOnly: (value: boolean) => void; setActiveGroupId: (value: string | null) => void;
  setRenameDraft: (value: string) => void;
  handleDrawerKey: (event: React.KeyboardEvent<HTMLElement>) => void;
}

function useSessionRailController(input: RailControllerInput, hiddenWorkspaces: readonly string[]): SessionRailController {
  const runtime = useRailRuntime();
  const canPin = Boolean(runtime.bridge?.hasRailMethod('setSessionPinned'));
  const canArchive = Boolean(runtime.bridge?.hasRailMethod('setSessionArchived'));
  const canGroup = Boolean(runtime.bridge?.hasRailMethod('setSessionGroup'));
  const canReorder = Boolean(runtime.bridge?.hasRailMethod('reorderSession'));
  const canDiagnostics = Boolean(runtime.bridge?.hasRailMethod('exportDiagnosticReport'));
  const state = useRailState(input, canDiagnostics);
  const derived = useRailDerived(input, state, hiddenWorkspaces);
  const core = useRailCoreActions(input, state, derived, runtime, {
    pin: canPin, archive: canArchive, group: canGroup, diagnostics: canDiagnostics,
  });
  const groups = useRailGroupActions(input, state, derived, canGroup, runtime);
  const move = useRailMoveActions(state, derived, canReorder, runtime);

  useEffect(() => {
    if (!input.drawerOpen || typeof document === 'undefined') return undefined;
    const onDocumentKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      input.onClose?.();
    };
    document.addEventListener('keydown', onDocumentKeyDown);
    return () => document.removeEventListener('keydown', onDocumentKeyDown);
  }, [input.drawerOpen, input.onClose]);

  function handleDrawerKey(event: React.KeyboardEvent<HTMLElement>): void {
    if (!input.drawerOpen || event.defaultPrevented) return;
    if (event.key === 'Escape') {
      if (event.nativeEvent?.isComposing || event.nativeEvent?.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      input.onClose?.();
      return;
    }
    if (event.key !== 'Tab') return;
    const node = event.currentTarget;
    const items = focusableIn(node);
    if (items.length === 0) { event.preventDefault(); node.focus(); return; }
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === node)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return {
    ...derived,
    state, canPin, canArchive, canGroup, canReorder, canDiagnostics,
    core, groups, move,
    setView: state.setView,
    setSort: state.setSort,
    setUnreadOnly: state.setUnreadOnly,
    setActiveGroupId: state.setActiveGroupId,
    setRenameDraft: state.setRenameDraft,
    handleDrawerKey,
  };
}

/** 侧栏 notice：失败文案 + 可选重试按钮（按钮只负责重发调用方给的 RPC）。 */
function RailNotice({ notice, retryLabel, onRetry }: {
  notice: string | null;
  retryLabel: string;
  onRetry?: () => void;
}): React.JSX.Element | null {
  if (!notice) return null;
  return (
    <div className="flex items-center gap-2 px-2.5 pb-1 text-ui-xs text-fg-subtle" role="status" data-testid="wb-rail-notice">
      <span className="min-w-0 flex-1 break-words">{notice}</span>
      {onRetry ? (
        <button
          type="button"
          data-testid="wb-rail-notice-retry"
          className="shrink-0 rounded-md border border-border-subtle bg-card px-2 py-0.5 text-ui-xs text-fg-primary cursor-pointer"
          onClick={onRetry}
        >
          {retryLabel}
        </button>
      ) : null}
    </div>
  );
}

/** 会话/模型加载失败卡：去重后单卡片，重试与错误文案同源。 */
function RailLoadError({ text, retryLabel, testId, onRetry }: {
  text: string | null;
  retryLabel: string;
  testId: string;
  onRetry?: () => void;
}): React.JSX.Element | null {
  if (!text) return null;
  return (
    <div
      className="mx-2.5 mt-2 flex items-center justify-between gap-2 rounded-md border border-danger/30 bg-danger-soft/40 px-2.5 py-2 text-ui-xs text-danger"
      role="alert"
      data-testid={testId}
    >
      <span className="min-w-0 break-words">{text}</span>
      {onRetry ? (
        <button
          type="button"
          className="rounded-md border border-border-subtle bg-card px-2 py-0.5 text-ui-xs text-fg-primary cursor-pointer"
          data-testid="wb-provider-retry"
          onClick={onRetry}
        >
          {retryLabel}
        </button>
      ) : null}
    </div>
  );
}

/** 删除工作区确认模态框（替代阻塞式 window.confirm，复用设计系统 Dialog）。 */
function WorkspaceDeleteDialog({
  open,
  title,
  description,
  cancelLabel,
  confirmLabel,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description: string;
  cancelLabel: string;
  confirmLabel: string;
  onClose: () => void;
  onConfirm: () => void;
}): React.JSX.Element | null {
  if (!open) return null;
  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent role="alertdialog" showClose={false} className="max-w-sm p-5" data-testid="wb-workspace-delete-dialog">
        <DialogHeader className="mb-3 pr-0">
          <DialogTitle className="text-base">{title}</DialogTitle>
          <DialogDescription className="text-ui-xs leading-relaxed">{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="mt-4">
          <Button type="button" variant="secondary" size="sm" data-testid="wb-workspace-delete-cancel" onClick={onClose}>
            {cancelLabel}
          </Button>
          <Button type="button" variant="danger" size="sm" data-testid="wb-workspace-delete-confirm" onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function SessionRail(props: SessionRailProps): React.JSX.Element {
  const chrome = useShellChrome();
  // C1：数字员工待办角标（共享 store 读 IPC 推送；null = 未知 → 隐藏）。
  const employeeBadge = useEmployeeAttentionBadge();
  const runtime = useRailRuntime();
  const {
    workspaceNames, setWorkspaceNames, hiddenWorkspaces, setHiddenWorkspaces,
    workspaceOrder, changeWorkspaceOrder,
  } = useWorkspacePreferences();
  const c = useSessionRailController(props, hiddenWorkspaces);
  const {
    sessions, selectedId, query, onQueryChange, onNewSession, onExport, onAskDelete,
    onCancelDelete, onRemove, onRestore, confirmDeleteId, showDeleted, deletedCount = 0,
    onToggleShowDeleted, onExportAll, busy, loading, listError, providerError, onRetry,
    panelId, drawerOpen = false, onClose, panelInert = false, panelAriaHidden = false,
    showNewSession, statusFilter, collapsed = false, onToggleCollapse, onAddWorkspace,
    workspaceRoots = [], onNewSessionInWorkspace,
  } = props;
  const { rt } = runtime;
  const rowHandlers = useStableRowHandlers({
    onSelect: c.core.handleSelect, onBeginRename: c.core.beginRename, onRenameDraftChange: c.setRenameDraft,
    onCommitRename: c.core.commitRename, onCancelRename: c.core.cancelRename,
    onExport, onAskDelete, onRemove, onRestore, onCancelDelete, onNavigate: c.core.moveSessionFocus,
    onPin: c.core.handlePin, onArchive: c.core.handleArchive, onSetGroup: c.core.handleSetGroup,
    onMove: c.move.handleMove, onKeyboardMove: c.move.handleKeyboardMove,
  });
  // R33：railSessions 本身已 memo；索引随之只重建一次，renderRow 不再逐行线性查找。
  const sessionIndex = useMemo(() => railSessionIndex(c.railSessions), [c.railSessions]);

  function renderRow(item: LocalSessionView, tabStop = c.rovingId): React.JSX.Element {
    const session = sessionIndex.get(item.id) ?? (item as RailSession);
    return (
      <SessionRow
        key={item.id}
        item={session}
        query={query}
        selected={selectedId === item.id}
        tabIndex={item.id === tabStop ? 0 : -1}
        queuedPosition={c.queuedPositions.get(item.id)}
        renaming={c.state.renamingId === item.id}
        renameDraft={c.state.renameDraft}
        confirming={confirmDeleteId === item.id}
        busy={busy}
        unread={isUnread(session, c.state.cleared)}
        pinned={session.pinned === true}
        archived={session.archived === true}
        groups={c.state.organization.groups}
        groupId={groupIdOf(session, c.state.organization.membership)}
        canPin={c.canPin}
        canArchive={c.canArchive}
        canGroup={c.canGroup}
        canReorder={c.canReorder && c.state.sort === 'manual'}
        {...rowHandlers}
      />
    );
  }

  const panelProps = {
    id: panelId,
    ref: (node: HTMLElement | null) => handleRailPanelRef(node, drawerOpen),
    tabIndex: drawerOpen ? -1 : undefined,
    inert: panelInert ? true : undefined,
    'aria-hidden': panelAriaHidden ? 'true' : undefined,
    role: drawerOpen ? 'dialog' : undefined,
    'aria-modal': drawerOpen ? true : undefined,
    'aria-label': lt('localWb4.action.sessions'),
    onKeyDown: drawerOpen ? c.handleDrawerKey : undefined,
  } as const;
  const asideClasses = cn(
    'wb-rail flex flex-col select-none overflow-hidden',
    drawerOpen
      ? 'fixed inset-y-0 left-0 z-40 bg-sidebar border-r border-border-subtle shadow-xl'
      : panelAriaHidden
        ? 'fixed inset-y-0 left-0 z-40 -translate-x-full pointer-events-none invisible bg-sidebar border-r border-border-subtle'
        : 'shrink-0 h-full bg-transparent',
  );
  const railLoadErrorKey = railLoadErrorKeyOf(listError, providerError);
  const en = typeof navigator !== 'undefined' && /^en/i.test(navigator.language || '');
  const groupToggleTitle = c.state.listMode === 'project'
    ? (en ? 'Group by project / Group by time (Current: Project)' : '按项目分组 / 按时间分组（当前：按项目）')
    : c.state.listMode === 'recent'
      ? (en ? 'Group by project / Group by time (Current: Time)' : '按项目分组 / 按时间分组（当前：按时间）')
      : (en ? 'Group by project / Group by time / Timeline (Current: Timeline)' : '按项目分组 / 按时间分组 / 时间线（当前：时间线）');
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const [pendingDeleteWorkspace, setPendingDeleteWorkspace] = useState<string | null>(null);
  const searchInputRef = React.useRef<HTMLInputElement | null>(null);
  const localScope = c.state.unreadOnly || c.state.view !== 'all';
  // 主区只知道 query + status。只有这两项仍匹配、左栏局部条件却排空时才给局部恢复。
  const localMiss = localScope && !railLoadErrorKey && c.visible.length === 0
    && (statusFilter === 'all' ? sessions.length > 0 : sessions.some((item) => item.status === statusFilter));
  function resetScope(): void {
    c.setUnreadOnly(false);
    c.setView('all');
  }

  function renameWorkspace(root: string, name: string): void {
    setWorkspaceNames((prev) => ({ ...prev, [root]: name }));
  }
  function copyWorkspacePath(root: string): void {
    const api = window.electronAPI;
    if (typeof api?.writeClipboardText === 'function') {
      void Promise.resolve(api.writeClipboardText(root)).catch(() => undefined);
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(root).catch(() => undefined);
    }
  }
  function openWorkspaceFolder(root: string): void {
    const api = window.electronAPI;
    if (typeof api?.openWorkspaceFolder !== 'function') return;
    void Promise.resolve(api.openWorkspaceFolder({ workspaceRoot: root })).catch(() => undefined);
  }
  function deleteWorkspace(root: string): void {
    setPendingDeleteWorkspace(root);
  }
  function confirmDeleteWorkspace(): void {
    const root = pendingDeleteWorkspace;
    if (!root) return;
    setPendingDeleteWorkspace(null);
    setHiddenWorkspaces((prev) => (prev.includes(root) ? prev : [...prev, root]));
    const api = window.electronAPI;
    if (typeof api?.removeRecentWorkspace === 'function') {
      void Promise.resolve(api.removeRecentWorkspace({ workspaceRoot: root })).catch(() => undefined);
    }
  }
  function archiveWorkspaceSessions(root: string): void {
    const target = root.replace(/[\\/]+$/, '');
    const ids = c.railSessions
      .filter((item) => (item.workspaceRoot || '').replace(/[\\/]+$/, '') === target && item.archived !== true)
      .map((item) => item.id);
    for (const id of ids) c.core.handleArchive(id, true);
  }
  function retryNotice(): void {
    const retry = c.state.noticeRetry;
    if (!retry) return;
    c.state.setNoticeRetry(null);
    retry.run();
  }

  if (loading) return <RailLoadingSkeleton panelProps={panelProps} asideClasses={asideClasses} />;

  return (
    <aside {...panelProps} className={asideClasses} style={{ width: 'var(--wb-rail-width, 256px)' }} data-testid="wb-rail">
      <RailHeader
        foxSrc={foxImg as unknown as string} paletteLabel="⌘K"
        newSessionLabel={lt('localWb4.action.newSession')} dismissLabel={t('localWb.action.dismiss')}
        showNewSession={showNewSession} showPalette={Boolean(chrome)} busy={busy} drawerOpen={drawerOpen}
        onOpenPalette={() => chrome?.onOpenPalette()}
        onNewSession={onNewSession} onClose={onClose}
        modeSwitch={
          <ModeSwitch
            mode="workbench"
            employeeBadge={employeeBadge}
            onSelect={(next) => {
              if (next === 'executor') chrome?.onSelectTab('status');
              else if (next === 'employee') chrome?.onSelectTab('employee');
            }}
          />
        }
      />

      <RailToolbar
        searchInputRef={searchInputRef}
        query={query}
        onQueryChange={onQueryChange}
        searchPlaceholder={tSession('localWb3.search.placeholder')}
        dismissLabel={t('localWb.action.dismiss')}
        groupToggleTitle={groupToggleTitle}
        listMode={c.state.listMode}
        onListModeChange={c.core.changeListMode}
        statusFilter={statusFilter}
        counts={c.statusCounts}
        onStatusFilterChange={c.core.changeStatusFilter}
        deletedCount={deletedCount}
        showDeleted={showDeleted}
        onToggleShowDeleted={onToggleShowDeleted}
        showNewSession={showNewSession}
        busy={busy}
        onNewSession={onNewSession}
        workspaceLabel={lt('localWb4.rail.workspace')}
        addWorkspaceLabel={lt('localWb4.rail.addWorkspace')}
        onAddWorkspace={onAddWorkspace}
        resultCount={c.visible.length}
        groupName={c.state.view === 'groups' ? c.state.organization.groups.find((group) => group.id === c.state.activeGroupId)?.name : undefined}
        onResetScope={localMiss ? resetScope : undefined}
        onFiltersExpandedChange={setFiltersExpanded}
        filtersExpanded={filtersExpanded}
        view={c.state.view}
        onViewChange={c.setView}
        sort={c.state.sort}
        onSortChange={c.setSort}
        canReorder={c.canReorder}
        unreadCount={c.unreadCount}
        unreadOnly={c.state.unreadOnly}
        onUnreadToggle={() => c.setUnreadOnly(!c.state.unreadOnly)}
      />

      <RailNotice notice={c.state.notice} retryLabel={rt('rail.retry')} onRetry={c.state.noticeRetry ? retryNotice : undefined} />
      <RailLoadError
        text={railLoadErrorKey ? lt(railLoadErrorKey) : null}
        retryLabel={lt(providerError && !listError ? 'localWb4.rail.providerRetry' : 'localWb4.action.retry')}
        testId={providerError && !listError ? 'wb-provider-error' : 'wb-rail-load-error'}
        onRetry={onRetry}
      />

      <RailListBody
        pinned={c.pinned}
        rovingId={c.rovingId}
        rest={c.rest}
        filtering={Boolean(query.trim()) || statusFilter !== 'all' || c.state.unreadOnly}
        workspaceRoots={workspaceRoots}
        workspaceNames={workspaceNames}
        hiddenWorkspaces={hiddenWorkspaces}
        onNewSessionInWorkspace={onNewSessionInWorkspace}
        onRenameWorkspace={renameWorkspace}
        onCopyWorkspacePath={copyWorkspacePath}
        onOpenWorkspaceFolder={openWorkspaceFolder}
        onDeleteWorkspace={deleteWorkspace}
        onArchiveWorkspaceSessions={archiveWorkspaceSessions}
        workspaceOrder={workspaceOrder}
        onWorkspaceOrderChange={changeWorkspaceOrder}
        listMode={c.state.listMode}
        sort={c.state.sort}
        view={c.state.view}
        groups={c.state.organization.groups}
        activeGroupId={c.state.activeGroupId}
        expanded={c.state.expanded}
        labels={{
          active: lt('localWb4.rail.active'),
          recent: lt('localWb4.rail.recent'),
          pinned: rt('rail.pinned'),
          top: rt('rail.group.moveToTop'),
          showMore: (n) => rt('rail.showMore', n),
          collapse: rt('rail.collapse'),
          count: (n) => rt('rail.group.memberCount', n),
        }}
        renderRow={renderRow}
        onToggleGroup={c.move.handleToggleGroup}
        onToggleExpand={c.move.handleToggleExpand}
        onSelectGroup={c.setActiveGroupId}
        onCreateGroup={c.groups.handleCreateGroup}
        onRenameGroup={c.groups.handleRenameGroup}
        onRecolorGroup={c.groups.handleRecolorGroup}
        onDeleteGroup={c.groups.handleDeleteGroup}
        canGroup={c.canGroup}
        archived={c.visible}
        archiveSelected={c.state.archiveSelected}
        busy={busy}
        onToggleArchive={c.groups.handleToggleArchive}
        onRestore={c.core.handleRestoreArchive}
        onDeleteArchiveSelected={c.groups.handleDeleteArchiveSelected}
        emptyNode={!localScope && c.visible.length === 0 && c.emptyRailReason !== 'error' ? (
          <RailEmptyState
            reason={c.emptyRailReason}
            drawerSearchRef={drawerOpen ? searchInputRef : undefined}
            query={query}
            statusFilter={statusFilter}
            onQueryChange={onQueryChange}
            onClearFilter={() => c.core.changeStatusFilter('all')}
            onNewSession={onNewSession}
          />
        ) : null}
      />

      <RailFooter
        metrics={<ExecutorMetrics onOpenExecutor={() => chrome?.onSelectTab('status')} />}
        chromeFooter={chrome ? (
          <RailChromeFooter chrome={chrome} collapsed={collapsed} onToggleCollapse={onToggleCollapse} settingsLabel={lt('localWb4.action.settings')} />
        ) : null}
        showDeleted={showDeleted}
        busy={busy}
        sessionCount={sessions.length}
        exportAllLabel={tSession('localWb3.session.exportAll')}
        showDeletedLabel={tSession('localWb3.session.showDeleted')}
        hideDeletedLabel={tSession('localWb3.session.hideDeleted')}
        moreLabel={lt('localWb4.rail.moreActions')}
        advancedLabel={lt('localWb4.aria.advancedOps')}
        onExportAll={onExportAll}
        onToggleShowDeleted={onToggleShowDeleted}
        diagnostics={
          <RailDiagnosticsButton
            busy={c.state.diagnostics.busy}
            supported={c.state.diagnostics.supported}
            message={c.state.diagnostics.message}
            onExport={c.core.handleDiagnostics}
          />
        }
      />

      <WorkspaceDeleteDialog
        open={pendingDeleteWorkspace !== null}
        title={lt('localWb4.rail.workspace.delete')}
        description={lt('localWb4.rail.workspace.deleteConfirm')}
        cancelLabel={lt('localWb.action.cancel')}
        confirmLabel={lt('localWb4.rail.workspace.delete')}
        onClose={() => setPendingDeleteWorkspace(null)}
        onConfirm={confirmDeleteWorkspace}
      />
    </aside>
  );
}
