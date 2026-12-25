/**
 * ALLOW: 离线队列的入队/补发/重试/幂等键复用/trySendNow 单飞同属一个状态机（互斥与 FIFO 语义不可分）；拆分属独立重构任务。
 * C4 员工会话离线发送队列 hook（React，无 electron 依赖）。
 *
 * 职责：把纯函数模型（employee-outbox.ts）投影成组件状态，并驱动发送。
 *  - `enqueue(text)`：入队（只收 followup 正文）并立刻尝试 flush；
 *  - `trySendNow(text)`：走「立即发送」快路径——**仅当队列为空且没有 flush 在跑**时
 *    才直接调 sendText；队列非空时返回 false，调用方应改为 enqueue 以保持 FIFO 顺序；
 *  - `flush(force?)`：按 FIFO 逐条调用 sendText，成功即出队并继续，失败停止（保留剩余）；
 *    默认尊重 `online()`，`force=true`（手动重试）跳过在线判断；
 *  - 自动重试：`window` 的 `online` 事件 + 仅当有 items 时的 15s 定时器（可清理）；
 *  - 并发锁 `busyRef`：flush / trySendNow / retryItem 互斥，防重入；
 *  - 切 sessionId：generation 递增作废旧回调，重新读该会话队列；在途发送若成功后
 *    属于旧会话，则只回写旧会话的存储（出队），不碰新会话状态；
 *  - unmount 后不再 setState（mountedRef + 定时器/事件清理）。
 *
 * 注入契约：
 *  - `sendText(text, clientMessageId)` 返回 `Promise<boolean>`，`true` = 确认送达；抛错按
 *    false 处理。`clientMessageId` 是该条目的**稳定幂等键**（见 `outboxClientMessageIdOf`），
 *    `null` = 这个 id 不能当键（发不带键的请求，退化为旧行为）。
 *    该函数**不要**用调用方自身以渲染闭包为闸的 busy 包装（例如 SessionPane 的 `run`
 *    会 `if (busy) return false`，上一次发送后闭包里的 busy 仍是 'send'，下一次会被
 *    直接判 false 停住整条 FIFO）——建议传「直发 + 成功后 refresh」的稳定函数。
 *  - `online()` 缺省读 `navigator.onLine`（读不到按在线处理）。
 *  - `storage` / `now` / `retryIntervalMs` 主要给 selftest 注入；生产省略。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  OUTBOX_LIMIT,
  OUTBOX_TEXT_MAX,
  OUTBOX_TTL_MS,
  enqueueOutbox,
  isOutboxTextValid,
  newOutboxClientMessageId,
  outboxClientMessageIdOf,
  outboxItemCount,
  readOutbox,
  removeOutboxItem,
  takeNextOutbox,
  writeOutbox,
  type OutboxItem,
  type OutboxRejectReason,
  type OutboxStorageLike,
} from './employee-outbox';

/** 自动重试间隔：15s（仅在当前会话有 items 时挂定时器）。 */
export const OUTBOX_RETRY_INTERVAL_MS = 15_000;

const OUTBOX_TTL_HOURS = Math.round(OUTBOX_TTL_MS / 3_600_000);

/** hook 面向 UI 的提示文案（中文；OutboxPanel 直接展示 `notice`）。 */
export const OUTBOX_NOTICES = {
  queued: '已加入待发送，恢复在线后会自动补发。',
  duplicate: '这条消息已在待发送队列中。',
  full: `待发送队列已满（每会话最多 ${OUTBOX_LIMIT} 条），请先重试或删除旧消息。`,
  invalid: `消息内容需为 1–${OUTBOX_TEXT_MAX} 字。`,
  notFollowup: '只有普通消息（followup）可以加入待发送队列。',
  noSession: '当前会话尚未就绪，消息未加入待发送。',
  failed: '待发送消息发送失败，稍后会自动重试。',
  retryFailed: '重试失败，消息仍保留在待发送队列中。',
  ttlHint: `超过 ${OUTBOX_TTL_HOURS} 小时未发送的条目会自动清理。`,
} as const;

export interface UseEmployeeOutboxOptions {
  sessionId: string;
  /**
   * 确认送达返回 true；失败返回 false（或抛错，按 false 处理）。
   *
   * C6：第二个参数是幂等键（同一条目每次重试都相同；`null` = 发不带键的请求）。
   */
  sendText: (text: string, clientMessageId: string | null) => Promise<boolean>;
  /** 缺省读 navigator.onLine（读不到按在线处理）。 */
  online?: () => boolean;
  /** selftest 注入：存储替身（省略用 window.localStorage → 内存兜底）。 */
  storage?: OutboxStorageLike | null;
  /** selftest 注入：当前时间（毫秒）。 */
  now?: () => number;
  /** selftest 注入：自动重试间隔（毫秒），默认 15s。 */
  retryIntervalMs?: number;
  /** selftest 注入：直发幂等键生成器（省略用 `now + Math.random`）。 */
  makeClientMessageId?: (now: number) => string;
}

export interface UseEmployeeOutboxResult {
  items: OutboxItem[];
  /** 入队并尝试 flush；返回 true 表示已成功进入队列（false 时文案见 notice）。 */
  enqueue(text: string): boolean;
  /** 立即发送快路径：成功 true；失败 / 队列非空 / 正忙 / 非法正文 → false。 */
  trySendNow(text: string): Promise<boolean>;
  /** 手动重试某条（成功出队）；失败保留。正忙时返回 false。 */
  retryItem(id: string): Promise<boolean>;
  /** 手动全部重试（FIFO，跳过 online() 判断）。 */
  retryAll(): Promise<void>;
  removeItem(id: string): void;
  /** 手动触发一次 flush（force=true 跳过 online 判断）。 */
  flush(force?: boolean): Promise<void>;
  sending: boolean;
  notice: string | null;
}

function defaultOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  if (typeof navigator.onLine !== 'boolean') return true;
  return navigator.onLine;
}

/** 只在渲染后把最新值放进 ref（供稳定回调读到最新 props）。 */
function useLatest<T>(value: T): { current: T } {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  });
  return ref;
}

function outboxListsEqual(a: readonly OutboxItem[], b: readonly OutboxItem[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x.id !== y.id || x.sessionId !== y.sessionId || x.text !== y.text || x.createdAt !== y.createdAt) {
      return false;
    }
  }
  return true;
}

function noticeForReject(reason?: OutboxRejectReason): string {
  switch (reason) {
    case 'duplicate':
      return OUTBOX_NOTICES.duplicate;
    case 'full':
      return OUTBOX_NOTICES.full;
    case 'not-followup':
      return OUTBOX_NOTICES.notFollowup;
    case 'no-session':
      return OUTBOX_NOTICES.noSession;
    default:
      return OUTBOX_NOTICES.invalid;
  }
}

export function useEmployeeOutbox(options: UseEmployeeOutboxOptions): UseEmployeeOutboxResult {
  const {
    sessionId,
    sendText,
    online,
    storage = null,
    now,
    retryIntervalMs = OUTBOX_RETRY_INTERVAL_MS,
    makeClientMessageId,
  } = options;
  const nowFn = now ?? Date.now;

  const [items, setItems] = useState<OutboxItem[]>(() => readOutbox(sessionId, storage, nowFn()));
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  /** 当前会话 id（切会话由 effect 更新；异步回调以此判断串号）。 */
  const sessionRef = useRef(sessionId);
  /** 会话代次：每次真正切换 sessionId 才递增，作废旧会话的在途回调。 */
  const generationRef = useRef(0);
  /** items 的同步镜像：异步循环 / 事件回调里不能等 setState 生效。 */
  const itemsRef = useRef<OutboxItem[]>(items);
  /** 并发锁：flush / trySendNow / retryItem 互斥。 */
  const busyRef = useRef(false);
  /** 忙碌期间又被要求 flush → 当前一轮结束后补跑一次。 */
  const reflushRef = useRef(false);
  const reflushForceRef = useRef(false);
  const mountedRef = useRef(true);
  /**
   * C6：直发失败时已用掉的那个幂等键（按 trim 后的正文索引）。
   *
   * 为什么需要它：`trySendNow` 失败后调用方会把同一段文本 `enqueue`，而入队默认生成
   * **新** id ⇒ 补发会带一个新键，服务端就当它是一条新消息（响应丢失时正好多写一轮）。
   * 记住那次直发的键、入队时复用，才让「先直发再补发」落在同一个幂等域里。
   * 上限与队列同量级：条目用完即删，异常积累时丢最旧的（`Map` 保持插入序）。
   */
  const directKeysRef = useRef(new Map<string, string>());

  const sendTextRef = useLatest(sendText);
  /** C6：直发幂等键生成器（省略时用 now + Math.random 的默认实现）。 */
  const makeKeyRef = useLatest(
    makeClientMessageId ?? ((at: number) => newOutboxClientMessageId(at)),
  );
  const onlineRef = useLatest(online ?? defaultOnline);
  const storageRef = useLatest(storage);
  const nowRef = useLatest(nowFn);
  const intervalRef = useLatest(retryIntervalMs);

  /**
   * 一条已确认送达后的出队：若仍是同一会话（且同代次）→ 更新内存状态并落盘；
   * 否则只回写**它所属会话**的存储（发送已成功，旧队列里该条必须移除，避免重复补发）。
   */
  const settleSent = useCallback((sid: string, item: OutboxItem, gen: number): void => {
    const at = nowRef.current();
    if (sessionRef.current === sid && generationRef.current === gen) {
      const next = removeOutboxItem(itemsRef.current, item.id);
      itemsRef.current = next;
      writeOutbox(sid, next, storageRef.current, at);
      if (mountedRef.current) setItems(next);
      return;
    }
    const stored = readOutbox(sid, storageRef.current, at);
    writeOutbox(sid, removeOutboxItem(stored, item.id), storageRef.current, at);
  }, []);

  const flush = useCallback(async (force = false): Promise<void> => {
    if (busyRef.current) {
      reflushRef.current = true;
      if (force) reflushForceRef.current = true;
      return;
    }
    const sid = sessionRef.current;
    if (!sid) return;
    if (!force && !onlineRef.current()) return;
    busyRef.current = true;
    const gen = generationRef.current;
    if (mountedRef.current) setSending(true);
    let sentAny = false;
    let failed = false;
    try {
      for (;;) {
        if (!mountedRef.current) break;
        if (generationRef.current !== gen || sessionRef.current !== sid) break;
        const at = nowRef.current();
        const taken = takeNextOutbox(itemsRef.current, sid, at);
        if (!outboxListsEqual(taken.items, itemsRef.current)) {
          itemsRef.current = taken.items;
          writeOutbox(sid, taken.items, storageRef.current, at);
          if (mountedRef.current && generationRef.current === gen) setItems(taken.items);
        }
        if (!taken.item) break;
        let ok = false;
        try {
          // C6：队列条目的 `id` 原样复用为幂等键——重放因此不会多写一轮。
          ok =
            (await sendTextRef.current(
              taken.item.text,
              outboxClientMessageIdOf(taken.item),
            )) === true;
        } catch {
          ok = false;
        }
        if (!ok) {
          failed = true;
          break;
        }
        sentAny = true;
        settleSent(sid, taken.item, gen);
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) {
        setSending(false);
        if (failed) setNotice(OUTBOX_NOTICES.failed);
        else if (sentAny) setNotice(null);
      }
    }
    if (reflushRef.current) {
      const nextForce = reflushForceRef.current;
      reflushRef.current = false;
      reflushForceRef.current = false;
      void flush(nextForce);
    }
  }, [settleSent]);

  const drainRequeue = useCallback((): void => {
    if (!reflushRef.current) return;
    const nextForce = reflushForceRef.current;
    reflushRef.current = false;
    reflushForceRef.current = false;
    void flush(nextForce);
  }, [flush]);

  const enqueue = useCallback((text: string): boolean => {
    const sid = sessionRef.current;
    if (!sid) {
      if (mountedRef.current) setNotice(OUTBOX_NOTICES.noSession);
      return false;
    }
    const at = nowRef.current();
    // C6：若这段文本刚刚直发失败，入队时沿用那次已经发给服务端的键（见 directKeysRef）。
    const carry = directKeysRef.current.get(text.trim()) ?? null;
    const result = carry
      ? enqueueOutbox(itemsRef.current, { sessionId: sid, text, id: carry }, at)
      : enqueueOutbox(itemsRef.current, { sessionId: sid, text }, at);
    if (carry && (result.added || result.reason === "duplicate")) {
      directKeysRef.current.delete(text.trim());
    }
    if (!outboxListsEqual(result.items, itemsRef.current)) {
      itemsRef.current = result.items;
      writeOutbox(sid, result.items, storageRef.current, at);
      if (mountedRef.current) setItems(result.items);
    }
    if (!result.added) {
      if (mountedRef.current) setNotice(noticeForReject(result.reason));
      return false;
    }
    if (mountedRef.current) setNotice(OUTBOX_NOTICES.queued);
    void flush();
    return true;
  }, [flush]);

  const trySendNow = useCallback(async (text: string): Promise<boolean> => {
    const sid = sessionRef.current;
    if (!sid) return false;
    const trimmed = typeof text === 'string' ? text.trim() : '';
    if (!isOutboxTextValid(trimmed)) return false;
    if (busyRef.current) return false;
    // 队列非空：不插队，交给 enqueue 追加到队尾，由 flush 保序补发。
    if (outboxItemCount(itemsRef.current, sid) > 0) return false;
    busyRef.current = true;
    if (mountedRef.current) setSending(true);
    // C6：直发没有队列条目可复用 id，现场生成一个稳定键（同一次点击的重发才对得上）。
    const key = makeKeyRef.current(nowRef.current());
    let ok = false;
    try {
      ok = (await sendTextRef.current(trimmed, key)) === true;
    } catch {
      ok = false;
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setSending(false);
    }
    // 失败：把这把键留给随后同一段文本的 enqueue（否则补发会被当成一条「新消息」）。
    // 成功：键用完即弃，避免同一段文本以后被误认成这次发送。
    const pendingKeys = directKeysRef.current;
    if (ok) {
      pendingKeys.delete(trimmed);
    } else {
      pendingKeys.set(trimmed, key);
      while (pendingKeys.size > OUTBOX_LIMIT) {
        const oldest = pendingKeys.keys().next().value;
        if (oldest === undefined) break;
        pendingKeys.delete(oldest);
      }
    }
    drainRequeue();
    return ok;
  }, [drainRequeue]);

  const retryItem = useCallback(async (id: string): Promise<boolean> => {
    if (busyRef.current) return false;
    const sid = sessionRef.current;
    if (!sid) return false;
    const at = nowRef.current();
    const taken = takeNextOutbox(itemsRef.current, sid, at);
    if (!outboxListsEqual(taken.items, itemsRef.current)) {
      itemsRef.current = taken.items;
      writeOutbox(sid, taken.items, storageRef.current, at);
      if (mountedRef.current) setItems(taken.items);
    }
    const item = taken.items.find((entry) => entry.id === id);
    if (!item) return false;
    busyRef.current = true;
    const gen = generationRef.current;
    if (mountedRef.current) setSending(true);
    let ok = false;
    try {
      try {
        // C6：手动重试**复用同一条目的 id**（不是新生成）——这正是「重试不重复落库」的关键。
        ok =
          (await sendTextRef.current(
            item.text,
            outboxClientMessageIdOf(item),
          )) === true;
      } catch {
        ok = false;
      }
      if (ok) settleSent(sid, item, gen);
    } finally {
      busyRef.current = false;
      if (mountedRef.current) {
        setSending(false);
        if (generationRef.current === gen) setNotice(ok ? null : OUTBOX_NOTICES.retryFailed);
      }
    }
    drainRequeue();
    return ok;
  }, [settleSent, drainRequeue]);

  const retryAll = useCallback((): Promise<void> => flush(true), [flush]);

  const removeItem = useCallback((id: string): void => {
    const sid = sessionRef.current;
    if (!sid) return;
    const next = removeOutboxItem(itemsRef.current, id);
    if (next.length === itemsRef.current.length) return;
    itemsRef.current = next;
    writeOutbox(sid, next, storageRef.current, nowRef.current());
    if (mountedRef.current) {
      setItems(next);
      if (next.length === 0) setNotice(null);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 会话切换：作废旧代次 → 重新读该会话队列 → 尝试补发。
  useEffect(() => {
    if (sessionRef.current !== sessionId) {
      generationRef.current += 1;
      sessionRef.current = sessionId;
    }
    const loaded = readOutbox(sessionId, storageRef.current, nowRef.current());
    itemsRef.current = loaded;
    setItems(loaded);
    setNotice(null);
    void flush();
  }, [sessionId, flush]);

  // 自动重试：仅当当前会话有 items 时挂 15s 定时器（items 清空 / 切走 / unmount 即清）。
  const hasItems = items.length > 0;
  useEffect(() => {
    if (!hasItems) return undefined;
    const timer = setInterval(() => {
      void flush();
    }, intervalRef.current);
    return () => clearInterval(timer);
  }, [hasItems, retryIntervalMs, flush, intervalRef]);

  // 恢复在线：立刻尝试补发（监听器常驻，成本可忽略；只有有 items 才会真的发送）。
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
    const onOnline = (): void => {
      void flush();
    };
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('online', onOnline);
    };
  }, [flush]);

  return {
    items,
    enqueue,
    trySendNow,
    retryItem,
    retryAll,
    removeItem,
    flush,
    sending,
    notice,
  };
}
