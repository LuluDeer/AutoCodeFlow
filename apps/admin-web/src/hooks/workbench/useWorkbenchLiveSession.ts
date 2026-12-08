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
import { useEffect, type MutableRefObject } from 'react';
import { getApiBaseUrl } from '../../api/client';
import { createSseClient, type SseClient, type SseClientStatus } from '../../api/sse-client';
import {
  applyWorkbenchFrame,
  mergeSyncedDetail,
  mergeWorkbenchLiveSnapshot,
  parseWorkbenchFrame,
  parseWorkbenchLiveSnapshot,
  type WorkbenchStreamStatus,
} from '../../pages/workbench/stream';
import { isTerminalStatus } from '../../pages/workbench/session-status';
import type { WorkbenchSessionDetail } from '../../pages/workbench/types-public';

export interface WorkbenchLiveSessionOptions {
  sessionId: string | null;
  detailRef: MutableRefObject<WorkbenchSessionDetail | null>;
  lastSeqRef: MutableRefObject<number>;
  setDetail: (next: WorkbenchSessionDetail | null) => void;
  setStreamStatus: (status: WorkbenchStreamStatus) => void;
  setHistoryTruncated?: (truncated: boolean) => void;
  fetchDetail: (id: string) => Promise<WorkbenchSessionDetail | null>;
  onUnauthorized: () => void;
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
  'resync_required',
  'error',
] as const;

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
}: WorkbenchLiveSessionOptions): void {
  useEffect(() => {
    if (!sessionId) {
      setDetail(null);
      lastSeqRef.current = 0;
      setHistoryTruncated?.(false);
      return;
    }

    let alive = true;
    let client: SseClient | null = null;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let polling = false;
    let streamEpoch = 0;
    let promotedFromPolling = false;
    const activeId = sessionId;

    const applySnapshot = (next: WorkbenchSessionDetail | null) => {
      if (!alive || !next) return;
      setDetail(next);
    };

    // `synced` 的 REST 快照是「已落库」视图，可能落后于本地最后一拍 delta。
    // 只在这里做合并；bootstrap/轮询/rebuild 仍是权威 replace。
    const applySyncedSnapshot = (next: WorkbenchSessionDetail | null) => {
      if (!alive || !next) return;
      setDetail(mergeSyncedDetail(detailRef.current, next));
    };

    const stopPolling = () => {
      polling = false;
      if (pollTimer !== undefined) clearTimeout(pollTimer);
      pollTimer = undefined;
    };

    const startPolling = () => {
      if (!alive || polling) return;
      polling = true;
      setStreamStatus('polling');
      const poll = async () => {
        if (!alive || !polling) return;
        try {
          const next = await fetchDetail(activeId);
          if (!alive || !polling) return;
          applySnapshot(next);
          if (next && isTerminalStatus(next.status)) { stopPolling(); return; }
          // A transient bootstrap failure must not downgrade the whole session.
          // The first healthy poll restores the SSE primary; epoch guard below
          // keeps frames queued by the pre-recovery client out of the new one.
          if (
            !promotedFromPolling
            && next
            && typeof EventSource !== 'undefined'
          ) {
            promotedFromPolling = true;
            stopPolling();
            attachStream();
            return;
          }
        } catch {
          // Keep the last snapshot; retry on the next tick.
        }
        if (alive && polling) pollTimer = setTimeout(() => void poll(), POLL_INTERVAL_MS);
      };
      void poll();
    };

    function attachStream() {
      if (!alive || typeof EventSource === 'undefined') return;
      const epoch = ++streamEpoch;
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
      // Invalidate frames queued by the old subscriber before closing it.
      streamEpoch += 1;
      client?.close();
      client = null;
      setStreamStatus('connecting');
      void fetchDetail(activeId).then(applySnapshot).catch(() => { /* poll owns retries */ });
      attachStream();
    }

    const handleFrame = (data: string, epoch: number, sseEventName?: string) => {
      if (!alive || epoch !== streamEpoch) return;
      // Named SSE events do not repeat their name inside `data`; pass it in so
      // the parser can distinguish `event` from `delta` before reading payload.
      const frame = parseWorkbenchFrame(data, sseEventName);
      if (!frame) return;

      const syncedSeq = numericSeq(frame.lastSeq);
      if (syncedSeq !== null) lastSeqRef.current = Math.max(lastSeqRef.current, syncedSeq);

      if (frame.type === 'synced') {
        setHistoryTruncated?.(frame.truncated === true || frame.hasMore === true);
        // 后端 mid-stream 快照（content/reasoning）是比 REST 更新的一手数据：
        // 有它就合并本地尾部并跳过额外 REST，没有才回退到详情接口。
        const snapshot = parseWorkbenchLiveSnapshot(frame.snapshot);
        const previous = detailRef.current;
        if (
          snapshot
          && previous
          && (snapshot.content !== undefined || snapshot.reasoning !== undefined)
        ) {
          const merged = mergeWorkbenchLiveSnapshot(previous, snapshot);
          const status = typeof frame.status === 'string' && frame.status ? frame.status : null;
          const keepTerminal = status !== null
            && isTerminalStatus(merged.status)
            && !isTerminalStatus(status);
          setDetail(status !== null && !keepTerminal ? { ...merged, status } : merged);
          return;
        }
        if (snapshot?.phase && previous) {
          // 只有 phase 的快照不足以补齐步骤，保留它再走 REST；合并时以本地
          // phase 兜底（REST detail 的 normalize 目前不投影 phase）。
          setDetail({ ...previous, phase: snapshot.phase });
        }
        void fetchDetail(activeId).then(applySyncedSnapshot).catch(() => { /* poll owns retries */ });
        return;
      }
      if (frame.type === 'resync_required') {
        // Queue overflow drops frames; REST alone cannot repair the SSE stream.
        rebuildStream();
        return;
      }

      const seq = numericSeq(frame.seq);
      if (seq !== null) lastSeqRef.current = Math.max(lastSeqRef.current, seq);
      const previous = detailRef.current;
      if (!previous) return;
      const next = applyWorkbenchFrame(previous, frame);
      setDetail(next);
      if (isTerminalStatus(next.status)) {
        streamEpoch += 1;
        client?.close();
        client = null;
      }
    };

    const bootstrap = async () => {
      try {
        applySnapshot(await fetchDetail(activeId));
        setHistoryTruncated?.(false);
      } catch (err: unknown) {
        if (!alive) return;
        const obj = err as { __status?: number; status?: number; response?: { status?: number } } | null;
        const code = obj?.__status ?? obj?.status ?? obj?.response?.status;
        if (code === 403 || code === 404) {
          onUnauthorized();
          return;
        }
        startPolling();
        return;
      }
      if (!alive || !detailRef.current || isTerminalStatus(detailRef.current.status)) return;
      // jsdom/SSR has no EventSource: the REST snapshot above is the only read,
      // so existing tests still observe exactly one getWorkbenchSession call.
      if (typeof EventSource === 'undefined') return;
      attachStream();
    };

    void bootstrap();

    return () => {
      alive = false;
      streamEpoch += 1;
      stopPolling();
      client?.close();
      client = null;
    };
  }, [sessionId, detailRef, lastSeqRef, setDetail, setStreamStatus, fetchDetail, onUnauthorized]);
}
