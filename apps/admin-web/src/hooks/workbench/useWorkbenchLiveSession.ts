// ALLOW: Wave 44–58 功能与测试集中本文件（useWorkbenchLiveSession@L97 函数体 362 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Live workbench session transport: SSE primary with dynamic `fromSeq` resume,
 * REST polling fallback only on stream failure, and per-session cleanup.
 *
 * This collaborator owns a single effect for one `sessionId`. Switching the
 * session unmounts the effect, which closes the old stream and stops polling —
 * two streams for one page are therefore impossible by construction.
 *
 * Cursor contract: backend replay uses `WHERE seq > fromSeq`, then emits
 * `synced.lastSeq` as the last replayed seq. The next stream must send that
 * exact `lastSeq`, never `lastSeq + 1` (which would drop the next event).
 */
import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { getApiBaseUrl } from '../../api/client';
import { createSseClient, type SseClient, type SseClientStatus } from '../../api/sse-client';
import {
  applyWorkbenchFrame,
  mergeSyncedDetail,
  mergeWorkbenchLiveSnapshot,
  normalizeReadCursor,
  normalizeWorkbenchLostReason,
  parseWorkbenchFrame,
  parseWorkbenchLiveSnapshot,
  parseWorkbenchStreamLost,
  type WorkbenchStreamStatus,
  type WorkbenchStreamLostInfo,
} from '../../pages/workbench/stream';
import { isTerminalStatus } from '../../pages/workbench/session-status';
import type { WorkbenchSessionDetail } from '../../pages/workbench/types-public';
import { createRestPolling, DetailRetryController } from './detail-error';

export interface WorkbenchLiveSessionOptions {
  sessionId: string | null;
  detailRef: MutableRefObject<WorkbenchSessionDetail | null>;
  lastSeqRef: MutableRefObject<number>;
  setDetail: (next: WorkbenchSessionDetail | null) => void;
  setStreamStatus: (status: WorkbenchStreamStatus) => void;
  setHistoryTruncated?: (truncated: boolean) => void;
  fetchDetail: (id: string) => Promise<WorkbenchSessionDetail | null>;
  onUnauthorized: () => void;
  /** 首屏详情失败：右栏据此切错误块（R10-02）。 */
  onDetailError?: (error: unknown) => void;
  /** 首屏详情恢复（bootstrap / 重试成功）。 */
  onDetailReady?: () => void;
  /** 用户手动重试的 loading 反馈。 */
  onDetailRetrying?: (retrying: boolean) => void;
  /** `lost` 帧：流失去上游（非终态）。resumable=false 时本 hook 会封流并置 lost。 */
  onStreamLost?: (info: WorkbenchStreamLostInfo) => void;
  /** `synced.lostReason`：上次断流原因；普通重连/终态清空（null）。 */
  onReconnectReason?: (reason: string | null) => void;
  /** `synced.readCursor`：当前 viewer 已读位点；缺失为 null（未知，不得当 0）。 */
  onReadCursor?: (cursor: number | null) => void;
  /** R82-X4：最近一次成功同步的时刻（ms epoch：synced 帧 / 流建立 / durable 事件）。供连接陈旧判定。 */
  onSynced?: (at: number) => void;
}

export interface WorkbenchLiveSessionResult {
  retryDetail: () => void;
}

/**
 * Backend `AgentEventStreamService.streamSession` dispatches only these named
 * SSE events. `kind` values such as `token_delta` are durable-event payload
 * fields, never SSE event names — subscribing to them dropped every live frame.
 */
const SSE_EVENTS = [
  'event',
  'delta',
  'synced',
  'lost',
  'resync',
  'resync_required',
  'heartbeat',
  'error',
] as const;

/**
 * 后端 agent_events 表实际持久化的终态 kind 只有 `session_finished`
 * （AGENT_EVENT_KINDS）；其余终态 kind 是 normalizeDurableEvent 的防御性兼容。
 * `status_changed` 是实时 delta 的形态，不会作为重放终态到达。
 */
const REPLAY_TERMINAL_KINDS = new Set([
  'session_finished', 'succeeded', 'failed', 'aborted', 'budget_exceeded',
]);

/** PERF-03：仅纯文本流式增量帧合批到单次 RAF，其余结构/状态/终态帧同步 flush。 */
const RAF_BATCHED_DELTA_TYPES = new Set(['token_delta', 'reasoning_delta']);

const POLL_INTERVAL_MS = 2000;

/** Backend replay is `seq > fromSeq`; resume with the last observed seq itself. */
export function workbenchStreamQuery(lastSeq: number): Record<string, number> {
  return lastSeq > 0 ? { fromSeq: lastSeq } : {};
}

function numericSeq(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

export function useWorkbenchLiveSession({
  sessionId,
  detailRef,
  lastSeqRef,
  setDetail,
  setStreamStatus,
  setHistoryTruncated,
  fetchDetail,
  onUnauthorized,
  onDetailError,
  onDetailReady,
  onDetailRetrying,
  onStreamLost,
  onReconnectReason,
  onReadCursor,
  onSynced,
}: WorkbenchLiveSessionOptions): WorkbenchLiveSessionResult {
  // `popstate` / URL 切换只改 sessionId，不会清 detailRef/lastSeqRef；在 effect
  // 入口记录上一会话，切换时统一丢弃旧会话的游标与时间线（同 session 重跑不动）。
  const activeSessionRef = useRef<string | null>(null);
  const retryDetailRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const previousSessionId = activeSessionRef.current;
    activeSessionRef.current = sessionId;

    if (!sessionId) {
      setDetail(null);
      lastSeqRef.current = 0;
      setHistoryTruncated?.(false);
      return;
    }

    if (previousSessionId !== sessionId) {
      lastSeqRef.current = 0;
      setHistoryTruncated?.(false);
      // 旧 detail 属于上一个 session：先清空，bootstrap 成功后再替换；避免切换
      // 瞬间或 bootstrap 返回 null 时继续显示/复用旧会话的时间线。
      if (detailRef.current && detailRef.current.sessionId !== sessionId) {
        setDetail(null);
      }
    }

    let alive = true;
    let client: SseClient | null = null;
    let streamEpoch = 0;
    // R246：`synced` 边界到达前属于重放期。重放期的终态 durable event 不能
    // 关闭流，否则后端紧随其后的权威 `synced`（及其 REST 补齐）会被 epoch guard
    // 丢弃；把关闭推迟到 synced 边界之后。`replayTerminalSeen` 只记「synced 前
    // 见到过终态」，synced 的权威 status 非终态时不误关仍在运行的流。
    let syncedReceived = false;
    let replayTerminalSeen = false;
    let promotedFromPolling = false;
    const activeId = sessionId;

    // PERF-03：高频 token_delta / reasoning_delta 合批到单次 requestAnimationFrame
    // 递交 React 状态更新；同时同步推进 detailRef.current，保证后续帧、快照合并与
    // 既有单测读取 detailRef 始终看到最新累计文本。遇到非 delta 帧、终态或清理时
    // 立即取消挂起 RAF 并同步 flush。
    let pendingDeltaDetail: WorkbenchSessionDetail | null = null;
    let deltaRafId: number | null = null;

    const cancelPendingDeltaRaf = () => {
      if (deltaRafId !== null) {
        if (typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(deltaRafId);
        }
        deltaRafId = null;
      }
    };

    const flushPendingDelta = () => {
      cancelPendingDeltaRaf();
      if (!alive || !pendingDeltaDetail) {
        pendingDeltaDetail = null;
        return;
      }
      const committed = pendingDeltaDetail;
      pendingDeltaDetail = null;
      setDetail(committed);
    };

    const scheduleDeltaCommit = (next: WorkbenchSessionDetail) => {
      detailRef.current = next;
      if (typeof requestAnimationFrame !== 'function') {
        cancelPendingDeltaRaf();
        pendingDeltaDetail = null;
        setDetail(next);
        return;
      }
      pendingDeltaDetail = next;
      if (deltaRafId !== null) return;
      deltaRafId = requestAnimationFrame(() => {
        deltaRafId = null;
        if (!alive || !pendingDeltaDetail) {
          pendingDeltaDetail = null;
          return;
        }
        const committed = pendingDeltaDetail;
        pendingDeltaDetail = null;
        setDetail(committed);
      });
    };

    /**
     * R260：`replace` 只属于 bootstrap 首次加载（权威首屏）；轮询、`synced` 与
     * `rebuildStream` 的 REST 快照都是「已落库」视图，可能落后于本地最后一拍
     * delta。已有同 session detail 时必须按 seq 保守合并，保留本地更长的
     * content/reasoning 与已落定的终态/conclusion，同时采用服务端新增的步骤、
     * 工具调用与审批行。
     */
    const applySnapshot = (
      next: WorkbenchSessionDetail | null,
      mode: 'replace' | 'merge' = 'replace',
    ): WorkbenchSessionDetail | null => {
      if (!alive || !next) return null;
      cancelPendingDeltaRaf();
      pendingDeltaDetail = null;
      const local = detailRef.current;
      if (mode === 'replace' || !local || local.sessionId !== next.sessionId) {
        setDetail(next);
        return next;
      }
      const merged = mergeSyncedDetail(local, next);
      setDetail(merged);
      return merged;
    };

    // SSE 断线后的 REST 轮询兜底（2s 一拍、失败继续、终态停止、健康后提升回 SSE）。
    // 实现抽到 detail-error.ts 以控制本函数体量，语义与旧 startPolling 一致。
    const restPolling = createRestPolling({
      intervalMs: POLL_INTERVAL_MS,
      load: () => fetchDetail(activeId),
      apply: (next) => applySnapshot(next, 'merge'),
      isTerminal: (detail) => isTerminalStatus(detail.status),
      canPromote: () => !promotedFromPolling && typeof EventSource !== 'undefined',
      onPromote: () => {
        promotedFromPolling = true;
        attachStream();
      },
    });

    const stopPolling = () => restPolling.stop();
    const startPolling = () => {
      if (!alive || restPolling.isActive()) return;
      setStreamStatus('polling');
      restPolling.start();
    };

    function attachStream() {
      if (!alive || typeof EventSource === 'undefined') return;
      const epoch = ++streamEpoch;
      syncedReceived = false;
      replayTerminalSeen = false;
      // R274：每个新建的 SSE client 都重新授予一次 healthy poll → live 提升额度。
      // 断连后轮询恢复会再次 attachStream；若不在此复位，第二次断连时
      // promotedFromPolling 仍为 true，用户永久停留在 REST 轮询与降级横幅。
      promotedFromPolling = false;
      client?.close();
      const events: Record<string, (e: MessageEvent) => void> = {};
      for (const name of SSE_EVENTS) {
        events[name] = (e) => handleFrame(e.data, epoch, name);
      }

      client = createSseClient({
        baseUrl: getApiBaseUrl(),
        path: `/workbench/sessions/${encodeURIComponent(activeId)}/stream`,
        query: () => workbenchStreamQuery(lastSeqRef.current),
        reconnect: false,
        onStatus: (s: SseClientStatus) => {
          if (!alive || epoch !== streamEpoch) return;
          if (s === 'live') {
            setStreamStatus('live');
            stopPolling();
            onSynced?.(Date.now());
          } else if (s === 'reconnecting') {
            setStreamStatus('polling');
            startPolling();
          } else {
            setStreamStatus('connecting');
          }
        },
        onMessage: (e) => handleFrame(e.data, epoch),
        events,
      });
    }

    function rebuildStream() {
      if (!alive) return;
      flushPendingDelta();
      // Invalidate frames queued by the old subscriber before closing it.
      streamEpoch += 1;
      client?.close();
      client = null;
      setStreamStatus('connecting');
      // resync 后 REST 仍是已落库视图：与本地流式尾部合并，不能整段 replace。
      void fetchDetail(activeId)
        .then((next) => applySnapshot(next, 'merge'))
        .catch(() => { /* poll owns retries */ });
      // R277/P3：attachStream 复位 replayTerminalSeen/syncedReceived（普通建流
      // 语义不变）。但 resync 前已见的重放终态把关闭推迟到权威 synced，不能
      // 因重建而丢失：保存并在 attach 后仅恢复该 defer 标记，使新流的 terminal
      // synced 仍走关闭分支。非终态 resync 不恢复，逐字不变。
      const pendingTerminal = replayTerminalSeen;
      attachStream();
      if (pendingTerminal) replayTerminalSeen = true;
    }

    const handleFrame = (data: string, epoch: number, sseEventName?: string) => {
      if (!alive || epoch !== streamEpoch) return;
      // R82-X5：服务端 15s 保活命名帧（与 `: ping` 注释并行）——只刷新「最近一次
      // 存活信号」的时间，不推进 lastSeq、不触发重拉、不产生未读。
      if (sseEventName === 'heartbeat') {
        onSynced?.(Date.now());
        return;
      }
      // Named SSE events do not repeat their name inside `data`; pass it in so
      // the parser can distinguish `event` from `delta` before reading payload.
      const frame = parseWorkbenchFrame(data, sseEventName);
      if (!frame) return;

      if (frame.type === 'lost') {
        const info = parseWorkbenchStreamLost(frame);
        if (!info) return;
        onStreamLost?.(info);
        // resumable=false：上游不会再恢复（如服务关闭）——显式 lost 并封流，
        // 绝不进入自动重建循环；resumable=true 交给既有轮询/重连路径。
        if (!info.resumable) {
          cancelPendingDeltaRaf();
          pendingDeltaDetail = null;
          setStreamStatus('lost');
          streamEpoch += 1;
          client?.close();
          client = null;
        }
        return;
      }

      const syncedSeq = numericSeq(frame.lastSeq);
      if (syncedSeq !== null) lastSeqRef.current = Math.max(lastSeqRef.current, syncedSeq);

      if (frame.type === 'synced') {
        flushPendingDelta();
        syncedReceived = true;
        onSynced?.(Date.now());
        setHistoryTruncated?.(frame.truncated === true || frame.hasMore === true);
        onReconnectReason?.(normalizeWorkbenchLostReason(frame.lostReason));
        onReadCursor?.(normalizeReadCursor(frame.readCursor));
        const status = typeof frame.status === 'string' && frame.status ? frame.status : null;
        // R261：终态 synced 的落库文本已在 REST steps 里完整存在；snapshot 是
        // 会话级累计文本，不能再改 steps，必须让位给权威 REST。
        const terminalSnapshot = status !== null && isTerminalStatus(status);
        // R244：`synced.status` 是后端重放后重新 findById 得到的权威状态，必须
        // 在帧的同步阶段先于 REST 落地。旧实现只把终态交给 REST 的
        // applySnapshot，REST 慢/失败时 UI 会永久停在 running。这里只收敛
        // status，不改 steps —— 终态 steps 仍由 REST 权威快照收敛。
        if (terminalSnapshot && status !== null) {
          const current = detailRef.current;
          if (current && current.status !== status) {
            setDetail({ ...current, status });
          }
        }
        // 后端 mid-stream 快照（content/reasoning）是比 REST 更新的一手数据：
        // 有它就合并本地尾部并跳过额外 REST，没有才回退到详情接口。
        const snapshot = parseWorkbenchLiveSnapshot(frame.snapshot);
        const previous = detailRef.current;
        if (
          !terminalSnapshot
          && snapshot
          && previous
          && (snapshot.content !== undefined || snapshot.reasoning !== undefined)
        ) {
          const merged = mergeWorkbenchLiveSnapshot(previous, snapshot);
          const keepTerminal = status !== null
            && isTerminalStatus(merged.status)
            && !isTerminalStatus(status);
          setDetail(status !== null && !keepTerminal ? { ...merged, status } : merged);
          return;
        }
        if (!terminalSnapshot && snapshot?.phase && previous) {
          // 只有 phase 的快照不足以补齐步骤，保留它再走 REST；合并时以本地
          // phase 兜底（REST detail 的 normalize 目前不投影 phase）。
          setDetail({ ...previous, phase: snapshot.phase });
        }
        void fetchDetail(activeId)
          .then((next) => applySnapshot(next, 'merge'))
          .catch(() => { /* poll owns retries */ });
        // R246：重放期终态事件的关闭点推迟到这里。REST 补齐已调度（其回调只受
        // alive 约束、不受 epoch 影响），权威 synced 落地后再关流不会丢数据。
        if (replayTerminalSeen && terminalSnapshot) {
          streamEpoch += 1;
          client?.close();
          client = null;
        }
        return;
      }
      if (frame.type === 'resync_required' || frame.type === 'resync') {
        // Queue overflow drops frames; REST alone cannot repair the SSE stream.
        rebuildStream();
        return;
      }

      const seq = numericSeq(frame.seq);
      // R277 帧级去重：durable 事件 seq 是事件身份；role-conflict 会改写目标 step
      // 的 seq，使 stream.ts 的 alreadyApplied 判据失效。在游标更新前挡住同 seq/
      // 旧 seq 重放；无 seq 的实时 delta（seq===null）仍照常追加。
      if (seq !== null && seq <= lastSeqRef.current) return;
      if (seq !== null) lastSeqRef.current = Math.max(lastSeqRef.current, seq);
      const previous = detailRef.current;
      if (!previous) return;
      const next = applyWorkbenchFrame(previous, frame);
      const isPureTextDelta =
        RAF_BATCHED_DELTA_TYPES.has(frame.type)
        && !frame.step
        && !frame.toolCall
        && !frame.approval
        && !frame.status
        && !frame.session
        && !frame.snapshot
        && !isTerminalStatus(next.status);
      if (isPureTextDelta) {
        if (next !== previous) scheduleDeltaCommit(next);
        return;
      }
      cancelPendingDeltaRaf();
      pendingDeltaDetail = null;
      onSynced?.(Date.now());
      setDetail(next);
      if (isTerminalStatus(next.status)) {
        onReconnectReason?.(null);
        // 仅「重放期的 durable 终态 kind」推迟关闭；synced 之后或非持久化的
        // status_changed 等仍按原语义立即关闭（见 workbench-sse-resume 契约）。
        if (syncedReceived || !REPLAY_TERMINAL_KINDS.has(frame.type)) {
          streamEpoch += 1;
          client?.close();
          client = null;
        } else {
          // 重放期：权威 synced 尚未到达，先收敛 status 但保持流存活，
          // 让 synced 的 REST 补齐（steps/conclusion/artifacts/…）落地。
          replayTerminalSeen = true;
        }
      }
    };

    // R10-02：首屏详情失败 → 立即错误态 + 有界退避重试，而不是无限 2s 轮询。
    const detailRetry = new DetailRetryController({
      load: () => fetchDetail(activeId),
      onLoaded: (snapshot) => {
        if (!alive) return;
        onDetailReady?.();
        // bootstrap 是权威首屏：返回 null 表示当前 session 没有可展示详情，必须
        // 清空旧 detail，不能把上一个会话的时间线留在页面上。
        if (!snapshot) {
          setDetail(null);
          setHistoryTruncated?.(false);
          return;
        }
        const applied = applySnapshot(snapshot);
        setHistoryTruncated?.(false);
        if (!applied || isTerminalStatus(applied.status)) return;
        // jsdom/SSR has no EventSource: the REST snapshot above is the only read,
        // so existing tests still observe exactly one getWorkbenchSession call.
        if (typeof EventSource === 'undefined') return;
        attachStream();
      },
      onError: (err: unknown) => {
        if (!alive) return;
        onDetailError?.(err);
        // 旧语义：详情失败进入“定时刷新”。错误块存在时 WorkbenchPage 会隐藏
        // 容易误导排查方向的 SSE 降级横幅，chip 状态本身仍按原链路维护。
        setStreamStatus('polling');
      },
      onAuthError: (err: unknown) => {
        const obj = err as { __status?: number; status?: number; response?: { status?: number } } | null;
        const code = obj?.__status ?? obj?.status ?? obj?.response?.status;
        if (code !== 403 && code !== 404) return false;
        if (alive) onUnauthorized();
        return true;
      },
      onRetryingChange: (retrying) => {
        if (alive) onDetailRetrying?.(retrying);
      },
    });
    retryDetailRef.current = () => detailRetry.retry();
    detailRetry.start();

    return () => {
      alive = false;
      cancelPendingDeltaRaf();
      pendingDeltaDetail = null;
      streamEpoch += 1;
      detailRetry.dispose();
      retryDetailRef.current = null;
      stopPolling();
      client?.close();
      client = null;
    };
  }, [
    sessionId, detailRef, lastSeqRef, setDetail, setStreamStatus, fetchDetail, onUnauthorized,
    onDetailError, onDetailReady, onDetailRetrying, onStreamLost, onReconnectReason, onReadCursor, onSynced,
  ]);

  const retryDetail = useCallback(() => {
    retryDetailRef.current?.();
  }, []);
  return { retryDetail };
}
