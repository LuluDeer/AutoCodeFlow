// ALLOW: Wave 44–58 功能与测试集中本文件（run@L176 函数体 387 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * employee-stream.selftest.ts — C4 员工会话 SSE 订阅器自检（主进程，无真网）。
 *
 * 覆盖：SSE 帧边界解析（多行 data / 注释心跳 / CRLF 跨块 / 空 data）、
 * 强类型帧归一、fromSeq 续传、resync_required 立即重连、心跳超时、
 * 断连指数退避、stop() 后不再请求、终态帧自行收尾。
 *
 * 运行（随 tsconfig.selftest.json 编译后）：
 *   node dist-selftest/acf-console/employee-stream.selftest.js
 */
import assert from 'node:assert/strict';
import {
  SseFrameParser,
  employeeStreamPath,
  employeeStreamSessionId,
  parseEmployeeStreamEvent,
  subscribeEmployeeSession,
  type EmployeeStreamFrame,
  type EmployeeStreamTimers,
} from './employee-stream';

const SESSION = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const BASE = 'https://admin.example.com';

let cases = 0;
function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(() => fn())
    .then(() => {
      cases += 1;
      console.log(`  ok  ${name}`);
    });
}

// ── 假时钟：确定性（random=0.5 → 抖动系数 1.0）───────────────────────────────

class FakeClock implements EmployeeStreamTimers {
  private clockNow = 0;

  now = (): number => this.clockNow;
  private nextId = 1;
  private entries: Array<{ id: number; at: number; fn: () => void }> = [];

  setTimeout = (fn: () => void, ms: number): unknown => {
    const id = this.nextId++;
    this.entries.push({ id, at: this.clockNow + Math.max(0, ms), fn });
    return id;
  };

  clearTimeout = (handle: unknown): void => {
    this.entries = this.entries.filter((entry) => entry.id !== handle);
  };

  random = (): number => 0.5;

  advance(ms: number): void {
    this.clockNow += ms;
    for (;;) {
      const due = this.entries
        .filter((entry) => entry.at <= this.clockNow)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      this.entries = this.entries.filter((entry) => entry.id !== due.id);
      due.fn();
    }
  }

  pending(): number {
    return this.entries.length;
  }
}

/** 让在途 microtask / promise 跑完（不依赖真实定时器）。 */
async function flush(rounds = 25): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

const encoder = new TextEncoder();

function sseResponse(chunks: readonly string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/** 一个先发 initial 然后挂住的流：signal abort 时让 read() 以异常结束。 */
function hangingSseResponse(initial: string, signal: AbortSignal | null | undefined): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(initial));
      signal?.addEventListener('abort', () => {
        try {
          controller.error(new Error('aborted'));
        } catch {
          // 已关闭。
        }
      });
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

interface RecordedRequest {
  url: string;
  method: string;
  authorization: string;
  fromSeq: string | null;
  ticket: string | null;
  capabilities: string | null;
  generation: string | null;
  baseSequence: string | null;
}

type StreamHandler = (signal: AbortSignal | null | undefined) => Response;

class ScriptedServer {
  requests: RecordedRequest[] = [];
  ticketCalls = 0;
  ticketFails = false;
  streamHandlers: StreamHandler[] = [];

  readonly fetch = (async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const headers = (init?.headers ?? {}) as Record<string, string>;
    this.requests.push({
      url: String(input),
      method,
      authorization: String(headers.authorization ?? ''),
      fromSeq: url.searchParams.get('fromSeq'),
      ticket: url.searchParams.get('ticket'),
      capabilities: url.searchParams.get('capabilities'),
      generation: url.searchParams.get('generation'),
      baseSequence: url.searchParams.get('baseSequence'),
    });
    if (url.pathname === '/api/auth/sse-ticket') {
      this.ticketCalls += 1;
      if (this.ticketFails) {
        return new Response(JSON.stringify({ code: 500, message: 'ticket down', data: null }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          code: 201,
          message: 'success',
          data: { ticket: `ticket-${this.ticketCalls}`, expiresAt: '2026-12-25T00:00:30.000Z' },
        }),
        { status: 201, headers: { 'content-type': 'application/json' } },
      );
    }
    const handler = this.streamHandlers.shift();
    if (!handler) throw new Error(`unexpected request: ${url.pathname}`);
    return handler(init?.signal ?? null);
  }) as unknown as typeof fetch;

  streamRequests(): RecordedRequest[] {
    return this.requests.filter((request) => request.url.includes('/stream'));
  }
}

function streamEvent(event: string, payload: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
}

function optionsFor(server: ScriptedServer, clock: FakeClock) {
  return {
    baseUrl: BASE,
    getAccessToken: () => 'token-abc',
    fetchImpl: server.fetch,
    timers: clock,
  };
}

async function run(): Promise<void> {
  console.log('employee-stream selftest');

  // ── 纯函数：SSE 帧解析 ──────────────────────────────────────────────────

  await check('SseFrameParser：具名事件 + 多行 data 以 \\n 合并', () => {
    const parser = new SseFrameParser();
    const items = parser.push('event: synced\ndata: {"a":\ndata: 1}\n\n');
    assert.equal(items.length, 1);
    assert.equal(items[0].type, 'event');
    if (items[0].type !== 'event') return;
    assert.equal(items[0].event.event, 'synced');
    assert.equal(items[0].event.data, '{"a":\n1}');
  });

  await check('SseFrameParser：注释心跳、空 data 不分发、未知字段忽略', () => {
    const parser = new SseFrameParser();
    const heartbeats = parser.push(': ping\n\n');
    assert.deepEqual(heartbeats, [{ type: 'heartbeat' }]);
    assert.deepEqual(parser.push('data:\n\n'), []);
    assert.deepEqual(parser.push('event: x\n\n'), []);
    const items = parser.push('event: x\nfoo: bar\nretry: 5\ndata: {"ok":true}\n\n');
    assert.equal(items.length, 1);
    if (items[0].type !== 'event') return;
    assert.equal(items[0].event.event, 'x');
    assert.equal(items[0].event.data, '{"ok":true}');
  });

  await check('SseFrameParser：CRLF 跨块、一次多事件、data 值只剥一个空格', () => {
    const parser = new SseFrameParser();
    assert.deepEqual(parser.push('data: one\r'), []);
    const items = parser.push('\ndata: two\r\n\r\ndata:  three\n\n');
    assert.equal(items.length, 2);
    if (items[0].type !== 'event' || items[1].type !== 'event') return;
    assert.equal(items[0].event.data, 'one\ntwo');
    assert.equal(items[1].event.data, ' three');
  });

  await check('parseEmployeeStreamEvent：synced / event / delta / resync_required', () => {
    const synced = parseEmployeeStreamEvent(
      'synced',
      JSON.stringify({
        sessionId: SESSION,
        lastSeq: 7,
        status: 'running',
        activeStream: true,
        snapshot: { content: '在写', phase: 'answer' },
        hasMore: false,
        truncated: false, // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
      }),
    );
    assert.ok(synced && synced.kind === 'synced');
    if (!synced || synced.kind !== 'synced') return;
    assert.equal(synced.lastSeq, 7);
    assert.equal(synced.snapshot?.content, '在写');

    const durable = parseEmployeeStreamEvent(
      'event',
      JSON.stringify({ seq: 8, kind: 'step_appended', payload: { stepSeq: 2 }, createdAt: '2026-12-25T00:00:00.000Z' }),
    );
    assert.ok(durable && durable.kind === 'event');
    if (!durable || durable.kind !== 'event') return;
    assert.equal(durable.event.seq, 8);
    assert.equal(durable.event.kind, 'step_appended');

    const delta = parseEmployeeStreamEvent('delta', JSON.stringify({ type: 'token_delta', text: '你好' }));
    assert.ok(delta && delta.kind === 'delta');
    if (!delta || delta.kind !== 'delta') return;
    assert.equal(delta.delta.text, '你好');

    const resync = parseEmployeeStreamEvent('resync_required', JSON.stringify({ sessionId: SESSION, reason: 'subscriber_queue_overflow' }));
    assert.ok(resync && resync.kind === 'resync_required');
  });

  await check('parseEmployeeStreamEvent：未知事件 / 坏 JSON / 缺关键字段 → null（保守忽略）', () => {
    assert.equal(parseEmployeeStreamEvent('unknown_event', '{"a":1}'), null);
    assert.equal(parseEmployeeStreamEvent('synced', '{bad json'), null);
    assert.equal(parseEmployeeStreamEvent('synced', '{"lastSeq":1}'), null);
    assert.equal(parseEmployeeStreamEvent('event', '{"seq":1}'), null);
    assert.equal(parseEmployeeStreamEvent('delta', '{"text":"x"}'), null);
    assert.equal(parseEmployeeStreamEvent('synced', 'null'), null);
  });

  await check('employeeStreamPath / employeeStreamSessionId：ticket 与 fromSeq 编码', () => {
    const path = employeeStreamPath(SESSION, 'ticket+1/2', 9);
    assert.ok(path.startsWith(`/api/agent/sessions/${SESSION}/stream?`));
    assert.ok(path.includes('ticket=ticket%2B1%2F2'));
    assert.ok(path.includes('fromSeq=9'));
    assert.ok(!employeeStreamPath(SESSION, 't', 0).includes('fromSeq='));
    assert.equal(employeeStreamSessionId(SESSION), SESSION);
    assert.equal(employeeStreamSessionId('../../etc/passwd'), '');
    assert.equal(employeeStreamSessionId('not a uuid'), '');
  });

  await check('R79：synced 拷出游标/读游标/lostReason；lost 帧；resync 与 resync_required 同路分源', () => {
    const synced = parseEmployeeStreamEvent(
      'synced',
      JSON.stringify({
        sessionId: SESSION,
        lastSeq: 12,
        status: 'running',
        activeStream: true,
        generation: 'gen-7',
        baseSequence: 10,
        readCursor: 9,
        lostReason: 'worker_exit',
        exitCode: 137,
        signal: 'SIGKILL',
      }),
    );
    assert.ok(synced && synced.kind === 'synced');
    if (!synced || synced.kind !== 'synced') return;
    assert.equal(synced.generation, 'gen-7');
    assert.equal(synced.baseSequence, 10);
    assert.equal(synced.readCursor, 9);
    assert.equal(synced.lostReason, 'worker_exit');
    assert.equal(synced.exitCode, 137);
    assert.equal(synced.signal, 'SIGKILL');

    const lost = parseEmployeeStreamEvent(
      'lost',
      JSON.stringify({ sessionId: SESSION, reason: 'worker_exit', exitCode: 137, signal: 'SIGKILL', resumable: false }),
    );
    assert.ok(lost && lost.kind === 'lost');
    if (!lost || lost.kind !== 'lost') return;
    assert.equal(lost.reason, 'worker_exit');
    assert.equal(lost.exitCode, 137);
    assert.equal(lost.signal, 'SIGKILL');
    assert.equal(lost.resumable, false);

    const resyncServer = parseEmployeeStreamEvent(
      'resync',
      JSON.stringify({ sessionId: SESSION, reason: 'generation_mismatch', generation: 'gen-8', baseSequence: 20 }),
    );
    const resyncQueue = parseEmployeeStreamEvent(
      'resync_required',
      JSON.stringify({ sessionId: SESSION, reason: 'subscriber_queue_overflow' }),
    );
    assert.ok(resyncServer && resyncServer.kind === 'resync_required');
    assert.ok(resyncQueue && resyncQueue.kind === 'resync_required');
    if (!resyncServer || resyncServer.kind !== 'resync_required') return;
    if (!resyncQueue || resyncQueue.kind !== 'resync_required') return;
    assert.equal(resyncServer.source, 'server');
    assert.equal(resyncServer.generation, 'gen-8');
    assert.equal(resyncServer.baseSequence, 20);
    assert.equal(resyncQueue.source, 'queue');
  });

  await check('R79：employeeStreamPath 带 capabilities/generation/baseSequence；旧签名逐字节不变', () => {
    assert.equal(employeeStreamPath(SESSION, 't', 0), `/api/agent/sessions/${SESSION}/stream?ticket=t`);
    const path = employeeStreamPath(SESSION, 't', 9, {
      capabilities: ['dual_cursor', 'read_cursor'],
      generation: 'gen-7',
      baseSequence: 10,
    });
    assert.ok(path.includes('capabilities=dual_cursor%2Cread_cursor'));
    assert.ok(path.includes('generation=gen-7'));
    assert.ok(path.includes('baseSequence=10'));
    assert.ok(path.includes('fromSeq=9'));
  });

  // ── 订阅器：真 fetch 形状的假服务 + 假时钟 ──────────────────────────────

  await check('subscribeEmployeeSession：ticket → stream → synced → event → 断连 fromSeq 续传', async () => {
    const clock = new FakeClock();
    const server = new ScriptedServer();
    server.streamHandlers.push(() =>
      sseResponse([
        streamEvent('synced', { sessionId: SESSION, lastSeq: 5, status: 'running', activeStream: true }),
        streamEvent('event', {
          seq: 6,
          kind: 'step_appended',
          payload: { stepId: 'st1', stepSeq: 1, role: 'user' },
        }),
      ]),
    );
    server.streamHandlers.push(() =>
      sseResponse([
        streamEvent('synced', { sessionId: SESSION, lastSeq: 6, status: 'running', activeStream: false }),
        ': ping\n\n',
      ]),
    );

    const frames: EmployeeStreamFrame[] = [];
    const sub = subscribeEmployeeSession(SESSION, optionsFor(server, clock), (frame) => frames.push(frame));
    await flush();

    // ticket：POST + Bearer；stream：GET + ticket，且第一次 fromSeq 省略（0）。
    const ticketRequest = server.requests.find((request) => request.url.includes('/api/auth/sse-ticket'));
    assert.ok(ticketRequest, '缺少 sse-ticket 请求');
    assert.equal(ticketRequest?.method, 'POST');
    assert.equal(ticketRequest?.authorization, 'Bearer token-abc');
    const firstStream = server.streamRequests()[0];
    assert.equal(firstStream.method, 'GET');
    assert.equal(firstStream.ticket, 'ticket-1');
    assert.equal(firstStream.fromSeq, null);

    assert.ok(frames.some((frame) => frame.kind === 'synced' && frame.lastSeq === 5));
    assert.ok(frames.some((frame) => frame.kind === 'event' && frame.event.seq === 6));

    // 流 EOF → 退避重连帧（attempt=1，base 500ms × 抖动 1.0）。
    const reconnect = frames.find((frame) => frame.kind === 'connection' && frame.state === 'reconnecting');
    assert.ok(reconnect && reconnect.kind === 'connection');
    if (reconnect && reconnect.kind === 'connection') {
      assert.equal(reconnect.attempt, 1);
      assert.equal(reconnect.delayMs, 500);
    }
    assert.equal(server.streamRequests().length, 1);

    clock.advance(500);
    await flush();
    const secondStream = server.streamRequests()[1];
    assert.ok(secondStream, '退避到点后应重连');
    assert.equal(secondStream.fromSeq, '6', '续传游标应为已见最大 seq');
    assert.equal(secondStream.ticket, 'ticket-2');
    assert.equal(sub.getCursor(), 6);
    assert.ok(frames.some((frame) => frame.kind === 'heartbeat'));

    sub.stop();
    const before = server.requests.length;
    clock.advance(60_000);
    await flush();
    assert.equal(server.requests.length, before, 'stop() 后不得再请求');
  });

  await check('resync_required：立即（delay=0）带 fromSeq 重连', async () => {
    const clock = new FakeClock();
    const server = new ScriptedServer();
    server.streamHandlers.push(() =>
      sseResponse([
        streamEvent('synced', { sessionId: SESSION, lastSeq: 10, status: 'running', activeStream: true }),
        streamEvent('event', { seq: 11, kind: 'tool_call_recorded', payload: { toolCallId: 'tc1', toolName: 'search' } }),
        streamEvent('resync_required', { sessionId: SESSION, reason: 'subscriber_queue_overflow' }),
      ]),
    );
    server.streamHandlers.push(() =>
      sseResponse([streamEvent('synced', { sessionId: SESSION, lastSeq: 11, status: 'running', activeStream: true })]),
    );

    const frames: EmployeeStreamFrame[] = [];
    const sub = subscribeEmployeeSession(SESSION, optionsFor(server, clock), (frame) => frames.push(frame));
    await flush();

    assert.ok(frames.some((frame) => frame.kind === 'resync_required'));
    const reconnect = frames.find((frame) => frame.kind === 'connection' && frame.state === 'reconnecting');
    assert.ok(reconnect && reconnect.kind === 'connection');
    if (reconnect && reconnect.kind === 'connection') assert.equal(reconnect.delayMs, 0);

    clock.advance(0);
    await flush();
    const second = server.streamRequests()[1];
    assert.ok(second);
    assert.equal(second.fromSeq, '11');
    sub.stop();
  });

  await check('R79：建连声明 capabilities；server resync 不重连；EOF 后带新 generation/baseSequence 续传', async () => {
    const clock = new FakeClock();
    const server = new ScriptedServer();
    server.streamHandlers.push(() =>
      sseResponse([
        streamEvent('synced', { sessionId: SESSION, lastSeq: 30, status: 'running', activeStream: true, generation: 'gen-1', baseSequence: 5 }),
        streamEvent('resync', { sessionId: SESSION, reason: 'generation_mismatch', generation: 'gen-2', baseSequence: 9 }),
        streamEvent('event', { seq: 9, kind: 'step_appended', payload: { stepId: 's9', stepSeq: 9, role: 'assistant' } }),
      ]),
    );
    server.streamHandlers.push(() => sseResponse([': ping\n\n']));

    const frames: EmployeeStreamFrame[] = [];
    const sub = subscribeEmployeeSession(SESSION, optionsFor(server, clock), (frame) => frames.push(frame));
    await flush();

    const first = server.streamRequests()[0];
    assert.ok(first);
    assert.equal(first.capabilities, 'dual_cursor,read_cursor');
    assert.equal(first.generation, null, '首连还没有事实，不得伪造 generation');
    assert.equal(first.baseSequence, null);
    assert.ok(frames.some((frame) => frame.kind === 'resync_required' && frame.source === 'server'));
    assert.ok(
      !frames.some(
        (frame) =>
          frame.kind === 'connection' &&
          frame.state === 'reconnecting' &&
          frame.reason === 'resync_required',
      ),
      'server resync 已自动重放，不得断线重连（否则无限重连环）',
    );
    assert.equal(server.streamRequests().length, 1, 'resync 不得立即重连');
    assert.ok(frames.some((frame) => frame.kind === 'event' && frame.event.seq === 9), 'resync 之后的事件必须继续处理');
    assert.equal(sub.getCursor(), 9, 'resync 必须把本地游标回退到 baseSequence-1 再随重放前进');

    clock.advance(500);
    await flush();
    const second = server.streamRequests()[1];
    assert.ok(second, 'EOF 后应退避重连');
    assert.equal(second.generation, 'gen-2');
    assert.equal(second.baseSequence, '9');
    assert.equal(second.capabilities, 'dual_cursor,read_cursor');
    assert.equal(second.fromSeq, '9');
    sub.stop();
  });

  await check('R79：lost(resumable=false) → 推 lost 帧后自行停表，不再重连', async () => {
    const clock = new FakeClock();
    const server = new ScriptedServer();
    server.streamHandlers.push(() =>
      sseResponse([
        streamEvent('synced', { sessionId: SESSION, lastSeq: 3, status: 'running', activeStream: true }),
        streamEvent('lost', { sessionId: SESSION, reason: 'server_shutdown', resumable: false }),
      ]),
    );
    const frames: EmployeeStreamFrame[] = [];
    const sub = subscribeEmployeeSession(SESSION, optionsFor(server, clock), (frame) => frames.push(frame));
    await flush();

    assert.ok(
      frames.some((frame) => frame.kind === 'lost' && frame.reason === 'server_shutdown' && frame.resumable === false),
    );
    const before = server.requests.length;
    clock.advance(60_000);
    await flush();
    assert.equal(server.requests.length, before, 'resumable=false 不得自动重连');
    assert.equal(sub.isActive?.(), false);
  });

  await check('心跳超时：45s 无任何字节 → abort → 退避重连（reason=心跳超时）', async () => {
    const clock = new FakeClock();
    const server = new ScriptedServer();
    server.streamHandlers.push((signal) =>
      hangingSseResponse(
        streamEvent('synced', { sessionId: SESSION, lastSeq: 1, status: 'running', activeStream: true }),
        signal,
      ),
    );
    server.streamHandlers.push(() => sseResponse([': ping\n\n']));

    const frames: EmployeeStreamFrame[] = [];
    const sub = subscribeEmployeeSession(SESSION, optionsFor(server, clock), (frame) => frames.push(frame));
    await flush();
    assert.equal(server.streamRequests().length, 1);

    clock.advance(44_999);
    await flush();
    assert.equal(server.streamRequests().length, 1, '未到 45s 不应重连');

    clock.advance(1);
    await flush();
    const reconnect = frames.find((frame) => frame.kind === 'connection' && frame.state === 'reconnecting');
    assert.ok(reconnect && reconnect.kind === 'connection');
    if (reconnect && reconnect.kind === 'connection') assert.equal(reconnect.reason, '心跳超时');

    clock.advance(500);
    await flush();
    assert.equal(server.streamRequests().length, 2, '心跳超时后应重连');
    sub.stop();
  });

  await check('建连失败：指数退避（500 → 1000）且 reason 不含 ticket 原文', async () => {
    const clock = new FakeClock();
    const server = new ScriptedServer();
    server.ticketFails = true;

    const frames: EmployeeStreamFrame[] = [];
    const sub = subscribeEmployeeSession(SESSION, optionsFor(server, clock), (frame) => frames.push(frame));
    await flush();

    const reconnects = frames.filter(
      (frame): frame is Extract<EmployeeStreamFrame, { kind: 'connection' }> =>
        frame.kind === 'connection' && frame.state === 'reconnecting',
    );
    assert.equal(reconnects.length, 1);
    assert.equal(reconnects[0].attempt, 1);
    assert.equal(reconnects[0].delayMs, 500);
    assert.equal(reconnects[0].reason, 'ticket down');
    assert.ok(!String(reconnects[0].reason).includes('ticket='));

    clock.advance(500);
    await flush();
    assert.equal(reconnects.length, 1);
    assert.equal(server.ticketCalls, 2);
    const second = frames.filter(
      (frame): frame is Extract<EmployeeStreamFrame, { kind: 'connection' }> =>
        frame.kind === 'connection' && frame.state === 'reconnecting',
    )[1];
    assert.ok(second);
    assert.equal(second.attempt, 2);
    assert.equal(second.delayMs, 1000);
    sub.stop();
  });

  await check('终态帧（session_finished）→ 自行收尾，不再重连', async () => {
    const clock = new FakeClock();
    const server = new ScriptedServer();
    server.streamHandlers.push(() =>
      sseResponse([
        streamEvent('synced', { sessionId: SESSION, lastSeq: 1, status: 'running', activeStream: true }),
        streamEvent('event', { seq: 2, kind: 'session_finished', payload: { status: 'succeeded' } }),
      ]),
    );

    const frames: EmployeeStreamFrame[] = [];
    const sub = subscribeEmployeeSession(SESSION, optionsFor(server, clock), (frame) => frames.push(frame));
    await flush();

    assert.ok(frames.some((frame) => frame.kind === 'event' && frame.event.kind === 'session_finished'));
    assert.ok(!frames.some((frame) => frame.kind === 'connection' && frame.state === 'reconnecting'));
    clock.advance(60_000);
    await flush();
    assert.equal(server.streamRequests().length, 1);
    sub.stop();
  });

  await check('非法 sessionId：不建连，回调 error 帧', () => {
    const frames: EmployeeStreamFrame[] = [];
    const sub = subscribeEmployeeSession('../../etc/passwd', {
      baseUrl: BASE,
      getAccessToken: () => 'token',
      fetchImpl: (async () => {
        throw new Error('不应发请求');
      }) as unknown as typeof fetch,
    }, (frame) => frames.push(frame));
    assert.equal(frames.length, 1);
    assert.equal(frames[0].kind, 'error');
    sub.stop();
  });

  await check('多窗口引用计数与生命周期清理（destroyed / render-process-gone / navigation / before-quit）', async () => {
    const { EventEmitter } = await import('node:events');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const ts = await import('typescript');

    const streamIpcPath = path.join(__dirname, '..', '..', 'src', 'main', 'acf-console', 'employee-stream-ipc.ts');
    const js = ts.transpileModule(fs.readFileSync(streamIpcPath, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    }).outputText;

    const appEmitter = new EventEmitter();
    const activeSet = new Set<string>();
    const started: string[] = [];
    const stopped: string[] = [];
    let stopAllCalls = 0;
    const stopAllListeners: Array<() => void> = [];
    const framesByWin = new Map<number, unknown[]>();
    const makeWin = (id: number) => {
      framesByWin.set(id, []);
      const wc = Object.assign(new EventEmitter(), {
        id,
        isDestroyed: () => false,
        send: (_ch: string, payload: unknown) => framesByWin.get(id)!.push(payload),
      });
      return { isDestroyed: () => false, webContents: wc };
    };
    const winA = makeWin(101);
    const winB = makeWin(202);
    const mod: { exports: Record<string, any> } = { exports: {} };
    const mocks: Record<string, unknown> = {
      electron: { app: appEmitter, BrowserWindow: { getAllWindows: () => [winA, winB] } },
      './employee-stream': {
        hasActiveEmployeeStreamSubscription: (sid: string) => activeSet.has(sid),
        onAllEmployeeStreamsStopped: (fn: () => void) => {
          stopAllListeners.push(fn);
          return () => undefined;
        },
        startEmployeeStreamSubscription: (sid: string, _from: number | undefined, onFrame: (f: EmployeeStreamFrame) => void) => {
          started.push(sid);
          activeSet.add(sid);
          onFrame({ kind: 'heartbeat', at: 1 });
          return { ok: true, data: null };
        },
        stopEmployeeStreamSubscription: (sid: string) => {
          stopped.push(sid);
          activeSet.delete(sid);
        },
        stopAllEmployeeStreamSubscriptions: () => {
          stopAllCalls += 1;
          activeSet.clear();
          for (const fn of stopAllListeners) fn();
        },
      },
    };
    new Function('exports', 'module', 'require', js)(mod.exports, mod, (id: string) => mocks[id]);

    const handlers = new Map<string, (ev: any, input: unknown) => Promise<any>>();
    mod.exports.registerEmployeeStreamIpcHandlers({
      handle: (ch: string, fn: any) => handlers.set(ch, fn),
      on: () => undefined,
    });
    const start = handlers.get('acfConsole:employeeStreamStart')!;
    const stop = handlers.get('acfConsole:employeeStreamStop')!;

    assert.deepEqual(await start({ sender: winA.webContents }, { sessionId: SESSION }), { ok: true, data: null });
    assert.deepEqual(await start({ sender: winB.webContents }, { sessionId: SESSION }), { ok: true, data: null });
    assert.equal(started.length, 1, '第二个窗口复用既有 SSE 流');

    winA.webContents.emit('did-start-navigation', { isInPlace: true, isMainFrame: true });
    assert.equal(stopped.length, 0, '页内 hash 导航不得停止 SSE');

    await stop({ sender: winA.webContents }, { sessionId: SESSION });
    assert.equal(stopped.length, 0, '还有其他订阅窗时不得停底层 SSE');

    winB.webContents.emit('destroyed');
    assert.deepEqual(stopped, [SESSION], '最后一个订阅窗销毁时必须停掉 SSE');

    const winC = makeWin(303);
    await start({ sender: winC.webContents }, { sessionId: SESSION });
    assert.equal(started.length, 2);
    winC.webContents.emit('render-process-gone');
    assert.equal(stopped.length, 2, 'render-process-gone 必须释放 SSE');

    const winD = makeWin(404);
    await start({ sender: winD.webContents }, { sessionId: SESSION });
    winD.webContents.emit('did-start-navigation', { isInPlace: false, isMainFrame: true });
    assert.equal(stopped.length, 3, '主 frame 刷新/换页必须释放 SSE');

    const winE = makeWin(505);
    await start({ sender: winE.webContents }, { sessionId: SESSION });
    appEmitter.emit('before-quit');
    assert.equal(stopAllCalls, 1, 'before-quit 必须触发 stopAllEmployeeStreamSubscriptions');
  });

  console.log(`\nemployee-stream selftest: ${cases} cases passed`);
}

run().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
