/**
 * D13 对话消息队列：按 sessionId 隔离的待发送队列（纯逻辑 + 异步出队状态机）。
 *
 * - 存储：localStorage 单键 JSON（`localwb.v1.message-queue`）。读取逐条消毒：坏 JSON /
 *   非对象 / 缺 id 或 text / 重复 id 都丢弃，不抛错；每会话上限 MESSAGE_QUEUE_LIMIT 条，
 *   超限不丢旧项，由调用方展示提示。
 * - 自动出队：只认「当前观察的会话从活跃态 → succeeded」这一转移（watchQueueStatus）。
 *   resetForSession 重置观察基线（status=null）并抬高 epoch，所以页面加载 / 会话切换 /
 *   刷新后的第一次 succeeded 观测不会触发自动发送。
 * - 单飞：同一时刻只允许一个在途 sendMessage；成功才移除该项，失败保留并把重试闭包
 *   交回调用方。会话切换 / 取消 / 卸载调用 resetForSession / invalidate 抬高 epoch，
 *   过期回包直接丢弃（既不写 detail，也不动队列）。
 * - 本模块不依赖 React / DOM：localStorage 由调用方或默认实现提供，selftest 可注入内存替身。
 */
import { isActiveStatus } from '../view-model';
import type { LocalSession, LocalSessionStatus } from '../types';

export const MESSAGE_QUEUE_LIMIT = 20;
export const MESSAGE_QUEUE_STORAGE_KEY = 'localwb.v1.message-queue';
export const MESSAGE_QUEUE_PAUSED_STORAGE_KEY = 'localwb.v1.message-queue.paused';

export interface QueuedMessage {
  id: string;
  text: string;
  /** 入队时冻结的文件上下文快照（与普通 sendMessage 的 injectedMessages 同形）。 */
  injectedMessages?: string[];
  createdAt: number;
}

export type MessageQueueState = Record<string, QueuedMessage[]>;

/** 每会话的「暂停自动续跑」标志；只保留 true 项（未出现 = 未暂停）。 */
export type MessageQueuePausedState = Record<string, boolean>;

/** 只需要 getItem / setItem；localStorage 或 selftest 的内存替身均可。 */
export type QueueStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** ConversationPane 消费的队列视图（可选 prop；空队列不渲染）。 */
export interface ConversationMessageQueue {
  items: readonly QueuedMessage[];
  sendingId?: string | null;
  error?: string | null;
  notice?: string | null;
  /** 当前会话是否暂停自动续跑（缺省 = 未暂停）。 */
  paused?: boolean;
  /** R79：传输是否可用（false = 未连接锁定态，不渲染假发送按钮）。缺省 true 保持旧行为。 */
  connected?: boolean;
  /** R79：已送达但会话尚未回显确认的队列项（仍保留在队列，禁重复发送）。 */
  awaitingConfirmIds?: readonly string[];
  onEdit: (itemId: string, text: string) => void;
  onRemove: (itemId: string) => void;
  onClear: () => void;
  onSend: (itemId: string) => void;
  /** 上/下移一格（delta=-1 上移，+1 下移）；缺省时点击为 no-op。 */
  onMove?: (itemId: string, delta: number) => void;
  onTogglePause?: () => void;
}

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function defaultStorage(): QueueStorage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

let queueIdSequence = 0;

/** 队列项 id：优先 crypto.randomUUID，缺 crypto 时退回进程内单调序号。 */
export function createQueueItemId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // 非安全上下文下 randomUUID 可能抛错，走下面的兜底。
  }
  queueIdSequence += 1;
  return `q-${Date.now().toString(36)}-${queueIdSequence.toString(36)}`;
}

function normalizeInjectedMessages(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .slice(0, 50)
    .map((entry) => entry.slice(0, 20_000));
  return items.length > 0 ? items : undefined;
}

function normalizeQueuedMessage(value: unknown): QueuedMessage | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const id = typeof record.id === 'string' ? record.id.trim() : '';
  const text = typeof record.text === 'string' ? record.text.trim() : '';
  if (!id || !text) return null;
  const createdAt = typeof record.createdAt === 'number' && Number.isFinite(record.createdAt)
    ? record.createdAt
    : 0;
  const item: QueuedMessage = { id, text, createdAt };
  const injected = normalizeInjectedMessages(record.injectedMessages);
  if (injected) item.injectedMessages = injected;
  return item;
}

/** 解析 localStorage 原文；任何坏形状都回落空队列，绝不抛错。 */
export function parseMessageQueue(raw: string | null | undefined): MessageQueueState {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const state: MessageQueueState = {};
  for (const [sessionId, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!sessionId || DANGEROUS_KEYS.has(sessionId) || !Array.isArray(value)) continue;
    const seen = new Set<string>();
    const items: QueuedMessage[] = [];
    for (const entry of value) {
      if (items.length >= MESSAGE_QUEUE_LIMIT) break;
      const item = normalizeQueuedMessage(entry);
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
    if (items.length > 0) state[sessionId] = items;
  }
  return state;
}

export function loadMessageQueue(storage: QueueStorage | null = defaultStorage()): MessageQueueState {
  if (!storage) return {};
  try {
    return parseMessageQueue(storage.getItem(MESSAGE_QUEUE_STORAGE_KEY));
  } catch {
    return {};
  }
}

/** 写盘失败（配额满 / 被禁用）返回 false，但不抛错：内存队列继续可用。 */
export function saveMessageQueue(
  state: MessageQueueState,
  storage: QueueStorage | null = defaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(MESSAGE_QUEUE_STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

/** 解析暂停标志原文；坏 JSON / 非对象 / 非 true 值一律忽略（回落未暂停）。 */
export function parseMessageQueuePaused(raw: string | null | undefined): MessageQueuePausedState {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const state: MessageQueuePausedState = {};
  for (const [sessionId, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!sessionId || DANGEROUS_KEYS.has(sessionId)) continue;
    if (value === true) state[sessionId] = true;
  }
  return state;
}

export function loadMessageQueuePaused(
  storage: QueueStorage | null = defaultStorage(),
): MessageQueuePausedState {
  if (!storage) return {};
  try {
    return parseMessageQueuePaused(storage.getItem(MESSAGE_QUEUE_PAUSED_STORAGE_KEY));
  } catch {
    return {};
  }
}

export function saveMessageQueuePaused(
  state: MessageQueuePausedState,
  storage: QueueStorage | null = defaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(MESSAGE_QUEUE_PAUSED_STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function isSessionPaused(
  state: MessageQueuePausedState,
  sessionId: string | null | undefined,
): boolean {
  if (!sessionId) return false;
  if (!Object.prototype.hasOwnProperty.call(state, sessionId)) return false;
  return state[sessionId] === true;
}

function withSessionPaused(
  state: MessageQueuePausedState,
  sessionId: string,
  paused: boolean,
): MessageQueuePausedState {
  if (isSessionPaused(state, sessionId) === paused) return state;
  const next: MessageQueuePausedState = { ...state };
  if (paused) next[sessionId] = true;
  else delete next[sessionId];
  return next;
}

export function queueForSession(
  state: MessageQueueState,
  sessionId: string | null | undefined,
): QueuedMessage[] {
  if (!sessionId) return [];
  if (!Object.prototype.hasOwnProperty.call(state, sessionId)) return [];
  const items = state[sessionId];
  return Array.isArray(items) ? items : [];
}

function withQueue(
  state: MessageQueueState,
  sessionId: string,
  items: QueuedMessage[],
): MessageQueueState {
  const next: MessageQueueState = { ...state };
  if (items.length === 0) delete next[sessionId];
  else next[sessionId] = items;
  return next;
}

export type EnqueueOutcome = 'added' | 'empty' | 'full';

export interface EnqueueResult {
  state: MessageQueueState;
  outcome: EnqueueOutcome;
  item: QueuedMessage | null;
}

export interface EnqueueOptions {
  id?: string;
  createdAt?: number;
}

export function enqueueMessage(
  state: MessageQueueState,
  sessionId: string,
  text: string,
  injectedMessages?: readonly string[],
  options: EnqueueOptions = {},
): EnqueueResult {
  const clean = typeof text === 'string' ? text.trim() : '';
  if (!sessionId || !clean) return { state, outcome: 'empty', item: null };
  const current = queueForSession(state, sessionId);
  if (current.length >= MESSAGE_QUEUE_LIMIT) return { state, outcome: 'full', item: null };
  let id = typeof options.id === 'string' ? options.id.trim() : '';
  if (!id || current.some((entry) => entry.id === id)) id = createQueueItemId();
  const item: QueuedMessage = {
    id,
    text: clean,
    createdAt: typeof options.createdAt === 'number' && Number.isFinite(options.createdAt)
      ? options.createdAt
      : Date.now(),
  };
  const injected = normalizeInjectedMessages(injectedMessages);
  if (injected) item.injectedMessages = injected;
  return { state: withQueue(state, sessionId, [...current, item]), outcome: 'added', item };
}

/** 按 id 移除（成功出队或本地删除共用）；找不到时原样返回。 */
export function dequeueMessage(
  state: MessageQueueState,
  sessionId: string,
  itemId: string,
): { state: MessageQueueState; item: QueuedMessage | null } {
  const current = queueForSession(state, sessionId);
  const index = current.findIndex((entry) => entry.id === itemId);
  if (index < 0) return { state, item: null };
  const item = current[index];
  const next = current.filter((_, i) => i !== index);
  return { state: withQueue(state, sessionId, next), item };
}

export function editMessage(
  state: MessageQueueState,
  sessionId: string,
  itemId: string,
  text: string,
): { state: MessageQueueState; changed: boolean } {
  const clean = typeof text === 'string' ? text.trim() : '';
  if (!clean) return { state, changed: false };
  const current = queueForSession(state, sessionId);
  const index = current.findIndex((entry) => entry.id === itemId);
  if (index < 0 || current[index].text === clean) return { state, changed: false };
  const next = current.slice();
  next[index] = { ...next[index], text: clean };
  return { state: withQueue(state, sessionId, next), changed: true };
}

/**
 * 重排：把 itemId 上移（delta<0）或下移（delta>0）|delta| 格（UI 每次 ±1）。
 * 边界、找不到或 delta 无效时原样返回同一个 state；不修改入参。
 */
export function moveQueuedMessage(
  state: MessageQueueState,
  sessionId: string,
  itemId: string,
  delta: number,
): { state: MessageQueueState; moved: boolean } {
  if (!sessionId || !Number.isFinite(delta) || delta === 0) return { state, moved: false };
  const current = queueForSession(state, sessionId);
  const index = current.findIndex((entry) => entry.id === itemId);
  if (index < 0) return { state, moved: false };
  const step = Math.trunc(delta);
  const target = Math.max(0, Math.min(current.length - 1, index + step));
  if (step === 0 || target === index) return { state, moved: false };
  const next = current.slice();
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item);
  return { state: withQueue(state, sessionId, next), moved: true };
}

export function removeMessage(
  state: MessageQueueState,
  sessionId: string,
  itemId: string,
): { state: MessageQueueState; removed: boolean } {
  const result = dequeueMessage(state, sessionId, itemId);
  return { state: result.state, removed: result.item !== null };
}

export function clearQueue(
  state: MessageQueueState,
  sessionId: string,
): { state: MessageQueueState; cleared: boolean } {
  if (!Object.prototype.hasOwnProperty.call(state, sessionId)) return { state, cleared: false };
  return { state: withQueue(state, sessionId, []), cleared: true };
}

/** 彻底删除会话：整会话队列连带 paused 标志一起丢弃（软删不调用）。 */
export function forgetSessionQueue(state: MessageQueueState, sessionId: string): MessageQueueState {
  if (!sessionId || !Object.prototype.hasOwnProperty.call(state, sessionId)) return state;
  const next: MessageQueueState = { ...state };
  delete next[sessionId];
  return next;
}

export function forgetSessionPaused(
  state: MessageQueuePausedState,
  sessionId: string,
): MessageQueuePausedState {
  if (!sessionId || !Object.prototype.hasOwnProperty.call(state, sessionId)) return state;
  const next: MessageQueuePausedState = { ...state };
  delete next[sessionId];
  return next;
}

/** 自动出队观察基线：sessionId 是当前被观察的会话，status 是上次真实观测到的状态。 */
export interface QueueStatusWatch {
  sessionId: string | null;
  status: LocalSessionStatus | null;
}

/** 切换会话 / 加载 / 取消时重置基线：status=null 保证下一次观测不算「转移」。 */
export function resetQueueStatusWatch(sessionId: string | null): QueueStatusWatch {
  return { sessionId, status: null };
}

/**
 * 记录一次真实观测到的会话状态，并回答「是否刚发生 活跃态 → succeeded」。
 * 首次观测（status=null）、切会话、失败 / 取消 / idle 都不是自动出队信号。
 */
export function watchQueueStatus(
  watch: QueueStatusWatch,
  session: Pick<LocalSession, 'id' | 'status'>,
): { watch: QueueStatusWatch; shouldFlush: boolean } {
  if (watch.sessionId !== session.id) {
    return { watch: { sessionId: session.id, status: session.status }, shouldFlush: false };
  }
  const shouldFlush = watch.status !== null
    && isActiveStatus(watch.status)
    && session.status === 'succeeded';
  return { watch: { sessionId: session.id, status: session.status }, shouldFlush };
}

/**
 * R79：会话是否已回显这条用户消息（确认送达的判据）。
 *  - true：steps 里存在与发送文本一致的 user 步骤（主进程 ack 正常会带回 appendUserStep）；
 *  - false：steps 可用但没有这条回显 ⇒ 只是「已送达、待确认」；
 *  - null：拿不到 steps（旧主进程 / 残缺载荷）⇒ 无证据不构成「待确认」，按已确认处理。
 */
export function sessionMessageEcho(session: unknown, text: string): boolean | null {
  const rec = session as { steps?: unknown } | null | undefined;
  const steps = rec?.steps;
  if (!Array.isArray(steps)) return null;
  const wanted = typeof text === 'string' ? text.trim() : '';
  if (wanted === '') return null;
  const clipped = wanted.slice(0, 300);
  for (const raw of steps) {
    const step = raw as { kind?: unknown; detail?: unknown; summary?: unknown } | null;
    if (!step || step.kind !== 'user') continue;
    if (typeof step.detail === 'string' && step.detail.trim() === wanted) return true;
    if (typeof step.summary === 'string' && step.summary.trim() === clipped) return true;
  }
  return false;
}
export interface MessageQueueRuntimeDeps {
  initialState: MessageQueueState;
  /** 初始的每会话暂停标志（持久化读取）；缺省 = 全部未暂停。 */
  initialPausedState?: MessageQueuePausedState;
  getSelectedSessionId: () => string | null;
  isBusy: () => boolean;
  sendMessage: (input: { id: string; message: string; injectedMessages?: string[] }) => Promise<LocalSession>;
  /** 发送成功后的既有链路：merge 列表 + writeDetail(session)。 */
  onSession: (session: LocalSession) => void;
  /** 发送失败：走既有 fail(message, 'send', retry) 错误条 + 重试闭包。 */
  onSendError: (message: string, retry: () => void) => void;
  onClearActionError: () => void;
  onStateChange: (state: MessageQueueState) => void;
  onSendingChange: (itemId: string | null) => void;
  onErrorChange: (message: string | null) => void;
  onNoticeChange: (notice: string | null) => void;
  /** 暂停标志变化：写 localStorage + 刷新 React 状态。 */
  onPausedChange?: (state: MessageQueuePausedState) => void;
  /** R79：待确认集合变化（controller 用来触发重渲染；集合本身从 getAwaitingConfirmIds 读）。 */
  onAwaitingChange?: () => void;
  formatFull: (limit: number) => string;
  formatSendFailed: () => string;
  errorMessage: (error: unknown) => string;
  now?: () => number;
  makeId?: () => string;
}

export interface MessageQueueRuntime {
  getState(): MessageQueueState;
  enqueue(sessionId: string, text: string, injectedMessages?: readonly string[]): EnqueueOutcome;
  edit(sessionId: string, itemId: string, text: string): boolean;
  move(sessionId: string, itemId: string, delta: number): boolean;
  remove(sessionId: string, itemId: string): boolean;
  clear(sessionId: string): boolean;
  forgetSession(sessionId: string): boolean;
  sendNow(sessionId: string, itemId: string): void;
  retry(sessionId: string, itemId: string): void;
  setPaused(sessionId: string, paused: boolean): boolean;
  isPaused(sessionId: string): boolean;
  getPausedState(): MessageQueuePausedState;
  observeStatus(session: Pick<LocalSession, 'id' | 'status'> & { steps?: unknown }): void;
  /** R79：该会话当前「已送达待确认」的队列项 id（仅限仍在队列中的项）。 */
  getAwaitingConfirmIds(sessionId: string): string[];
  resetForSession(sessionId: string | null): void;
  invalidate(): void;
  drainPending(): void;
  isSending(): boolean;
}

/**
 * 队列运行时：把「状态转移 → 自动出队 → 单飞请求 → 成功出队/失败保留」收在一处，
 * 由 controller 用 ref 持有（回调每次渲染不变，读 ref 取最新选中会话 / busy）。
 */
/** R79：待确认集合（sessionId → itemId → 送达时刻）。独立闭包，避免撑大运行时函数体。 */
function createAwaitingBook(now: () => number, onChange: () => void) {
  const book = new Map<string, Map<string, number>>();
  const ttlMs = 120_000;
  const clearItem = (sessionId: string, itemId: string): void => {
    const set = book.get(sessionId);
    if (!set || !set.delete(itemId)) return;
    if (set.size === 0) book.delete(sessionId);
    onChange();
  };
  return {
    mark(sessionId: string, itemId: string): void {
      let set = book.get(sessionId);
      if (!set) { set = new Map(); book.set(sessionId, set); }
      set.set(itemId, now());
      onChange();
    },
    clearItem,
    clearSession(sessionId: string): void {
      if (book.delete(sessionId)) onChange();
    },
    /** 待确认 + 有界：超时未获回显则放回普通队列（可再次发送），不把条目永久钉死。 */
    isAwaiting(sessionId: string, itemId: string): boolean {
      const since = book.get(sessionId)?.get(itemId);
      if (since === undefined) return false;
      if (now() - since > ttlMs) { clearItem(sessionId, itemId); return false; }
      return true;
    },
    ids(sessionId: string): string[] {
      const set = book.get(sessionId);
      return set ? [...set.keys()] : [];
    },
  };
}

export function createMessageQueueRuntime(deps: MessageQueueRuntimeDeps): MessageQueueRuntime {
  let state = deps.initialState;
  let pausedState: MessageQueuePausedState = deps.initialPausedState ?? {};
  let watch = resetQueueStatusWatch(deps.getSelectedSessionId());
  let epoch = 0;
  let pendingAutoSessionId: string | null = null;
  let flight: { epoch: number; sessionId: string; itemId: string } | null = null;
  /** R79：待确认集合（sessionId → itemId → 送达时刻）；独立闭包，避免撑大运行时函数体。 */
  const awaiting = createAwaitingBook(
    () => (deps.now ? deps.now() : Date.now()),
    () => { deps.onAwaitingChange?.(); },
  );

  const commit = (next: MessageQueueState): void => {
    if (next === state) return;
    state = next;
    deps.onStateChange(next);
  };

  const isCurrent = (request: { epoch: number; sessionId: string; itemId: string }): boolean => (
    flight === request
    && epoch === request.epoch
    && deps.getSelectedSessionId() === request.sessionId
  );

  function drainPending(): void {
    const sessionId = pendingAutoSessionId;
    if (!sessionId) return;
    if (flight || deps.isBusy()) return;
    // 暂停只挂起自动续跑：待续跑标记保留，恢复后（setPaused(false)）再 drain。
    if (isSessionPaused(pausedState, sessionId)) return;
    if (deps.getSelectedSessionId() !== sessionId) { pendingAutoSessionId = null; return; }
    const queue = queueForSession(state, sessionId);
    if (queue.length === 0) { pendingAutoSessionId = null; return; }
    // R79：队首已送达待确认 ⇒ 保持挂起，等回显确认后再续（不重复发送）。
    if (awaiting.isAwaiting(sessionId, queue[0].id)) return;
    pendingAutoSessionId = null;
    void sendHead(sessionId);
  }

  async function sendHead(sessionId: string): Promise<void> {
    if (flight || deps.isBusy()) return;
    if (deps.getSelectedSessionId() !== sessionId) return;
    const head = queueForSession(state, sessionId)[0];
    if (!head) return;
    if (awaiting.isAwaiting(sessionId, head.id)) return;
    const request = { epoch, sessionId, itemId: head.id };
    flight = request;
    deps.onSendingChange(head.id);
    deps.onErrorChange(null);
    deps.onClearActionError();
    try {
      const session = await deps.sendMessage({
        id: sessionId,
        message: head.text,
        ...(head.injectedMessages ? { injectedMessages: head.injectedMessages } : {}),
      });
      // 会话切换 / 取消 / 卸载后 epoch 已变：过期回包整段丢弃（不写 detail、不动队列）。
      if (!isCurrent(request)) return;
      flight = null;
      deps.onSendingChange(null);
      if (sessionMessageEcho(session, head.text) === false) {
        // R79：ack 已回但会话尚未回显确认 —— 留在队列并禁止重复发送，等下一次详情回显确认。
        awaiting.mark(sessionId, head.id);
        deps.onSession(session);
      } else {
        awaiting.clearItem(sessionId, head.id);
        commit(dequeueMessage(state, sessionId, head.id).state);
        deps.onSession(session);
      }
    } catch (error) {
      if (!isCurrent(request)) return;
      flight = null;
      deps.onSendingChange(null);
      const message = deps.errorMessage(error) || deps.formatSendFailed();
      deps.onErrorChange(message);
      deps.onSendError(message, () => { sendNow(sessionId, head.id); });
    } finally {
      if (flight === request) {
        flight = null;
        deps.onSendingChange(null);
      }
      drainPending();
    }
  }

  function observeStatus(session: Pick<LocalSession, 'id' | 'status'> & { steps?: unknown }): void {
    if (deps.getSelectedSessionId() !== session.id) return;
    // R79：待确认项在会话回显后确认出队；仍挂起的自动续跑随后继续。
    const awaitingIds = awaiting.ids(session.id);
    if (awaitingIds.length > 0) {
      const queued = queueForSession(state, session.id);
      const confirmed: string[] = [];
      for (const itemId of awaitingIds) {
        const item = queued.find((entry) => entry.id === itemId);
        if (item && sessionMessageEcho(session, item.text) === true) confirmed.push(itemId);
      }
      if (confirmed.length > 0) {
        let nextState = state;
        for (const itemId of confirmed) {
          awaiting.clearItem(session.id, itemId);
          nextState = dequeueMessage(nextState, session.id, itemId).state;
        }
        commit(nextState);
        if (pendingAutoSessionId === session.id) drainPending();
      }
    }
    const result = watchQueueStatus(watch, session);
    watch = result.watch;
    // 待续跑只对「已 succeeded」有效：会话重新活跃 / 失败 / 取消时清掉旧标记。
    if (pendingAutoSessionId === session.id && session.status !== 'succeeded') {
      pendingAutoSessionId = null;
    }
    if (!result.shouldFlush) return;
    if (queueForSession(state, session.id).length === 0) return;
    pendingAutoSessionId = session.id;
    drainPending();
  }

  function sendNow(sessionId: string, itemId: string): void {
    if (flight || deps.isBusy()) return;
    if (deps.getSelectedSessionId() !== sessionId) return;
    const head = queueForSession(state, sessionId)[0];
    if (!head || head.id !== itemId) return;
    if (awaiting.isAwaiting(sessionId, head.id)) return;
    // 手动发送也是用户对「待续跑」的显式消费，避免恢复时再补发一条。
    if (pendingAutoSessionId === sessionId) pendingAutoSessionId = null;
    void sendHead(sessionId);
  }

  /**
   * 切换某会话的自动续跑暂停标志。发送中不允许切换（返回 false，不打断在途发送）。
   * 恢复时：若该会话有挂起的待续跑，或最后观测为 succeeded 且队列非空，立即 drain。
   */
  function setPaused(sessionId: string, paused: boolean): boolean {
    if (!sessionId || flight !== null) return false;
    const next = withSessionPaused(pausedState, sessionId, paused);
    if (next === pausedState) return false;
    pausedState = next;
    deps.onPausedChange?.(next);
    if (!paused) resumePending(sessionId);
    return true;
  }

  function resumePending(sessionId: string): void {
    if (pendingAutoSessionId === sessionId) {
      drainPending();
      return;
    }
    if (deps.getSelectedSessionId() !== sessionId) return;
    if (watch.sessionId !== sessionId || watch.status !== 'succeeded') return;
    if (queueForSession(state, sessionId).length === 0) return;
    if (flight || deps.isBusy()) return;
    pendingAutoSessionId = sessionId;
    drainPending();
  }

  function isPaused(sessionId: string): boolean {
    return isSessionPaused(pausedState, sessionId);
  }

  function enqueue(
    sessionId: string,
    text: string,
    injectedMessages?: readonly string[],
  ): EnqueueOutcome {
    const result = enqueueMessage(state, sessionId, text, injectedMessages, {
      id: deps.makeId?.(),
      createdAt: deps.now?.(),
    });
    if (result.outcome === 'full') {
      deps.onNoticeChange(deps.formatFull(MESSAGE_QUEUE_LIMIT));
      return 'full';
    }
    if (result.outcome === 'empty') return 'empty';
    deps.onNoticeChange(null);
    commit(result.state);
    return 'added';
  }

  function edit(sessionId: string, itemId: string, text: string): boolean {
    const result = editMessage(state, sessionId, itemId, text);
    if (!result.changed) return false;
    deps.onErrorChange(null);
    // R79：改了正文就不再是「已送达待确认」的那条 —— 放回普通队列。
    awaiting.clearItem(sessionId, itemId);
    commit(result.state);
    return true;
  }

  function move(sessionId: string, itemId: string, delta: number): boolean {
    // 发送中 / busy 时不允许重排，避免队首在途时顺序被改写。
    if (flight || deps.isBusy()) return false;
    const result = moveQueuedMessage(state, sessionId, itemId, delta);
    if (!result.moved) return false;
    commit(result.state);
    return true;
  }

  function remove(sessionId: string, itemId: string): boolean {
    const result = removeMessage(state, sessionId, itemId);
    if (!result.removed) return false;
    deps.onNoticeChange(null);
    awaiting.clearItem(sessionId, itemId);
    commit(result.state);
    return true;
  }

  function clear(sessionId: string): boolean {
    const result = clearQueue(state, sessionId);
    if (!result.cleared) return false;
    deps.onNoticeChange(null);
    deps.onErrorChange(null);
    awaiting.clearSession(sessionId);
    commit(result.state);
    return true;
  }

  /** purge 成功后调用：内存队列 + paused 都清；在途同会话回包一并作废。 */
  function forgetSession(sessionId: string): boolean {
    if (!sessionId) return false;
    const nextQueue = forgetSessionQueue(state, sessionId);
    const nextPaused = forgetSessionPaused(pausedState, sessionId);
    const changed = nextQueue !== state || nextPaused !== pausedState;
    if (flight?.sessionId === sessionId) invalidate();
    if (pendingAutoSessionId === sessionId) pendingAutoSessionId = null;
    if (watch.sessionId === sessionId) watch = resetQueueStatusWatch(null);
    awaiting.clearSession(sessionId);
    if (nextQueue !== state) commit(nextQueue);
    if (nextPaused !== pausedState) {
      pausedState = nextPaused;
      deps.onPausedChange?.(nextPaused);
    }
    deps.onNoticeChange(null);
    deps.onErrorChange(null);
    return changed;
  }

  function resetForSession(sessionId: string | null): void {
    epoch += 1;
    flight = null;
    pendingAutoSessionId = null;
    watch = resetQueueStatusWatch(sessionId);
    deps.onSendingChange(null);
    deps.onErrorChange(null);
    deps.onNoticeChange(null);
  }

  function invalidate(): void {
    epoch += 1;
    flight = null;
    pendingAutoSessionId = null;
    deps.onSendingChange(null);
  }

  return {
    getState: () => state,
    enqueue,
    edit,
    move,
    remove,
    clear,
    forgetSession,
    sendNow,
    retry: sendNow,
    setPaused,
    isPaused,
    getPausedState: () => ({ ...pausedState }),
    observeStatus,
    getAwaitingConfirmIds: (sessionId) => awaiting.ids(sessionId).filter((id) => queueForSession(state, sessionId).some((item) => item.id === id)),
    resetForSession,
    invalidate,
    drainPending,
    isSending: () => flight !== null,
  };
}
