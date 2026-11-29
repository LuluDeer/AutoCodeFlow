/**
 * 本地工作台 controller hook（Round2 C-UI）。
 *
 * 从 LocalWorkbench.tsx 抽出状态/事件订阅/动作编排，让主函数只做 JSX 接线。
 * 文件上下文与连接解锁再切到 useWorkspaceFileContext，保证单函数体 ≤300 行（size-caps）。
 * 所有 IPC 仍走 local-agent/api.ts；缺桥方法按 typeof 守卫降级，错误落页内错误条。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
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
  mergeSessionIntoList,
  pendingApprovals,
  sortSessionsByUpdatedAt,
  sortSteps,
} from '../view-model';
import type { ApprovalScope, LocalProviderView, LocalSession, LocalSessionSummary } from '../types';
import { RELAY_MODEL_ID } from '../types';
import { t } from './shared';
import type { Decision } from './shared';
import { lt } from '../texts';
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
  /** bootstrap 读到的一次性权限配置（getAllMasked）；读失败保持 null，execOff 保守为 true。 */
  const [execConfig, setExecConfig] = useState<Record<string, unknown> | null>(null);

  // 事件回调不该随 selectedId 反复重挂：用 ref 读当前选中会话。
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selectedId;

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

  function choose(id: string | null): void {
    selectedRef.current = id;
    setSelectedId(id);
  }

  async function loadDetail(id: string): Promise<void> {
    setDetailError(null);
    try {
      const session = await api.getSession(id);
      setDetail(session);
      if (session) setSessions((prev) => mergeSessionIntoList(prev, session));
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
      api.listSessions(),
      api.getProviders(),
    ]);
    let firstId: string | null = null;
    if (listResult.status === 'fulfilled') {
      const items = sortSessionsByUpdatedAt(listResult.value);
      setSessions(items);
      setListError(null);
      firstId = items[0]?.id ?? null;
    } else {
      setSessions([]);
      setListError(ipcErrorMessage(listResult.reason));
    }
    choose(firstId);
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
    if (firstId) await loadDetail(firstId);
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
      setSessions((prev) => mergeSessionIntoList(prev, event.session));
      if (event.sessionId === selectedRef.current) setDetail(event.session);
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
      setDetail(session);
    } catch (err) {
      setActionError(ipcErrorMessage(err) || t('localWb.error.approvalFailed'));
    } finally {
      setActingKey(null);
    }
  }

  async function remove(id: string): Promise<void> {
    if (busy) return;
    setActionError(null);
    setBusy(true);
    try {
      const result = await api.deleteSession(id);
      if (!result.deleted) throw new Error(t('localWb.error.deleteRejected'));
      const next = sessions.filter((item) => item.id !== id);
      setSessions(next);
      setConfirmDeleteId(null);
      if (selectedId === id) {
        const nextId = next[0]?.id ?? null;
        choose(nextId);
        if (nextId) await loadDetail(nextId);
        else setDetail(null);
      }
    } catch (err) {
      setActionError(ipcErrorMessage(err) || t('localWb.error.deleteFailed'));
    } finally {
      setBusy(false);
    }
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
    sessions, selectedId, detail, providers, goal, workspace, model, message,
    listError, providerError, detailError, actionError, busy, actingKey, drawer,
    confirmDeleteId, expanded, models, selectedProvider, activeSession, approvals,
    steps, bridgeOk, relayHint, execOff, enableStandardExecution, canSend, canCancel, canCreate,
    setGoal, setModel, setMessage, setDrawer, setConfirmDeleteId, setExpanded,
    setActionError, choose, loadDetail, bootstrap, create, send, cancel, decide,
    remove, pick, openConfig, selectSession,
    ...fileCtx,
  };
}

export type LocalWorkbenchController = ReturnType<typeof useLocalWorkbenchController>;
