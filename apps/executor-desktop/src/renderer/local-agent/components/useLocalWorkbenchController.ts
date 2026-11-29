/**
 * 本地工作台 controller hook（Round2 C-UI）。
 *
 * 从 LocalWorkbench.tsx 抽出状态/事件订阅/动作编排，让主函数只做 JSX 接线。
 * 文件上下文与连接解锁再切到 useWorkspaceFileContext，保证单函数体 ≤300 行（size-caps）。
 * 所有 IPC 仍走 local-agent/api.ts；缺桥方法按 typeof 守卫降级，错误落页内错误条。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { ipcErrorMessage } from '../../ipc-error';
import { requestTabSwitch } from '../../tab-switch';
// Round10：工作台「去配置本地模型」深链——切 tab 后同步打标并发事件，
// ConfigPage 在你新分区挂载后消费（事件可能比挂载早，标记负责兜底）。
import { localModelConfigEvent, markLocalModelConfigRequested } from '../../pages/config/local-model-form';
import * as api from '../api';
import {
  buildInjectedMessages,
  codeExecutionOff,
  decisionOptions,
  enabledProviders,
  isActiveStatus,
  isRelayModel,
  isUnseenSessionId,
  mergeSessionIntoList,
  pendingApprovals,
  sortSessionsByUpdatedAt,
  sortSteps,
} from '../view-model';
import type {
  ApprovalScope,
  LocalAgentEvent,
  LocalProviderView,
  LocalSession,
  LocalSessionSummary,
} from '../types';
import { RELAY_MODEL_ID } from '../types';
import { t } from './shared';
import type { Decision } from './shared';
import { lt } from '../texts';
import { tSession } from '../texts-session';
import type { FirstRunGuide } from './SessionTimeline';
import { useWorkspaceFileContext } from './useWorkspaceFileContext';

export interface DecisionExtras {
  scope?: ApprovalScope;
  reason?: string;
}

/** 只读当前 electronAPI 的配置方法；缺桥/SSR 时返回 null，调用方走 typeof 守卫。 */
type ConfigBridge = {
  getConfig?: () => Promise<Record<string, unknown>>;
  saveConfig?: (cfg: Record<string, unknown>) => Promise<unknown>;
};

function configBridge(): ConfigBridge | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { electronAPI?: ConfigBridge }).electronAPI ?? null;
}

type DrawerState = 'none' | 'rail' | 'inspector';

/** 把已见 session id 并入集合；纯函数，避免在工作台 hook 内堆行数。 */
function withKnownSessionIds(
  known: ReadonlySet<string>,
  items: readonly { id: string }[],
): Set<string> {
  const next = new Set(known);
  for (const item of items) next.add(item.id);
  return next;
}

/** 删除会话时同步清掉「已见」与「自动选中」痕迹，避免后续事件误判。 */
function forgetSessionId(
  knownRef: { current: Set<string> },
  autoRef: { current: string | null },
  id: string,
): void {
  const next = new Set(knownRef.current);
  next.delete(id);
  knownRef.current = next;
  if (autoRef.current === id) autoRef.current = null;
}

/**
 * localAgent 事件接线：未见 id ⇒ 自动选中（任何来源的 IPC 新建会话）；
 * 已见 id ⇒ 保持原语义，只刷新当前选中会话的 detail。
 */
function applyLocalAgentEvent(
  event: LocalAgentEvent,
  knownIdsRef: { current: Set<string> },
  autoSelectedIdRef: { current: string | null },
  selectedRef: { current: string | null },
  choose: (id: string | null) => void,
  setSessions: Dispatch<SetStateAction<LocalSessionSummary[]>>,
  setDetail: Dispatch<SetStateAction<LocalSession | null>>,
  setDrawer: Dispatch<SetStateAction<DrawerState>>,
): void {
  const shouldAutoSelect = isUnseenSessionId(event.sessionId, knownIdsRef.current);
  knownIdsRef.current = withKnownSessionIds(knownIdsRef.current, [
    { id: event.sessionId }, event.session,
  ]);
  setSessions((prev) => mergeSessionIntoList(prev, event.session));
  if (!shouldAutoSelect) {
    if (event.sessionId === selectedRef.current) setDetail(event.session);
    return;
  }
  // 不碰侧栏 DOM：窗口尺寸/滚动位置都不会让新会话详情漏渲染。
  autoSelectedIdRef.current = event.sessionId;
  choose(event.sessionId);
  setDetail(event.session);
  setDrawer('none');
}

export function useLocalWorkbenchController(active: boolean) {
  const [sessions, setSessions] = useState<LocalSessionSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<LocalSession | null>(null);
  const [providers, setProviders] = useState<LocalProviderView[]>([]);
  const [goal, setGoal] = useState('');
  const [workspace, setWorkspace] = useState('');
  const [model, setModel] = useState('');
  const [message, setMessage] = useState('');
  const [listError, setListError] = useState<string | null>(null);
  const [providerError, setProviderError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actingKey, setActingKey] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<'none' | 'rail' | 'inspector'>('none');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(true);
  const [query, setQuery] = useState('');
  const [showDeleted, setShowDeleted] = useState(false);
  /** bootstrap 读到的一次性权限配置（getAllMasked）；读失败保持 null，execOff 保守为 true。 */
  const [execConfig, setExecConfig] = useState<Record<string, unknown> | null>(null);

  // 事件回调不该随 selectedId 反复重挂：用 ref 读当前选中会话。
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selectedId;
  // IPC（含 E2E/桥直调）新建会话的事件比 React 状态先到；用 ref 记住已见 id，
  // 保证「新会话自动选中」只发生一次，已有会话事件仍只刷新当前选中项。
  const knownSessionIdsRef = useRef<Set<string>>(new Set());
  const autoSelectedIdRef = useRef<string | null>(null);

  const fileCtx = useWorkspaceFileContext(active, selectedId);
  const models = useMemo(() => enabledProviders(providers), [providers]);
  const selectedProvider = models.find((p) => p.id === model) ?? null;
  const activeSession = detail && detail.id === selectedId ? detail : null;
  const approvals = pendingApprovals(activeSession);
  const steps = sortSteps(activeSession?.steps ?? []);
  const bridgeOk = useMemo(() => api.isLocalAgentBridgeAvailable(), []);
  const relayHint = isRelayModel(model) && !fileCtx.relayReady
    ? lt('localWb2.model.relayDisabled')
    : null;
  const execOff = codeExecutionOff(execConfig);
  const sessionViews = sessions as api.LocalSessionView[];
  const visibleSessions = api.filterSessionsByQuery(sessionViews, query);
  const guide: FirstRunGuide = {
    providerDone: models.length > 0 || fileCtx.relayReady,
    workspaceDone: Boolean(workspace.trim()),
    execDone: !execOff,
    goalDone: sessions.length > 0,
  };

  function choose(id: string | null): void {
    selectedRef.current = id;
    setSelectedId(id);
  }

  async function loadDetail(id: string): Promise<void> {
    setDetailError(null);
    try {
      const session = await api.getSession(id);
      setDetail(session);
      if (session) {
        setSessions((prev) => mergeSessionIntoList(prev, session));
        knownSessionIdsRef.current = withKnownSessionIds(knownSessionIdsRef.current, [session]);
      }
    } catch (err) {
      setDetail(null);
      setDetailError(ipcErrorMessage(err));
    }
  }

  /** 读一次权限配置；缺桥或读失败都不阻断会话/provider 加载。 */
  async function loadExecConfig(): Promise<void> {
    const bridge = configBridge();
    if (typeof bridge?.getConfig !== 'function') return;
    try {
      setExecConfig(await bridge.getConfig());
    } catch {
      // 读权限配置失败：execConfig 保持 null，execOff 保守回退 true（只提示）。
    }
  }

  /** 一键把档位写成 standard + sandbox，成功后刷新，失败落错误条。 */
  async function enableStandardExecution(): Promise<void> {
    setActionError(null);
    const bridge = configBridge();
    if (typeof bridge?.getConfig !== 'function' || typeof bridge.saveConfig !== 'function') {
      setActionError(lt('localWb2.exec.enableFailed'));
      return;
    }
    try {
      const current = await bridge.getConfig();
      await bridge.saveConfig({
        ...current,
        agentPermissionProfile: 'standard',
        agentCodeExecution: 'sandbox',
      });
      await loadExecConfig();
    } catch (err) {
      setActionError(ipcErrorMessage(err) || lt('localWb2.exec.enableFailed'));
    }
  }

  async function bootstrap(): Promise<void> {
    setActionError(null);
    void loadExecConfig();
    const [listResult, providerResult] = await Promise.allSettled([
      api.listSessions({ includeDeleted: showDeleted }),
      api.getProviders(),
    ]);
    let firstId: string | null = null;
    if (listResult.status === 'fulfilled') {
      const items = sortSessionsByUpdatedAt(listResult.value);
      setSessions(items);
      knownSessionIdsRef.current = withKnownSessionIds(knownSessionIdsRef.current, items);
      setListError(null);
      firstId = items[0]?.id ?? null;
    } else {
      setSessions([]);
      setListError(ipcErrorMessage(listResult.reason));
    }
    // 若 IPC 新建会话的事件先于本次 list 回来，保留自动选中的新会话，
    // 不被稍旧的列表首项盖回。
    const preferredId = autoSelectedIdRef.current ?? firstId;
    choose(preferredId);
    if (providerResult.status === 'fulfilled') {
      const items = providerResult.value;
      setProviders(items);
      setProviderError(null);
      const usable = enabledProviders(items);
      setModel((prev) => {
        if (prev === RELAY_MODEL_ID) return prev;
        return prev && usable.some((p) => p.id === prev) ? prev : (usable[0]?.id ?? '');
      });
    } else {
      setProviders([]);
      setModel('');
      setProviderError(ipcErrorMessage(providerResult.reason));
    }
    if (preferredId) await loadDetail(preferredId);
    else setDetail(null);
  }

  useEffect(() => {
    if (!active) return;
    void bootstrap();
    // bootstrap 每次渲染都会重建；本 effect 只以 active 为重启条件（页面常驻挂载）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  useEffect(() => {
    if (!active) return;
    return api.subscribeLocalAgentEvent((event) => {
      applyLocalAgentEvent(event, knownSessionIdsRef, autoSelectedIdRef, selectedRef, choose,
        setSessions, setDetail, setDrawer);
    });
  }, [active]);

  async function runAction(
    fallback: string,
    fn: () => Promise<LocalSession>,
    onSuccess: (session: LocalSession) => void,
  ): Promise<void> {
    setActionError(null);
    setBusy(true);
    try {
      const session = await fn();
      setSessions((prev) => mergeSessionIntoList(prev, session));
      knownSessionIdsRef.current = withKnownSessionIds(knownSessionIdsRef.current, [session]);
      onSuccess(session);
    } catch (err) {
      setActionError(ipcErrorMessage(err) || fallback);
    } finally {
      setBusy(false);
    }
  }

  async function create(): Promise<void> {
    const relay = isRelayModel(model);
    if (busy || !goal.trim() || !workspace.trim() || !model || (!relay && !selectedProvider)) return;
    await runAction(
      t('localWb.error.createFailed'),
      () => api.createSession({
        goal: goal.trim(),
        workspaceRoot: workspace.trim(),
        model: relay ? RELAY_MODEL_ID : selectedProvider!.model,
      }),
      (session) => {
        autoSelectedIdRef.current = session.id;
        choose(session.id);
        setDetail(session);
        setGoal('');
        setDrawer('none');
      },
    );
  }

  async function send(): Promise<void> {
    const id = selectedId;
    if (busy || !id || !message.trim()) return;
    const injectedMessages = buildInjectedMessages(fileCtx.selectedPaths);
    await runAction(
      t('localWb.error.sendFailed'),
      () => api.sendMessage({ id, message: message.trim(), injectedMessages }),
      (session) => {
        setDetail(session);
        setMessage('');
        fileCtx.clearSelection();
      },
    );
  }

  async function cancel(): Promise<void> {
    const id = selectedId;
    if (busy || !id) return;
    await runAction(
      t('localWb.error.cancelFailed'),
      () => api.cancel(id),
      (session) => setDetail(session),
    );
  }

  async function decide(key: string, decision: Decision, extras?: DecisionExtras): Promise<void> {
    const id = selectedId;
    if (!id || actingKey !== null) return;
    setActionError(null);
    setActingKey(key);
    try {
      const options = decisionOptions(extras?.scope, extras?.reason);
      const session = await api.decideApproval({ id, key, decision, ...options });
      setSessions((prev) => mergeSessionIntoList(prev, session));
      knownSessionIdsRef.current = withKnownSessionIds(knownSessionIdsRef.current, [session]);
      setDetail(session);
    } catch (err) {
      setActionError(ipcErrorMessage(err) || t('localWb.error.approvalFailed'));
    } finally {
      setActingKey(null);
    }
  }

  /** 列表里点删除：普通会话软删；已删除项走彻底删除（二次确认在 rail）。 */
  async function remove(id: string): Promise<void> {
    if (busy) return;
    const target = sessionViews.find((item) => item.id === id);
    setActionError(null);
    setBusy(true);
    try {
      const result = target?.deletedAt
        ? await api.purgeSession(id)
        : await api.softDeleteSession(id);
      if (!result.deleted) throw new Error(t('localWb.error.deleteRejected'));
      await bootstrap();
      setConfirmDeleteId(null);
      forgetSessionId(knownSessionIdsRef, autoSelectedIdRef, id);
    } catch (err) {
      setActionError(ipcErrorMessage(err) || t('localWb.error.deleteFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function restore(id: string): Promise<void> {
    if (busy) return;
    setActionError(null);
    try {
      const result = await api.restoreSession(id);
      if (!result.restored) throw new Error(t('localWb.error.deleteRejected'));
      await bootstrap();
    } catch (err) {
      setActionError(ipcErrorMessage(err) || t('localWb.error.deleteFailed'));
    }
  }

  async function rename(id: string, title: string): Promise<void> {
    if (busy) return;
    setActionError(null);
    try {
      const clean = await api.renameSession(id, title);
      setSessions((prev) => prev.map((item) => item.id === id ? { ...item, title: clean } : item));
      if (detail?.id === id) setDetail({ ...detail, title: clean });
    } catch (err) {
      setActionError(ipcErrorMessage(err) || tSession('localWb3.session.rename'));
    }
  }

  async function exportOne(id: string): Promise<void> {
    setActionError(null);
    try {
      const data = await api.exportSession(id);
      if (!data) throw new Error(tSession('localWb3.session.exportFailed'));
      api.downloadJsonFile(api.sessionExportFileName(data.title), data);
    } catch (err) {
      setActionError(ipcErrorMessage(err) || tSession('localWb3.session.exportFailed'));
    }
  }

  async function exportAll(): Promise<void> {
    setActionError(null);
    try {
      const exportedAt = new Date().toISOString();
      const items = await Promise.all(sessionViews.map(async (item) => {
        const full = await api.getSession(item.id);
        return full
          ? api.buildSessionExport(full, exportedAt)
          : api.buildSessionExport(item as api.LocalSessionView & { steps: []; approvals: [] }, exportedAt);
      }));
      api.downloadJsonFile(api.overviewExportFileName(new Date(exportedAt)), {
        format: 'auto-code-flow-local-sessions',
        version: 1,
        exportedAt,
        sessions: items,
      });
    } catch (err) {
      setActionError(ipcErrorMessage(err) || tSession('localWb3.session.exportFailed'));
    }
  }

  async function toggleShowDeleted(): Promise<void> {
    const next = !showDeleted;
    setShowDeleted(next);
    setActionError(null);
    try {
      const items = await api.listSessions({ includeDeleted: next });
      setSessions(sortSessionsByUpdatedAt(items));
      if (selectedId && !items.some((item) => item.id === selectedId)) {
        choose(items[0]?.id ?? null);
        if (items[0]) await loadDetail(items[0].id);
        else setDetail(null);
      }
    } catch (err) {
      setActionError(ipcErrorMessage(err) || t('localWb.error.deleteFailed'));
    }
  }

  function guideAction(step: 1 | 2 | 3 | 4): void {
    if (step === 1) openConfig();
    else if (step === 2) void pick();
    else if (step === 3) void enableStandardExecution();
    else document.getElementById('localwb-guide-goal')?.focus();
  }

  async function pick(): Promise<void> {
    setActionError(null);
    try {
      const result = await api.pickWorkspace();
      if (result.path) setWorkspace(result.path);
    } catch (err) {
      setActionError(ipcErrorMessage(err) || t('localWb.error.pickFailed'));
    }
  }

  function openConfig(): void {
    requestTabSwitch('config');
    markLocalModelConfigRequested(window as unknown as Record<string, unknown>);
    window.dispatchEvent(localModelConfigEvent());
  }

  function selectSession(id: string): void {
    // 用户手动点选会话优先：取消尚未落定的自动选中，bootstrap 不再抢回。
    autoSelectedIdRef.current = null;
    choose(id);
    setDrawer('none');
    void loadDetail(id);
  }

  const canSend = Boolean(activeSession && message.trim() && !busy);
  const canCancel = Boolean(activeSession && isActiveStatus(activeSession.status) && !busy);
  const canCreate = Boolean(
    goal.trim() && workspace.trim() && model && !busy &&
    (isRelayModel(model) ? fileCtx.relayReady : Boolean(selectedProvider)),
  );

  return {
    sessions, visibleSessions, query, showDeleted, selectedId, detail, providers, goal, workspace, model, message,
    listError, providerError, detailError, actionError, busy, actingKey, drawer,
    confirmDeleteId, expanded, models, selectedProvider, activeSession, approvals,
    steps, bridgeOk, relayHint, execOff, enableStandardExecution, canSend, canCancel, canCreate,
    guide,
    setGoal, setModel, setMessage, setDrawer, setConfirmDeleteId, setExpanded, setQuery,
    setActionError, choose, loadDetail, bootstrap, create, send, cancel, decide,
    remove, restore, rename, exportOne, exportAll, toggleShowDeleted, guideAction,
    pick, openConfig, selectSession,
    ...fileCtx,
  };
}

export type LocalWorkbenchController = ReturnType<typeof useLocalWorkbenchController>;
