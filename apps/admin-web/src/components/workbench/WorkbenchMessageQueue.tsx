/** ALLOW: Wave 60 队列条三态（locked / awaitingReceipt / sendNowSteers）+ 拖拽改序 + 显示文本与编辑原文分离集中在本组件，拆分属独立重构任务。 */
/**
 * Web Workbench in-flight message queue & Steer course-correction panel + hook.
 *
 * - Mode switcher: `queue` (排队追加 / auto-send head after run completes) vs
 *   `steer` (立即插队纠偏 / immediate mid-run injection at next step boundary).
 * - Local queue ops: inline edit, pin to top, move up/down, delete, clear,
 *   pause/resume auto-send, and one-click convert any item to immediate Steer.
 * - Pending Steer status badge tracking dispatched steers awaiting consumption.
 * - Companion hook `useWorkbenchMessageQueue(sessionId, options?)` wired to
 *   `postWorkbenchMessage(sessionId, { content, mode })` by default.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Alert, Badge, Button, Input, Segmented, Tag, Tooltip, Typography, theme } from 'antd';
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  CheckOutlined,
  ClearOutlined,
  CloseOutlined,
  DeleteOutlined,
  EditOutlined,
  InfoCircleOutlined,
  OrderedListOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  SendOutlined,
  ThunderboltOutlined,
  VerticalAlignTopOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { postWorkbenchMessage } from '../../api/workbench';
import type { WorkbenchMessageMode } from '../../pages/workbench/types-public';
import { isTerminalStatus } from '../../pages/workbench/session-status';
import { getErrMsg } from '../../utils/error';
import {
  formatQueueDisplayText,
  resolveQueueItemFlags,
} from './composer/queue-display';

const { Text } = Typography;

/** Maximum locally queued messages retained per session. */
export const WORKBENCH_MESSAGE_QUEUE_LIMIT = 20;

const QUEUE_STORAGE_KEY = 'acf.workbench.message-queue.v1';
const PAUSED_STORAGE_KEY = 'acf.workbench.message-queue.paused.v1';
const ACTIVELY_RUNNING_STATUSES = new Set(['running', 'queued', 'pending', 'started']);

export type WorkbenchSendMode = 'queue' | 'steer';

export interface WorkbenchQueuedMessage {
  id: string;
  text: string;
  createdAt: number;
}

export interface PendingSteerItem {
  id: string;
  text: string;
  sentAt: number;
  sentAtStepCount: number | null;
}

export interface UseWorkbenchMessageQueueOptions {
  /** Current session status (e.g. `detail?.status`). */
  status?: string | null;
  /** Explicit running flag fallback when raw `status` is not passed. */
  running?: boolean;
  /** True when unresolved approvals block automatic queue draining. */
  hasPendingApprovals?: boolean;
  /** Current timeline step count; advancing >= +2 clears consumed pending Steer badges. */
  stepCount?: number;
  /**
   * Custom dispatcher (e.g. `sessionCtl.sendMessage` from `useWorkbenchSession`).
   * Defaults to calling `postWorkbenchMessage(sessionId, { content, mode })`.
   */
  sendMessage?: (content: string, mode: WorkbenchMessageMode) => Promise<boolean>;
  /** Optional callback invoked after a message is dispatched successfully. */
  onDispatched?: (mode: WorkbenchMessageMode, content: string) => void;
  /** Default send mode while running (defaults to `'queue'`). */
  defaultMode?: WorkbenchSendMode;
  /** R16 · 推送连接是否可用（false = 未连接锁定态，不给假按钮）。 */
  connected?: boolean;
  /** R16 · 已送达但等待服务端回执确认的队列项 id。 */
  awaitingReceiptId?: string | null;
  /** R16 · 立即发送时以 Steer 插队（而不是排队 followup）。 */
  sendNowSteers?: boolean;
}

export interface WorkbenchMessageQueueProps {
  items: WorkbenchQueuedMessage[];
  sendMode: WorkbenchSendMode;
  onSendModeChange: (mode: WorkbenchSendMode) => void;
  running?: boolean;
  busy?: boolean;
  sendingId?: string | null;
  pendingSteers?: PendingSteerItem[];
  onClearPendingSteers?: () => void;
  paused?: boolean;
  onTogglePause?: () => void;
  error?: string | null;
  onClearError?: () => void;
  onEdit: (itemId: string, text: string) => boolean | void;
  onMove: (itemId: string, delta: number) => void;
  onMoveToTop: (itemId: string) => void;
  onRemove: (itemId: string) => void;
  onClear: () => void;
  onSteerNow: (itemId: string) => void | Promise<boolean>;
  onSendHeadNow?: (itemId: string) => void | Promise<boolean>;
  alwaysShowModeSwitcher?: boolean;
  /** Hide completely when queue, pending steers, and error are all empty. */
  hideWhenEmpty?: boolean;
  /** The input already exposes Queue / Steer on its send button. */
  modeInComposer?: boolean;
  /** R16 · 推送连接是否可用（false = 未连接锁定态，不给假按钮）。 */
  connected?: boolean;
  /** R16 · 已送达但等待服务端回执确认的队列项 id。 */
  awaitingReceiptId?: string | null;
  /** R16 · 立即发送时以 Steer 插队（而不是排队 followup）。 */
  sendNowSteers?: boolean;
  /** R16 · 拖拽改序：把 itemId 移到 toIndex（0-based）。 */
  onReorder?: (itemId: string, toIndex: number) => void;
}

export interface WorkbenchMessageQueueController {
  sessionId: string | null;
  items: WorkbenchQueuedMessage[];
  sendMode: WorkbenchSendMode;
  setSendMode: (mode: WorkbenchSendMode) => void;
  isActivelyRunning: boolean;
  paused: boolean;
  togglePause: () => void;
  sendingId: string | null;
  steeringDirect: boolean;
  pendingSteers: PendingSteerItem[];
  clearPendingSteers: () => void;
  error: string | null;
  clearError: () => void;
  enqueue: (text: string) => boolean;
  edit: (itemId: string, text: string) => boolean;
  move: (itemId: string, delta: number) => boolean;
  moveToTop: (itemId: string) => boolean;
  reorder: (itemId: string, toIndex: number) => boolean;
  remove: (itemId: string) => boolean;
  clear: () => void;
  sendHeadNow: (itemId?: string) => Promise<boolean>;
  steerItemNow: (itemId: string) => Promise<boolean>;
  sendSteer: (text: string) => Promise<boolean>;
  submit: (text: string) => Promise<boolean>;
  panelProps: WorkbenchMessageQueueProps;
}

type QueueMap = Record<string, WorkbenchQueuedMessage[]>;
type PausedMap = Record<string, boolean>;

let idSequence = 0;

function createItemId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch { /* fallback */ }
  idSequence += 1;
  return `wbq-${Date.now()}-${idSequence}`;
}

function readStorageObj(key: string): Record<string, unknown> | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(key);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function writeStorageObj(key: string, value: unknown): void {
  if (typeof window === 'undefined') return;
  try { window.localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
}

function loadQueueMap(): QueueMap {
  const parsed = readStorageObj(QUEUE_STORAGE_KEY);
  if (!parsed) return {};
  const result: QueueMap = {};
  for (const [sid, list] of Object.entries(parsed)) {
    if (!sid || !Array.isArray(list)) continue;
    const clean: WorkbenchQueuedMessage[] = [];
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const text = typeof rec.text === 'string' ? rec.text.trim() : '';
      if (!text) continue;
      clean.push({
        id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : createItemId(),
        text,
        createdAt: typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? rec.createdAt : Date.now(),
      });
      if (clean.length >= WORKBENCH_MESSAGE_QUEUE_LIMIT) break;
    }
    if (clean.length > 0) result[sid] = clean;
  }
  return result;
}

function loadPausedMap(): PausedMap {
  const parsed = readStorageObj(PAUSED_STORAGE_KEY);
  if (!parsed) return {};
  const result: PausedMap = {};
  for (const [sid, val] of Object.entries(parsed)) {
    if (sid && val === true) result[sid] = true;
  }
  return result;
}

function moveListByDelta(list: WorkbenchQueuedMessage[], itemId: string, delta: number): WorkbenchQueuedMessage[] {
  const idx = list.findIndex((item) => item.id === itemId);
  const nextIdx = idx + delta;
  if (idx < 0 || nextIdx < 0 || nextIdx >= list.length) return list;
  const copy = list.slice();
  const [moved] = copy.splice(idx, 1);
  copy.splice(nextIdx, 0, moved);
  return copy;
}

function pinListItemTop(list: WorkbenchQueuedMessage[], itemId: string): WorkbenchQueuedMessage[] {
  const idx = list.findIndex((item) => item.id === itemId);
  if (idx <= 0) return list;
  const copy = list.slice();
  const [target] = copy.splice(idx, 1);
  copy.unshift(target);
  return copy;
}

/** Per-session message queue & Steer hook for `WorkbenchPage`. */
export function useWorkbenchMessageQueue(
  sessionId: string | null | undefined,
  options: UseWorkbenchMessageQueueOptions = {},
): WorkbenchMessageQueueController {
  const { t, i18n } = useTranslation();
  const isEn = (i18n.language || '').toLowerCase().startsWith('en');

  const sid = sessionId && sessionId.trim() ? sessionId.trim() : null;
  const rawStatus = typeof options.status === 'string' ? options.status.trim().toLowerCase() : '';
  const isActivelyRunning = Boolean(sid) && (
    options.status != null ? ACTIVELY_RUNNING_STATUSES.has(rawStatus) : Boolean(options.running)
  );
  const terminal = Boolean(options.status) && isTerminalStatus(options.status);
  const hasPendingApprovals = Boolean(options.hasPendingApprovals);
  const stepCount = typeof options.stepCount === 'number' && Number.isFinite(options.stepCount)
    ? options.stepCount
    : null;

  const [queueMap, setQueueMap] = useState<QueueMap>(() => loadQueueMap());
  const [pausedMap, setPausedMap] = useState<PausedMap>(() => loadPausedMap());
  const [sendMode, setSendMode] = useState<WorkbenchSendMode>(options.defaultMode ?? 'queue');
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [steeringDirect, setSteeringDirect] = useState(false);
  const [pendingSteers, setPendingSteers] = useState<PendingSteerItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refs = useRef({
    mounted: true,
    sid,
    queueMap,
    paused: false,
    sending: false,
    stepCount,
    sendMessage: options.sendMessage,
    onDispatched: options.onDispatched,
    prevRun: { sessionId: sid, wasActive: isActivelyRunning },
  });
  refs.current.sid = sid;
  refs.current.queueMap = queueMap;
  refs.current.stepCount = stepCount;
  refs.current.sendMessage = options.sendMessage;
  refs.current.onDispatched = options.onDispatched;

  const items = useMemo(() => (sid ? (queueMap[sid] ?? []) : []), [sid, queueMap]);
  const paused = sid ? Boolean(pausedMap[sid]) : false;
  refs.current.paused = paused;

  useEffect(() => {
    const stateRefs = refs.current;
    stateRefs.mounted = true;
    return () => { stateRefs.mounted = false; };
  }, []);

  useEffect(() => {
    setError(null);
    setSendingId(null);
    setSteeringDirect(false);
    setPendingSteers([]);
    refs.current.prevRun = { sessionId: sid, wasActive: isActivelyRunning };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sid]);

  const mutateSessionList = useCallback((
    targetSid: string,
    updater: (prev: WorkbenchQueuedMessage[]) => WorkbenchQueuedMessage[],
  ) => {
    setQueueMap((prev) => {
      const current = prev[targetSid] ?? [];
      const nextList = updater(current);
      if (nextList === current) return prev;
      const nextMap: QueueMap = { ...prev };
      if (nextList.length === 0) delete nextMap[targetSid];
      else nextMap[targetSid] = nextList;
      refs.current.queueMap = nextMap;
      writeStorageObj(QUEUE_STORAGE_KEY, nextMap);
      return nextMap;
    });
  }, []);

  const dispatchMessage = useCallback(async (
    targetSid: string,
    content: string,
    mode: WorkbenchMessageMode,
  ): Promise<boolean> => {
    const clean = content.trim();
    if (!targetSid || !clean) return false;
    const failMsg = t('workbench.queue.sendFailed', {
      defaultValue: isEn ? 'Failed to send message; item kept in queue.' : '发送失败，消息已保留在队列中。',
    });
    const reportError = (msg: string) => {
      if (refs.current.mounted && refs.current.sid === targetSid) setError(msg);
    };
    try {
      if (refs.current.sendMessage) {
        const ok = await refs.current.sendMessage(clean, mode);
        if (ok) refs.current.onDispatched?.(mode, clean);
        else reportError(failMsg);
        return ok;
      }
      const res = await postWorkbenchMessage(targetSid, { content: clean, mode });
      if (res && res.ok === false) {
        const reason = typeof (res as { reason?: unknown }).reason === 'string'
          ? String((res as { reason?: unknown }).reason).trim()
          : '';
        reportError(reason || failMsg);
        return false;
      }
      refs.current.onDispatched?.(mode, clean);
      return true;
    } catch (err: unknown) {
      reportError(getErrMsg(err, failMsg));
      return false;
    }
  }, [isEn, t]);

  const recordSteer = useCallback((targetSid: string, text: string) => {
    if (!refs.current.mounted || refs.current.sid !== targetSid) return;
    setPendingSteers((prev) => [
      ...prev,
      { id: createItemId(), text, sentAt: Date.now(), sentAtStepCount: refs.current.stepCount },
    ]);
  }, []);

  const enqueue = useCallback((text: string): boolean => {
    const curSid = refs.current.sid;
    const clean = typeof text === 'string' ? text.trim() : '';
    if (!curSid || !clean) return false;
    if ((refs.current.queueMap[curSid] ?? []).length >= WORKBENCH_MESSAGE_QUEUE_LIMIT) {
      setError(t('workbench.queue.full', {
        limit: WORKBENCH_MESSAGE_QUEUE_LIMIT,
        defaultValue: isEn
          ? 'Queue is full (max {{limit}} messages). Send or remove one first.'
          : '待发队列已满（最多 {{limit}} 条），请先发送或删除后再添加。',
      }));
      return false;
    }
    setError(null);
    mutateSessionList(curSid, (prev) => [...prev, { id: createItemId(), text: clean, createdAt: Date.now() }]);
    return true;
  }, [isEn, mutateSessionList, t]);

  const edit = useCallback((itemId: string, text: string): boolean => {
    const curSid = refs.current.sid;
    const clean = typeof text === 'string' ? text.trim() : '';
    if (!curSid || !clean) return false;
    const found = (refs.current.queueMap[curSid] ?? []).find((it) => it.id === itemId);
    if (!found) return false;
    if (found.text !== clean) {
      mutateSessionList(curSid, (prev) => prev.map((it) => (it.id === itemId ? { ...it, text: clean } : it)));
    }
    return true;
  }, [mutateSessionList]);

  const move = useCallback((itemId: string, delta: number): boolean => {
    const curSid = refs.current.sid;
    if (!curSid || !Number.isInteger(delta) || delta === 0 || refs.current.sending) return false;
    const list = refs.current.queueMap[curSid] ?? [];
    const next = moveListByDelta(list, itemId, delta);
    if (next === list) return false;
    mutateSessionList(curSid, (prev) => moveListByDelta(prev, itemId, delta));
    return true;
  }, [mutateSessionList]);

  const moveToTop = useCallback((itemId: string): boolean => {
    const curSid = refs.current.sid;
    if (!curSid || refs.current.sending) return false;
    const list = refs.current.queueMap[curSid] ?? [];
    if (list.findIndex((it) => it.id === itemId) <= 0) return false;
    mutateSessionList(curSid, (prev) => pinListItemTop(prev, itemId));
    return true;
  }, [mutateSessionList]);

  /** R16 · 拖拽改序：把 itemId 移到目标下标（越界/同位置返回 false）。 */
  const reorder = useCallback((itemId: string, toIndex: number): boolean => {
    const curSid = refs.current.sid;
    if (!curSid || refs.current.sending) return false;
    const list = refs.current.queueMap[curSid] ?? [];
    const from = list.findIndex((it) => it.id === itemId);
    if (from < 0 || !Number.isFinite(toIndex)) return false;
    const target = Math.max(0, Math.min(list.length - 1, Math.trunc(toIndex)));
    if (target === from) return false;
    return move(itemId, target - from);
  }, [move]);

  const remove = useCallback((itemId: string): boolean => {
    const curSid = refs.current.sid;
    if (!curSid || !(refs.current.queueMap[curSid] ?? []).some((it) => it.id === itemId)) return false;
    mutateSessionList(curSid, (prev) => prev.filter((it) => it.id !== itemId));
    return true;
  }, [mutateSessionList]);

  const clear = useCallback(() => {
    const curSid = refs.current.sid;
    if (!curSid) return;
    setError(null);
    mutateSessionList(curSid, () => []);
  }, [mutateSessionList]);

  const togglePause = useCallback(() => {
    const curSid = refs.current.sid;
    if (!curSid) return;
    setPausedMap((prev) => {
      const next: PausedMap = { ...prev };
      if (next[curSid]) delete next[curSid];
      else next[curSid] = true;
      writeStorageObj(PAUSED_STORAGE_KEY, next);
      return next;
    });
  }, []);

  const dispatchQueued = useCallback(async (
    itemId: string,
    mode: WorkbenchMessageMode,
    headOnly: boolean,
  ): Promise<boolean> => {
    const curSid = refs.current.sid;
    if (!curSid || refs.current.sending) return false;
    const list = refs.current.queueMap[curSid] ?? [];
    const target = headOnly ? list[0] : list.find((it) => it.id === itemId);
    if (!target || (headOnly && itemId && target.id !== itemId)) return false;

    refs.current.sending = true;
    setSendingId(target.id);
    setError(null);
    try {
      const ok = await dispatchMessage(curSid, target.text, mode);
      if (ok) {
        mutateSessionList(curSid, (prev) => prev.filter((it) => it.id !== target.id));
        if (mode === 'steer') recordSteer(curSid, target.text);
      }
      return ok;
    } finally {
      refs.current.sending = false;
      if (refs.current.mounted && refs.current.sid === curSid) setSendingId(null);
    }
  }, [dispatchMessage, mutateSessionList, recordSteer]);

  const sendHeadNow = useCallback((id?: string) => dispatchQueued(id ?? '', 'followup', true), [dispatchQueued]);
  const steerItemNow = useCallback((id: string) => dispatchQueued(id, 'steer', false), [dispatchQueued]);

  const sendSteer = useCallback(async (text: string): Promise<boolean> => {
    const curSid = refs.current.sid;
    const clean = typeof text === 'string' ? text.trim() : '';
    if (!curSid || !clean || refs.current.sending) return false;
    refs.current.sending = true;
    setSteeringDirect(true);
    setError(null);
    try {
      const ok = await dispatchMessage(curSid, clean, 'steer');
      if (ok) recordSteer(curSid, clean);
      return ok;
    } finally {
      refs.current.sending = false;
      if (refs.current.mounted && refs.current.sid === curSid) setSteeringDirect(false);
    }
  }, [dispatchMessage, recordSteer]);

  const submit = useCallback(async (text: string): Promise<boolean> => {
    const curSid = refs.current.sid;
    const clean = typeof text === 'string' ? text.trim() : '';
    if (!curSid || !clean) return false;
    if (isActivelyRunning) return sendMode === 'steer' ? sendSteer(clean) : enqueue(clean);
    return dispatchMessage(curSid, clean, 'followup');
  }, [dispatchMessage, enqueue, isActivelyRunning, sendMode, sendSteer]);

  const clearPendingSteers = useCallback(() => setPendingSteers([]), []);
  const clearError = useCallback(() => setError(null), []);

  useEffect(() => {
    if (stepCount === null) return;
    setPendingSteers((prev) => {
      if (prev.length === 0) return prev;
      const next = prev.filter((e) => e.sentAtStepCount === null || stepCount < e.sentAtStepCount + 2);
      return next.length === prev.length ? prev : next;
    });
  }, [stepCount]);

  useEffect(() => {
    const prev = refs.current.prevRun;
    refs.current.prevRun = { sessionId: sid, wasActive: isActivelyRunning };
    if (!sid || prev.sessionId !== sid || !prev.wasActive || isActivelyRunning) return;
    setPendingSteers([]);
    if (terminal || hasPendingApprovals || refs.current.paused || refs.current.sending) return;
    const head = (refs.current.queueMap[sid] ?? [])[0];
    if (head) void sendHeadNow(head.id);
  }, [hasPendingApprovals, isActivelyRunning, sendHeadNow, sid, terminal]);

  const panelProps: WorkbenchMessageQueueProps = useMemo(() => ({
    items, sendMode, onSendModeChange: setSendMode, running: isActivelyRunning, busy: steeringDirect,
    sendingId, pendingSteers, onClearPendingSteers: clearPendingSteers, paused, onTogglePause: togglePause,
    error, onClearError: clearError, onEdit: edit, onMove: move, onMoveToTop: moveToTop,
    onRemove: remove, onClear: clear, onSteerNow: steerItemNow, onSendHeadNow: sendHeadNow,
    connected: options.connected !== false,
    awaitingReceiptId: options.awaitingReceiptId ?? null,
    sendNowSteers: Boolean(options.sendNowSteers),
    onReorder: reorder,
  }), [
    clear, clearError, clearPendingSteers, edit, error, isActivelyRunning, items, move, moveToTop,
    paused, pendingSteers, remove, sendHeadNow, sendMode, sendingId, steerItemNow, steeringDirect, togglePause,
    reorder, options.connected, options.awaitingReceiptId, options.sendNowSteers,
  ]);

  return {
    sessionId: sid, items, sendMode, setSendMode, isActivelyRunning, paused, togglePause,
    sendingId, steeringDirect, pendingSteers, clearPendingSteers, error, clearError,
    enqueue, edit, move, moveToTop, reorder, remove, clear, sendHeadNow, steerItemNow, sendSteer, submit, panelProps,
  };
}

function PendingSteerBadge({
  steers, onClear, t, isEn,
}: {
  steers: PendingSteerItem[]; onClear?: () => void; t: TFunction; isEn: boolean;
}) {
  const { token } = theme.useToken();
  if (steers.length === 0) return null;

  const tooltip = (
    <div style={{ maxWidth: 280 }}>
      <div style={{ fontWeight: 600, marginBottom: 4 }}>
        {t('workbench.queue.pendingSteerTipTitle', {
          defaultValue: isEn ? 'Pending Steer guidance (injected at next step)' : '待消费的插队纠偏指令（将在下一步边界注入）',
        })}
      </div>
      {steers.slice(-3).map((entry, idx) => (
        <div key={entry.id} style={{ fontSize: 12, opacity: 0.9, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {`${idx + 1}. ${entry.text}`}
        </div>
      ))}
    </div>
  );

  return (
    <Tooltip title={tooltip}>
      <Tag
        color="warning"
        closable={Boolean(onClear)}
        onClose={(e) => { e.preventDefault(); onClear?.(); }}
        data-testid="workbench-queue-pending-steer"
        style={{ marginInlineEnd: 0, display: 'inline-flex', alignItems: 'center', gap: 5, fontVariantNumeric: 'tabular-nums' }}
      >
        <Badge status="processing" color={token.colorWarning} />
        <span>
          {t('workbench.queue.pendingSteerBadge', {
            count: steers.length,
            defaultValue: isEn ? 'Steer pending ({{count}})' : '待消费 Steer · {{count}}',
          })}
        </span>
      </Tag>
    </Tooltip>
  );
}

interface QueueItemRowProps {
  item: WorkbenchQueuedMessage;
  index: number;
  total: number;
  running: boolean;
  isDispatching: boolean;
  isSendingItem: boolean;
  isEditing: boolean;
  editDraft: string;
  isExpanded: boolean;
  onEditDraftChange: (value: string) => void;
  onStartEdit: () => void;
  onCommitEdit: () => void;
  onCancelEdit: () => void;
  onToggleExpand: () => void;
  onMove: (delta: number) => void;
  onMoveToTop: () => void;
  onRemove: () => void;
  onSteerNow: () => void;
  onSendHeadNow?: () => void;
  setEditBtnRef: (node: HTMLElement | null) => void;
  locked?: boolean;
  awaitingReceipt?: boolean;
  sendNowSteers?: boolean;
  isDragging?: boolean;
  onDragStartItem?: () => void;
  onDragOverItem?: (event: React.DragEvent<HTMLLIElement>) => void;
  onDropItem?: () => void;
  onDragEndItem?: () => void;
  mentionLabels?: Record<string, string>;
  t: TFunction;
  isEn: boolean;
}

function QueueItemRow(props: QueueItemRowProps) {
  const {
    item, index, total, running, isDispatching, isSendingItem, isEditing, editDraft, isExpanded,
    onEditDraftChange, onStartEdit, onCommitEdit, onCancelEdit, onToggleExpand,
    onMove, onMoveToTop, onRemove, onSteerNow, onSendHeadNow, setEditBtnRef, t, isEn,
    locked = false, awaitingReceipt = false, sendNowSteers = false, isDragging = false,
    onDragStartItem, onDragOverItem, onDropItem, onDragEndItem, mentionLabels,
  } = props;
  const { token } = theme.useToken();
  const isHead = index === 0;
  const flags = resolveQueueItemFlags({ connected: !locked, awaitingReceipt, sendNowSteers });
  const displayText = formatQueueDisplayText(item.text, { labels: mentionLabels });
  const actionsLocked = isDispatching || flags.locked || flags.awaitingReceipt;
  const textRef = useRef<HTMLDivElement>(null);
  const [clipped, setClipped] = useState(false);
  useEffect(() => {
    const text = textRef.current;
    if (!text || isExpanded) return;
    const update = () => setClipped(text.scrollWidth > text.clientWidth + 1);
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(text);
    return () => observer.disconnect();
  }, [displayText, isEditing, isExpanded]);
  const isLong = clipped || displayText.length > 110 || displayText.includes('\n');

  const handleEditKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') { event.preventDefault(); onCancelEdit(); }
    else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); onCommitEdit(); }
  };

  return (
    <li
      data-testid="workbench-queue-item"
      data-queue-index={index}
      data-locked={flags.locked ? 'true' : undefined}
      data-awaiting-receipt={flags.awaitingReceipt ? 'true' : undefined}
      draggable={!flags.locked && !isDispatching && total > 1}
      onDragStart={onDragStartItem}
      onDragOver={onDragOverItem}
      onDrop={(event) => { event.preventDefault(); onDropItem?.(); }}
      onDragEnd={onDragEndItem}
      style={{
        padding: '6px 8px',
        borderRadius: token.borderRadius,
        border: `1px solid ${isHead ? token.colorPrimaryBorder : token.colorBorderSecondary}`,
        background: isHead ? token.colorPrimaryBg : token.colorFillAlter,
        opacity: isDragging ? 0.55 : undefined,
        cursor: !flags.locked && total > 1 ? 'grab' : undefined,
      }}
    >
      {isEditing ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <Input.TextArea
            autoFocus
            autoSize={{ minRows: 1, maxRows: 4 }}
            value={editDraft}
            data-testid="workbench-queue-edit-input"
            aria-label={t('workbench.queue.editInputAria', { defaultValue: isEn ? 'Edit queued message' : '编辑待发消息' })}
            onChange={(e) => onEditDraftChange(e.target.value)}
            onKeyDown={handleEditKeyDown}
          />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <Text type="secondary" style={{ fontSize: 11 }}>
              {t('workbench.queue.editHint', { defaultValue: isEn ? 'Ctrl/⌘ + Enter to save, Esc to cancel' : 'Ctrl/⌘ + Enter 保存，Esc 取消' })}
            </Text>
            <div style={{ display: 'inline-flex', gap: 4 }}>
              <Button size="small" type="primary" icon={<CheckOutlined aria-hidden />} data-testid="workbench-queue-edit-save" disabled={!editDraft.trim()} onClick={onCommitEdit}>
                {t('workbench.queue.save', { defaultValue: isEn ? 'Save' : '保存' })}
              </Button>
              <Button size="small" icon={<CloseOutlined aria-hidden />} data-testid="workbench-queue-edit-cancel" onClick={onCancelEdit}>
                {t('workbench.queue.cancel', { defaultValue: isEn ? 'Cancel' : '取消' })}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="cxwb-queue-row">
          <span
            style={{
              flexShrink: 0, minWidth: 24, height: 20, lineHeight: '20px', textAlign: 'center',
              borderRadius: token.borderRadiusSM, fontSize: 11, fontWeight: 600, fontVariantNumeric: 'tabular-nums',
              background: isHead ? token.colorPrimary : token.colorFillSecondary,
              color: isHead ? token.colorTextLightSolid : token.colorTextSecondary,
            }}
          >
            #{index + 1}
          </span>

          <div className="cxwb-queue-preview">
            <div ref={textRef}
              data-testid="workbench-queue-item-text"
              title={isExpanded ? undefined : displayText}
              style={{
                fontSize: 13, lineHeight: 1.45, color: token.colorText, wordBreak: 'break-word',
                whiteSpace: isExpanded ? 'pre-wrap' : 'nowrap',
                overflow: 'hidden', textOverflow: isExpanded ? 'clip' : 'ellipsis',
              }}
            >
              {displayText}
            </div>
            {isLong ? (
              <Button type="link" size="small" aria-expanded={isExpanded} className="cxwb-queue-expand" onClick={onToggleExpand}>
                {isExpanded
                  ? t('workbench.queue.collapse', { defaultValue: isEn ? 'Collapse' : '收起' })
                  : t('workbench.queue.expand', { defaultValue: isEn ? 'Expand' : '展开全文' })}
              </Button>
            ) : null}
          </div>

          {isSendingItem ? (
            <Tag color="processing" role="status" data-testid="workbench-queue-sending" style={{ marginInlineEnd: 0, flexShrink: 0 }}>
              {t('workbench.queue.sending', { defaultValue: isEn ? 'Sending…' : '发送中…' })}
            </Tag>
          ) : null}

          {flags.locked ? (
            <Tag color="default" data-testid="workbench-queue-locked" style={{ marginInlineEnd: 0, flexShrink: 0 }}>
              {t('workbench.queue.locked')}
            </Tag>
          ) : null}

          {flags.awaitingReceipt ? (
            <Tag color="gold" data-testid="workbench-queue-awaiting-receipt" style={{ marginInlineEnd: 0, flexShrink: 0 }}>
              {t('workbench.queue.awaitingReceipt')}
            </Tag>
          ) : null}

          <div className="cxwb-queue-actions">
            {total > 1 ? (
              <>
                <Tooltip title={t('workbench.queue.pinTop', { defaultValue: isEn ? 'Move to top' : '置顶' })}>
                  <Button
                    size="small" type="text" data-testid="workbench-queue-pin-top"
                    aria-label={t('workbench.queue.pinTopAria', { index: index + 1, defaultValue: isEn ? 'Pin message #{{index}} to top' : '将第 {{index}} 条消息置顶' })}
                    disabled={actionsLocked || isHead} icon={<VerticalAlignTopOutlined aria-hidden />} onClick={onMoveToTop}
                  />
                </Tooltip>
                <Tooltip title={t('workbench.queue.moveUp', { defaultValue: isEn ? 'Move up' : '上移' })}>
                  <Button
                    size="small" type="text" data-testid="workbench-queue-move-up"
                    aria-label={t('workbench.queue.moveUpAria', { index: index + 1, defaultValue: isEn ? 'Move message #{{index}} up' : '将第 {{index}} 条消息上移' })}
                    disabled={actionsLocked || isHead} icon={<ArrowUpOutlined aria-hidden />} onClick={() => onMove(-1)}
                  />
                </Tooltip>
                <Tooltip title={t('workbench.queue.moveDown', { defaultValue: isEn ? 'Move down' : '下移' })}>
                  <Button
                    size="small" type="text" data-testid="workbench-queue-move-down"
                    aria-label={t('workbench.queue.moveDownAria', { index: index + 1, defaultValue: isEn ? 'Move message #{{index}} down' : '将第 {{index}} 条消息下移' })}
                    disabled={actionsLocked || index === total - 1} icon={<ArrowDownOutlined aria-hidden />} onClick={() => onMove(1)}
                  />
                </Tooltip>
              </>
            ) : null}

            {isHead && ((!running && onSendHeadNow) || (running && flags.sendNowSteers)) ? (
              <Tooltip title={flags.sendNowSteers
                ? t('workbench.queue.sendNowSteersTip')
                : t('workbench.queue.sendNowTip', { defaultValue: isEn ? 'Send this queued message now' : '立即按顺序发出队首消息' })}>
                <Button
                  size="small" type="primary" ghost data-testid="workbench-queue-send-now"
                  disabled={actionsLocked} loading={isSendingItem} icon={flags.sendNowSteers ? <ThunderboltOutlined aria-hidden /> : <SendOutlined aria-hidden />}
                  onClick={flags.sendNowSteers ? onSteerNow : onSendHeadNow}
                >
                  {flags.sendNowSteers
                    ? t('workbench.queue.sendNowSteer')
                    : t('workbench.queue.sendNow', { defaultValue: isEn ? 'Send' : '发送' })}
                </Button>
              </Tooltip>
            ) : null}

            <Tooltip title={t('workbench.queue.steerNowTip', { defaultValue: isEn ? 'Jump the queue and inject as Steer immediately' : '跳过排队，立即以 Steer 插队纠偏发送' })}>
              <Button
                size="small" type={running ? 'default' : 'text'} data-testid="workbench-queue-steer-now"
                aria-label={t('workbench.queue.steerNowAria', { defaultValue: isEn ? 'Send immediately as Steer' : '立即改为 Steer 插队发送' })}
                disabled={actionsLocked} loading={isSendingItem}
                icon={<ThunderboltOutlined aria-hidden style={{ color: token.colorWarning }} />} onClick={onSteerNow}
              >
                {t('workbench.queue.steerNow', { defaultValue: isEn ? 'Steer' : '插队发' })}
              </Button>
            </Tooltip>

            <Tooltip title={t('workbench.queue.edit', { defaultValue: isEn ? 'Edit' : '编辑' })}>
              <Button
                ref={setEditBtnRef} size="small" type="text" data-testid="workbench-queue-edit"
                aria-label={t('workbench.queue.editAria', { defaultValue: isEn ? 'Edit queued message' : '编辑待发消息' })}
                disabled={actionsLocked} icon={<EditOutlined aria-hidden />} onClick={onStartEdit}
              />
            </Tooltip>

            <Tooltip title={t('workbench.queue.remove', { defaultValue: isEn ? 'Remove' : '删除' })}>
              <Button
                size="small" type="text" danger data-testid="workbench-queue-remove"
                aria-label={t('workbench.queue.removeAria', { defaultValue: isEn ? 'Remove queued message' : '删除待发消息' })}
                disabled={actionsLocked} icon={<DeleteOutlined aria-hidden />} onClick={onRemove}
              />
            </Tooltip>
          </div>
        </div>
      )}
    </li>
  );
}

export function WorkbenchMessageQueue({
  items, sendMode, onSendModeChange, running = false, busy = false, sendingId = null,
  pendingSteers = [], onClearPendingSteers, paused = false, onTogglePause, error = null,
  onClearError, onEdit, onMove, onMoveToTop, onRemove, onClear, onSteerNow, onSendHeadNow,
  alwaysShowModeSwitcher = false,
  hideWhenEmpty = false,
  modeInComposer = false,
  connected = true,
  awaitingReceiptId = null,
  sendNowSteers = false,
  onReorder,
}: WorkbenchMessageQueueProps) {
  const { t, i18n } = useTranslation();
  const { token } = theme.useToken();
  const isEn = (i18n.language || '').toLowerCase().startsWith('en');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [dragId, setDragId] = useState<string | null>(null);
  const editBtnRefs = useRef<Map<string, HTMLElement | null>>(new Map());
  const mentionLabels = useMemo(() => {
    const employee = t('workbench.queue.mention.employee');
    return {
      employee,
      emp: employee,
      user: t('workbench.queue.mention.user'),
      member: t('workbench.queue.mention.member'),
      kb: t('workbench.queue.mention.kb'),
      task: t('workbench.queue.mention.task'),
      exec: t('workbench.queue.mention.exec'),
      execution: t('workbench.queue.mention.exec'),
      preset: t('workbench.queue.mention.preset'),
      file: t('workbench.queue.mention.file'),
      sop: t('workbench.queue.mention.sop'),
    };
  }, [t]);

  const list = Array.isArray(items) ? items : [];
  const steers = Array.isArray(pendingSteers) ? pendingSteers : [];
  if (hideWhenEmpty && list.length === 0 && steers.length === 0 && !error) {
    return null;
  }
  if (!(alwaysShowModeSwitcher || running || list.length > 0 || steers.length > 0 || Boolean(error))) {
    return null;
  }

  const isDispatching = busy || sendingId !== null;
  const locked = connected === false;
  const handleDragStart = (itemId: string) => () => setDragId(itemId);
  const handleDragOver = (itemId: string) => (event: React.DragEvent<HTMLLIElement>) => {
    if (!locked && dragId && dragId !== itemId) event.preventDefault();
  };
  const handleDrop = (targetId: string) => () => {
    const sourceId = dragId;
    setDragId(null);
    if (!sourceId || sourceId === targetId) return;
    const from = list.findIndex((item) => item.id === sourceId);
    const to = list.findIndex((item) => item.id === targetId);
    if (from < 0 || to < 0 || from === to) return;
    onReorder?.(sourceId, to);
  };
  const restoreEditFocus = (itemId: string) => {
    const run = () => { editBtnRefs.current.get(itemId)?.focus(); };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 0);
  };
  const startEdit = (item: WorkbenchQueuedMessage) => { setEditingId(item.id); setEditDraft(item.text); };
  const cancelEdit = (itemId: string) => { setEditingId(null); setEditDraft(''); restoreEditFocus(itemId); };
  const commitEdit = (item: WorkbenchQueuedMessage) => {
    const trimmed = editDraft.trim();
    if (!trimmed) return;
    try { if (onEdit(item.id, trimmed) === false) return; } catch { return; }
    setEditingId(null);
    setEditDraft('');
    restoreEditFocus(item.id);
  };
  const toggleExpand = (itemId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };

  const modeHint = locked
    ? t('workbench.queue.lockedHint')
    : sendMode === 'steer'
    ? t('workbench.queue.steerHint', { defaultValue: isEn ? 'Injects immediately at the next step to course-correct this run.' : '立即注入当前运行中的下一步边界，实时纠偏方向。' })
    : paused
      ? t('workbench.queue.pausedHint', { defaultValue: isEn ? 'Auto-send paused. Messages stay queued until resumed or sent manually.' : '已暂停自动发出，消息留在队列中待手动发送或恢复自动发送。' })
      : t('workbench.queue.queueHint', { defaultValue: isEn ? 'Holds messages in order and auto-sends the next item when this run completes.' : '按顺序暂存本地，当前轮运行结束后自动发出队首消息。' });

  const modeComparisonTooltip = t('workbench.queue.modeComparison', {
    defaultValue: isEn
      ? 'Queue: waits for the current run to finish, then sends messages in order (followup). Steer: injects guidance into the running agent right away at the next step boundary.'
      : '排队追加 (Queue)：等当前轮结束后按序自动发出；立即插队纠偏 (Steer)：立即注入运行中的下一步边界，及时调整执行方向。',
  });

  const isCompactEmptyBar = list.length === 0 && steers.length === 0 && !error;

  return (
    <section
      role="region"
      aria-label={t('workbench.queue.aria', { defaultValue: isEn ? 'Message queue and send mode' : '待发消息队列与发送模式' })}
      data-testid="workbench-message-queue"
      className="cxwb-queue"
      style={{
        width: '100%',
        marginBottom: isCompactEmptyBar ? 4 : 6,
        padding: isCompactEmptyBar ? '3px 8px' : '6px 10px',
        borderRadius: token.borderRadius,
        border: `1px solid ${sendMode === 'steer' && running ? token.colorWarningBorder : token.colorBorderSecondary}`,
        background: token.colorBgContainer,
        display: 'flex',
        flexDirection: 'column',
        gap: isCompactEmptyBar ? 0 : 6,
        minWidth: 0,
      }}
    >
      <div className="cxwb-queue-head">
        {!modeInComposer && <Segmented<WorkbenchSendMode>
          size="small"
          value={sendMode}
          disabled={locked}
          onChange={onSendModeChange}
          data-testid="workbench-queue-mode-switcher"
          aria-label={t('workbench.queue.modeAria', { defaultValue: isEn ? 'In-flight message send mode' : '运行中消息发送模式' })}
          options={[
            {
              value: 'queue',
              label: (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <OrderedListOutlined aria-hidden />
                  <span>{t('workbench.queue.modeQueue', { defaultValue: isEn ? 'Queue (Follow-up)' : '排队追加 (Queue)' })}</span>
                </span>
              ),
            },
            {
              value: 'steer',
              label: (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <ThunderboltOutlined aria-hidden />
                  <span>{t('workbench.queue.modeSteer', { defaultValue: isEn ? 'Steer now' : '立即插队纠偏 (Steer)' })}</span>
                </span>
              ),
            },
          ]}
        />}

        <span className="cxwb-queue-hint"
          data-testid="workbench-queue-mode-hint"
          style={{
            minWidth: 0, fontSize: 12,
            color: sendMode === 'steer' && running ? token.colorWarningText : token.colorTextSecondary,
            display: 'inline-flex', alignItems: 'center', gap: 4,
          }}
        >
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={modeHint}>
            {modeHint}
          </span>
          <Tooltip title={modeComparisonTooltip} trigger={['hover', 'focus', 'click']}>
            <button type="button" className="cxwb-queue-help"
              aria-label={t('workbench.queue.modeHelpAria', { defaultValue: isEn ? 'Compare Queue and Steer modes' : '查看 Queue 与 Steer 区别说明' })}
            ><InfoCircleOutlined aria-hidden /></button>
          </Tooltip>
        </span>

        <PendingSteerBadge steers={steers} onClear={onClearPendingSteers} t={t} isEn={isEn} />

        {list.length > 0 ? (
          <div className="cxwb-queue-controls">
            <Tag color="blue" data-testid="workbench-queue-count" style={{ marginInlineEnd: 0, fontVariantNumeric: 'tabular-nums' }}>
              {t('workbench.queue.count', { count: list.length, defaultValue: isEn ? '{{count}} queued' : '{{count}} 条待发' })}
            </Tag>
            {onTogglePause ? (
              <Tooltip title={paused
                ? t('workbench.queue.resumeTip', { defaultValue: isEn ? 'Resume auto-sending after run completes' : '恢复运行结束后自动发送' })
                : t('workbench.queue.pauseTip', { defaultValue: isEn ? 'Pause automatic sending' : '暂停自动发送' })}
              >
                <Button
                  size="small" type="text" data-testid="workbench-queue-pause-toggle" aria-pressed={paused}
                  disabled={sendingId !== null || locked}
                  icon={paused ? <PlayCircleOutlined aria-hidden /> : <PauseCircleOutlined aria-hidden />}
                  onClick={onTogglePause}
                >
                  {paused
                    ? t('workbench.queue.resume', { defaultValue: isEn ? 'Resume' : '恢复' })
                    : t('workbench.queue.pause', { defaultValue: isEn ? 'Pause' : '暂停' })}
                </Button>
              </Tooltip>
            ) : null}
            <Tooltip title={t('workbench.queue.clearTip', { defaultValue: isEn ? 'Clear all queued messages' : '清空全部待发消息' })}>
              <Button
                size="small" type="text" danger data-testid="workbench-queue-clear" disabled={isDispatching || locked}
                icon={<ClearOutlined aria-hidden />}
                aria-label={t('workbench.queue.clear', { defaultValue: isEn ? 'Clear queue' : '清空队列' })}
                onClick={onClear}
              >
                {t('workbench.queue.clear', { defaultValue: isEn ? 'Clear' : '清空' })}
              </Button>
            </Tooltip>
          </div>
        ) : null}
      </div>

      {error ? (
        <Alert
          type="error" showIcon closable={Boolean(onClearError)} onClose={onClearError}
          data-testid="workbench-queue-error" title={error} style={{ padding: '4px 10px' }}
        />
      ) : null}

      {list.length > 0 ? (
        <ol
          data-testid="workbench-queue-list"
          className="cxwb-queue-list"
          style={{
            listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column',
            gap: 6, overflowY: 'auto',
          }}
        >
          {list.map((item, index) => (
            <QueueItemRow
              key={item.id}
              item={item}
              index={index}
              total={list.length}
              running={running}
              isDispatching={isDispatching}
              isSendingItem={sendingId === item.id}
              isEditing={editingId === item.id}
              editDraft={editDraft}
              isExpanded={expandedIds.has(item.id)}
              onEditDraftChange={setEditDraft}
              onStartEdit={() => startEdit(item)}
              onCommitEdit={() => commitEdit(item)}
              onCancelEdit={() => cancelEdit(item.id)}
              onToggleExpand={() => toggleExpand(item.id)}
              onMove={(delta) => onMove(item.id, delta)}
              onMoveToTop={() => onMoveToTop(item.id)}
              onRemove={() => onRemove(item.id)}
              onSteerNow={() => void onSteerNow(item.id)}
              onSendHeadNow={onSendHeadNow ? () => void onSendHeadNow(item.id) : undefined}
              locked={locked}
              awaitingReceipt={Boolean(awaitingReceiptId) && awaitingReceiptId === item.id}
              sendNowSteers={sendNowSteers}
              isDragging={dragId === item.id}
              onDragStartItem={handleDragStart(item.id)}
              onDragOverItem={handleDragOver(item.id)}
              onDropItem={handleDrop(item.id)}
              onDragEndItem={() => setDragId(null)}
              mentionLabels={mentionLabels}
              setEditBtnRef={(node) => {
                if (node) editBtnRefs.current.set(item.id, node);
                else editBtnRefs.current.delete(item.id);
              }}
              t={t}
              isEn={isEn}
            />
          ))}
        </ol>
      ) : null}
    </section>
  );
}

export default WorkbenchMessageQueue;
