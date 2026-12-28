/**
 * Wave 42 · Slice CLI-1 — reusable Agent session SSE plumbing for `acf-cli`.
 *
 * Extracted from `commands/exec.ts` (ECO-02 `acf exec tail`) so the new
 * interactive commands (`acf chat`, `acf employee ask --stream`) can share:
 *   - `createSseParser`  — incremental SSE frame parser (half-line/half-message safe)
 *   - `fetchSseTicket`   — POST /auth/sse-ticket → short-lived (30s) ticket
 *   - `streamAgentSession` — connect to GET /agent/sessions/:id/stream
 *
 * Wire contract (verified against
 * apps/admin-api/src/modules/agent/agent-interaction.controller.ts +
 * runtime/agent-event-stream.service.ts):
 *   GET {apiBase}/agent/sessions/{id}/stream?ticket=<ticket>&fromSeq=<n>
 *   (apiBase includes the global `/api` prefix — normalizeApiBase(getApiUrl()))
 *
 * Named SSE frames emitted by the server:
 *   - `event`            { seq, kind, payload, createdAt }   durable replay/live events
 *                        kinds: step_appended | tool_call_recorded |
 *                        tool_call_status_changed | approval_decided |
 *                        session_finished | session_context_recorded |
 *                        prompt_fingerprint
 *   - `delta`            { type, ... }  token_delta | reasoning_delta |
 *                        tool_call_delta | phase_changed | status_changed
 *   - `synced`           { sessionId, lastSeq, status, activeStream, snapshot?,
 *                          hasMore?, truncated? }  replay-complete boundary
 *   - `resync_required`  { sessionId, reason }     server closes the stream
 *   - `error`            { sessionId, message }
 *   - `: ping`           keep-alive comment every 15s (ignored by the parser)
 *
 * Terminal session statuses (`succeeded | failed | aborted | budget_exceeded`)
 * end a turn. By default (`stopOnTerminal !== false`) the client stops reading
 * once a terminal status is observed — the server keeps the HTTP stream open
 * with pings even after `session_finished`, so the CLI must close it itself.
 */
import axios from 'axios';
import { StringDecoder } from 'node:string_decoder';
import { normalizeApiBase } from './client.js';
import { getApiUrl } from './config.js';
import { redactCredentialText } from './redact.js';

export interface SseMessage {
  event: string;
  data: string;
}

/**
 * Incremental SSE parser: feed(chunk) → complete messages via callback.
 * Cross-chunk half-lines / half-messages are safe; comment lines (`: ping`)
 * are ignored; `event:` only affects the next data message.
 *
 * Same semantics as `createSseParser` in commands/exec.ts (kept local so this
 * module stays the single reusable home for new commands without touching
 * exec.ts in this slice).
 */
export function createSseParser(onMessage: (msg: SseMessage) => void): {
  feed: (chunk: string) => void;
  /** Flush a trailing message that arrived without a final blank line. */
  flush: () => void;
} {
  let buffer = '';
  let eventName = 'message';
  let dataLines: string[] = [];

  const dispatch = () => {
    if (dataLines.length > 0) {
      onMessage({ event: eventName, data: dataLines.join('\n') });
    }
    eventName = 'message';
    dataLines = [];
  };

  return {
    feed(chunk: string) {
      buffer += chunk;
      let idx: number;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        let line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (line === '') {
          dispatch();
          continue;
        }
        if (line.startsWith(':')) continue; // keepalive comment
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
    },
    flush() {
      if (buffer.length > 0) {
        let line = buffer;
        buffer = '';
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      dispatch();
    },
  };
}

// ---------------------------------------------------------------------------
// Frame types
// ---------------------------------------------------------------------------

/** LLM incremental delta frame (`event: delta`). */
export interface AgentDeltaFrame {
  type: string;
  text?: string;
  name?: string;
  args?: unknown;
  phase?: string;
  status?: string;
  [key: string]: unknown;
}

/** Durable event frame (`event: event`). */
export interface DurableAgentEventFrame {
  seq?: number;
  kind?: string;
  payload?: Record<string, unknown>;
  createdAt?: string;
}

/** Replay-complete boundary frame (`event: synced`). */
export interface AgentSyncedFrame {
  sessionId?: string;
  lastSeq?: number;
  status?: string;
  activeStream?: boolean;
  snapshot?: { content?: string; reasoning?: string; phase?: string };
  hasMore?: boolean;
  truncated?: boolean;
}

/** Pending tool-approval notice derived from a durable event payload. */
export interface AgentApprovalNotice {
  sessionId: string;
  approvalKey: string;
  toolName?: string;
  toolCallId?: string | null;
}

export const TERMINAL_AGENT_STATUSES = [
  'succeeded',
  'failed',
  'aborted',
  'budget_exceeded',
] as const;

export function isTerminalAgentStatus(status: unknown): boolean {
  return (
    typeof status === 'string' &&
    (TERMINAL_AGENT_STATUSES as readonly string[]).includes(status)
  );
}

export type AgentStreamDoneReason =
  | 'ended'
  | 'terminal'
  | 'aborted'
  | 'resync_required'
  | 'error';

export interface AgentStreamDoneResult {
  reason: AgentStreamDoneReason;
  status?: string;
}

/**
 * Normalized JSON frames emitted through `onFrame` (used for `--json` NDJSON).
 * - delta frames keep their server type (`token_delta`, `reasoning_delta`, ...)
 * - durable events: `{ type: 'event', seq, kind, payload, createdAt }`
 * - boundary: `{ type: 'synced', ...synced }`
 * - derived approval notice: `{ type: 'approval_requested', sessionId,
 *   approvalKey, toolName?, toolCallId? }`
 * - lifecycle: `{ type: 'resync_required' }`, `{ type: 'done', reason, status? }`,
 *   `{ type: 'error', message }`
 */
export interface AgentStreamJsonFrame {
  type: string;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// HTTP client shape used for ticket exchange (structurally compatible with
// the named exports of `client.ts`)
// ---------------------------------------------------------------------------

export interface SseHttpClient {
  post(path: string, body?: unknown): Promise<unknown>;
}

interface SseTicketResponse {
  ticket: string;
  expiresAt?: string;
}

/** POST /auth/sse-ticket → short-lived (30s) stream ticket. */
export async function fetchSseTicket(client: SseHttpClient): Promise<string> {
  const raw = await client.post('/auth/sse-ticket');
  const res = raw as SseTicketResponse | null | undefined;
  const ticket = typeof res?.ticket === 'string' ? res.ticket : '';
  if (!ticket) {
    throw new Error('POST /auth/sse-ticket returned no ticket');
  }
  return ticket;
}

/**
 * Build the SSE URL for an agent session. The base goes through
 * normalizeApiBase so the global `/api` prefix is never missing (same fix as
 * exec tail's API-PREFIX-01).
 */
export function buildAgentStreamUrl(
  sessionId: string,
  ticket: string,
  fromSeq?: number,
): string {
  const base = normalizeApiBase(getApiUrl());
  const qs = new URLSearchParams();
  qs.set('ticket', ticket);
  if (typeof fromSeq === 'number' && Number.isFinite(fromSeq) && fromSeq > 0) {
    qs.set('fromSeq', String(Math.trunc(fromSeq)));
  }
  return `${base}/agent/sessions/${encodeURIComponent(sessionId)}/stream?${qs.toString()}`;
}

export interface StreamAgentSessionOptions {
  /** Resume cursor: only events with seq > fromSeq are replayed (default 0). */
  fromSeq?: number;
  signal?: AbortSignal;
  /** Every normalized frame, in wire order (NDJSON source for `--json`). */
  onFrame?: (frame: AgentStreamJsonFrame) => void;
  /** Delta frames: token_delta / reasoning_delta / tool_call_delta / phase_changed / status_changed. */
  onDelta?: (delta: AgentDeltaFrame) => void;
  /**
   * Durable session events (including replay). Called for every `event` frame
   * regardless of kind: step_appended, tool_call_recorded,
   * tool_call_status_changed, approval_decided, session_finished, ...
   */
  onStep?: (event: DurableAgentEventFrame) => void;
  /** Pending tool approval discovered from a tool_call_* event. */
  onApproval?: (approval: AgentApprovalNotice) => void;
  /** Replay-complete boundary frame (`synced`). */
  onSynced?: (synced: AgentSyncedFrame) => void;
  /** Called exactly once when the stream ends, for any reason. */
  onDone?: (result: AgentStreamDoneResult) => void;
  /** Transport failures and server `error` frames. */
  onError?: (error: Error) => void;
  /**
   * Stop reading once a terminal session status (or `session_finished`) is
   * observed. Default true — the server keeps the stream open with pings after
   * the session terminalizes.
   */
  stopOnTerminal?: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function approvalFromEvent(
  sessionId: string,
  ev: DurableAgentEventFrame,
): AgentApprovalNotice | null {
  const payload = asRecord(ev.payload);
  if (!payload) return null;
  const kind = str(ev.kind);
  const status = str(payload.status);
  const isAwaitingTool =
    (kind === 'tool_call_recorded' || kind === 'tool_call_status_changed') &&
    status === 'awaiting_approval';
  const isApprovalRequested = kind === 'approval_requested';
  if (!isAwaitingTool && !isApprovalRequested) return null;
  const approvalKey =
    str(payload.approvalId) ?? str(payload.approvalKey) ?? undefined;
  if (!approvalKey) return null;
  return {
    sessionId,
    approvalKey,
    toolName: str(payload.toolName),
    toolCallId: str(payload.toolCallId) ?? null,
  };
}

/**
 * Connect to `GET /api/agent/sessions/:id/stream` and dispatch frames.
 *
 * Resolves after the stream has been fully closed (terminal frame, server end,
 * abort, resync_required or error) — `onDone` is invoked exactly once.
 */
export async function streamAgentSession(
  client: SseHttpClient,
  sessionId: string,
  options: StreamAgentSessionOptions = {},
): Promise<void> {
  const stopOnTerminal = options.stopOnTerminal !== false;
  let finished = false;
  let terminalStatus: string | undefined;
  let streamRef: NodeJS.ReadableStream | null = null;
  let abortListener: (() => void) | null = null;
  let resolveCompletion: (() => void) | null = null;
  const completion = new Promise<void>((resolve) => {
    resolveCompletion = resolve;
  });

  const emitFrame = (frame: AgentStreamJsonFrame): void => {
    try {
      options.onFrame?.(frame);
    } catch {
      // Observer errors must not tear down the stream.
    }
  };

  const cleanup = (): void => {
    if (options.signal && abortListener) {
      options.signal.removeEventListener('abort', abortListener);
      abortListener = null;
    }
    if (streamRef) {
      try {
        const destroy = (streamRef as unknown as { destroy?: () => void })
          .destroy;
        if (typeof destroy === 'function') destroy.call(streamRef);
      } catch {
        // ignore
      }
      streamRef = null;
    }
  };

  const finish = (reason: AgentStreamDoneReason, status?: string): void => {
    if (finished) return;
    finished = true;
    cleanup();
    emitFrame({
      type: 'done',
      reason,
      ...(status !== undefined ? { status } : {}),
    });
    try {
      options.onDone?.({ reason, ...(status !== undefined ? { status } : {}) });
    } catch {
      // ignore observer errors on close
    }
    resolveCompletion?.();
  };

  const fail = (message: string): void => {
    if (finished) return;
    const safeMessage = redactCredentialText(message);
    emitFrame({ type: 'error', message: safeMessage });
    try {
      options.onError?.(new Error(safeMessage));
    } catch {
      // ignore
    }
    finish('error');
  };

  if (options.signal?.aborted) {
    finish('aborted');
    return;
  }

  let ticket: string;
  try {
    ticket = await fetchSseTicket(client);
  } catch (e: unknown) {
    fail(e instanceof Error ? e.message : String(e));
    return;
  }
  if (finished) return;
  if (options.signal?.aborted) {
    finish('aborted');
    return;
  }

  const handleMessage = (msg: SseMessage): void => {
    if (finished) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(msg.data);
    } catch {
      // Non-JSON frame: surface as a raw frame for NDJSON consumers, ignore otherwise.
      emitFrame({ type: msg.event, data: msg.data });
      return;
    }
    const obj = asRecord(parsed) ?? {};

    if (msg.event === 'delta') {
      const delta = obj as AgentDeltaFrame;
      const type = str(delta.type) ?? 'delta';
      emitFrame({ ...obj, type });
      try {
        options.onDelta?.(delta);
      } catch {
        // ignore
      }
      if (type === 'status_changed') {
        const status = str(delta.status);
        if (isTerminalAgentStatus(status)) {
          terminalStatus = status;
          if (stopOnTerminal) finish('terminal', status);
        }
      }
      return;
    }

    if (msg.event === 'event') {
      const ev: DurableAgentEventFrame = {
        seq: typeof obj.seq === 'number' ? obj.seq : undefined,
        kind: str(obj.kind),
        payload: asRecord(obj.payload) ?? undefined,
        createdAt: str(obj.createdAt),
      };
      emitFrame({ type: 'event', ...ev });
      try {
        options.onStep?.(ev);
      } catch {
        // ignore
      }
      const approval = approvalFromEvent(sessionId, ev);
      if (approval) {
        emitFrame({ type: 'approval_requested', ...approval });
        try {
          options.onApproval?.(approval);
        } catch {
          // ignore
        }
      }
      if (ev.kind === 'session_finished') {
        const status = str(ev.payload?.status);
        if (status) terminalStatus = status;
        if (stopOnTerminal) finish('terminal', terminalStatus);
      }
      return;
    }

    if (msg.event === 'synced') {
      const synced = obj as AgentSyncedFrame;
      emitFrame({ type: 'synced', ...obj });
      try {
        options.onSynced?.(synced);
      } catch {
        // ignore
      }
      if (stopOnTerminal && isTerminalAgentStatus(synced.status)) {
        terminalStatus = synced.status;
        finish('terminal', synced.status);
      }
      return;
    }

    if (msg.event === 'resync_required') {
      emitFrame({ type: 'resync_required', ...obj });
      finish('resync_required');
      return;
    }

    if (msg.event === 'error') {
      fail(str(obj.message) ?? 'agent session stream error');
      return;
    }

    emitFrame({ type: msg.event, ...obj });
  };

  try {
    const url = buildAgentStreamUrl(sessionId, ticket, options.fromSeq);
    const res = await axios.get(url, {
      responseType: 'stream',
      timeout: 0,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (finished) return;
    const stream = res.data as NodeJS.ReadableStream;
    streamRef = stream;
    const decoder = new StringDecoder('utf8');
    const parser = createSseParser(handleMessage);

    abortListener = () => {
      finish('aborted');
    };
    options.signal?.addEventListener('abort', abortListener, { once: true });

    stream.on('data', (chunk: Buffer | string) => {
      if (finished) return;
      const text =
        typeof chunk === 'string' ? chunk : decoder.write(chunk as Buffer);
      parser.feed(text);
    });
    stream.on('end', () => {
      if (finished) return;
      parser.feed(decoder.end());
      parser.flush();
      if (!finished) finish('ended', terminalStatus);
    });
    stream.on('error', (err: Error) => {
      if (finished) return;
      if (options.signal?.aborted) {
        finish('aborted');
        return;
      }
      fail(err?.message || 'agent session stream error');
    });
  } catch (e: unknown) {
    if (finished) return;
    if (options.signal?.aborted) {
      finish('aborted');
      return;
    }
    fail(e instanceof Error ? e.message : String(e));
    return;
  }

  // Resolve only after finish() ran (terminal frame, stream end, abort or error).
  await completion;
}