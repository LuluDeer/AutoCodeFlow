/**
 * C4 员工会话 SSE 渲染层自检（node 直接运行，无 React/DOM）。
 *
 * 覆盖：employee-stream-merge.ts 的按 seq 去重、step_appended/tool_call 合并、
 * synced/token/status 帧、resync_required、未知帧忽略、snapshot 归属边界；
 * employee-stream-client.ts 的 IPC 桥订阅/过滤/stop/桥缺失兜底。
 *
 * 运行：node src/renderer/employee/employee-stream-merge.selftest.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));

function loadTsModule(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`employee-stream selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
}

const readCursor = loadTsModule(resolve(here, 'employee-read-cursor.ts'));
const merge = loadTsModule(resolve(here, 'employee-stream-merge.ts'), {
  './employee-read-cursor': readCursor,
});
const client = loadTsModule(resolve(here, 'employee-stream-client.ts'), {
  './employee-stream-merge': merge,
});

let passed = 0;
function check(cond, msg) {
  if (!cond) throw new Error(msg);
}
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

const SESSION = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

function baseDetail(status = 'running') {
  return {
    session: { id: SESSION, status, title: '会话', summary: null, errorMessage: null, waitingFor: null },
    steps: [],
    toolCalls: [],
    childrenCount: 0,
  };
}

function withDetail(detail, lastSeq = 0) {
  return { detail, lastSeq, streaming: '', readCursor: null };
}

let seqCounter = 100;
function eventFrame(seq, kind, payload) {
  return { kind: 'event', event: { seq, kind, payload, createdAt: '2026-12-25T00:00:00.000Z' } };
}

const body = (text) => ({ text, bytes: text.length, originalBytes: text.length, truncated: false }); // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留

await test('step_appended：从 body.content.text 建 step；同 seq 去重；同 stepSeq 更新不重复', () => {
  let state = withDetail(baseDetail());
  const frame = eventFrame(10, 'step_appended', {
    stepId: 'step-3', stepSeq: 3, role: 'assistant',
    body: { content: body('你好'), summary: null },
  });
  let out = merge.reduceEmployeeStreamFrame(state, frame);
  check(out.state.lastSeq === 10, 'lastSeq 应推进到 10');
  check(out.state.detail.steps.length === 1, '应新增 1 条 step');
  check(out.state.detail.steps[0].content === '你好', 'content 应取 body.content.text');
  check(out.state.detail.steps[0].id === 'step-3' && out.state.detail.steps[0].seq === 3, 'step id/seq 错');
  check(out.resync === false, '普通事件不应要求 resync');

  const again = merge.reduceEmployeeStreamFrame(out.state, frame);
  check(again.state === out.state, '同 seq 重复帧应被丢弃（state 引用不变）');

  const update = eventFrame(11, 'step_appended', {
    stepId: 'step-3', stepSeq: 3, role: 'assistant', body: { content: body('你好，世界') },
  });
  out = merge.reduceEmployeeStreamFrame(out.state, update);
  check(out.state.detail.steps.length === 1, '同 stepSeq 应更新而非追加');
  check(out.state.detail.steps[0].content === '你好，世界', 'content 应更新');
  check(out.state.lastSeq === 11, 'lastSeq 应推进');
});

await test('step_appended：老事件无 body 时保留已有正文（不拿 null 抹掉）', () => {
  const detail = baseDetail();
  detail.steps.push({ id: 'step-1', seq: 1, role: 'assistant', content: '已有正文', summary: null, createdAt: null });
  let state = withDetail(detail);
  const out = merge.reduceEmployeeStreamFrame(
    state,
    eventFrame(5, 'step_appended', { stepId: 'step-1', stepSeq: 1, role: 'assistant' }),
  );
  check(out.state.detail.steps[0].content === '已有正文', '无 body 不应清空已有正文');
});

await test('tool_call_recorded / tool_call_status_changed：按 toolCallId 合并', () => {
  let state = withDetail(baseDetail());
  let out = merge.reduceEmployeeStreamFrame(
    state,
    eventFrame(20, 'tool_call_recorded', {
      toolCallId: 'tc-1', toolName: 'search', status: 'in_flight', hasArgs: true,
      body: { result: null, error: null },
    }),
  );
  check(out.state.detail.toolCalls.length === 1, '应新增 tool call');
  check(out.state.detail.toolCalls[0].id === 'tc-1' && out.state.detail.toolCalls[0].status === 'in_flight', 'tool call 字段错');

  out = merge.reduceEmployeeStreamFrame(
    out.state,
    eventFrame(21, 'tool_call_status_changed', {
      toolCallId: 'tc-1', toolName: 'search', status: 'error', durationMs: 123,
      body: { error: body('boom') },
    }),
  );
  check(out.state.detail.toolCalls.length === 1, '同 toolCallId 不应追加');
  check(out.state.detail.toolCalls[0].status === 'error', 'status 应更新');
  check(out.state.detail.toolCalls[0].errorMessage === 'boom', 'error 应取 body.error.text');
  check(out.state.detail.toolCalls[0].durationMs === 123, 'durationMs 应更新');
});

await test('session_finished / status_changed delta：更新 session.status', () => {
  let state = withDetail(baseDetail('running'));
  let out = merge.reduceEmployeeStreamFrame(state, eventFrame(30, 'session_finished', { status: 'succeeded' }));
  check(out.state.detail.session.status === 'succeeded', 'session_finished 应更新状态');

  out = merge.reduceEmployeeStreamFrame(withDetail(baseDetail('pending')), {
    kind: 'delta', delta: { type: 'status_changed', status: 'running' },
  });
  check(out.state.detail.session.status === 'running', 'status_changed delta 应更新状态');
});

await test('token_delta：累加 streaming，withStreamingStep 产出尾部合成 assistant step', () => {
  let state = withDetail(baseDetail());
  state = merge.reduceEmployeeStreamFrame(state, { kind: 'delta', delta: { type: 'token_delta', text: '你' } }).state;
  state = merge.reduceEmployeeStreamFrame(state, { kind: 'delta', delta: { type: 'token_delta', text: '好' } }).state;
  check(state.streaming === '你好', 'streaming 应累积');
  const view = merge.withStreamingStep(state);
  check(view.steps.length === 1, '应产出 1 条合成 step');
  check(view.steps[0].id === merge.EMPLOYEE_STREAM_STEP_ID, '合成 step id 错');
  check(view.steps[0].role === 'assistant' && view.steps[0].content === '你好', '合成 step 内容错');
  check(state.detail.steps.length === 0, 'withStreamingStep 不得改 state.detail');

  const afterStep = merge.reduceEmployeeStreamFrame(
    state,
    eventFrame(40, 'step_appended', { stepId: 'step-2', stepSeq: 2, role: 'assistant', body: { content: body('你好') } }),
  ).state;
  check(afterStep.streaming === '', 'step_appended 后应清空 streaming');
  check(merge.withStreamingStep(afterStep).steps.length === 1, '只剩真实 step');
});

await test('synced：更新状态/游标；truncated/hasMore → resync；snapshot 仅在安全时采用', () => {
  let out = merge.reduceEmployeeStreamFrame(withDetail(baseDetail('running'), 5), {
    kind: 'synced', lastSeq: 8, status: 'waiting_input', activeStream: true,
  });
  check(out.state.detail.session.status === 'waiting_input', 'synced.status 应生效');
  check(out.state.lastSeq === 8, 'lastSeq 应取 max');
  check(out.resync === false, '未截断不应 resync');

  const truncated = merge.reduceEmployeeStreamFrame(withDetail(baseDetail()), {
    kind: 'synced', lastSeq: 2, status: 'running', activeStream: true, truncated: true, // mutation-residue-ok: 测试期望值/夹具的显式字面量，非变异残留
  });
  check(truncated.resync === true, 'truncated 应要求整拉');
  const hasMore = merge.reduceEmployeeStreamFrame(withDetail(baseDetail()), {
    kind: 'synced', lastSeq: 2, status: 'running', activeStream: true, hasMore: true,
  });
  check(hasMore.resync === true, 'hasMore 应要求整拉');

  // 空会话（无 assistant 正文、无 toolCalls）→ 累计快照可作当前在途正文。
  const emptySnap = merge.reduceEmployeeStreamFrame(withDetail(baseDetail()), {
    kind: 'synced', lastSeq: 3, status: 'running', activeStream: true, snapshot: { content: '草稿' },
  });
  check(emptySnap.state.streaming === '草稿', '空会话应采纳 snapshot.content');

  // 已有 assistant 正文 → snapshot 是会话级累计，不能再写进 steps（防重复）。
  const detail = baseDetail();
  detail.steps.push({ id: 's1', seq: 1, role: 'assistant', content: '上一轮', summary: null, createdAt: null });
  const withText = merge.reduceEmployeeStreamFrame(withDetail(detail), {
    kind: 'synced', lastSeq: 4, status: 'running', activeStream: true, snapshot: { content: '上一轮草稿' },
  });
  check(withText.state.streaming === '', '已有 assistant 正文时不得采纳累计快照');

  const withTools = baseDetail();
  withTools.toolCalls.push({ id: 'tc', toolName: 'x', status: 'ok', errorMessage: null, durationMs: null, createdAt: null });
  const toolSnap = merge.reduceEmployeeStreamFrame(withDetail(withTools), {
    kind: 'synced', lastSeq: 4, status: 'running', activeStream: true, snapshot: { content: '累计' },
  });
  check(toolSnap.state.streaming === '', '有 toolCalls 时不得采纳累计快照');
});

await test('resync_required → resync=true 且状态不变；未知帧忽略', () => {
  const state = withDetail(baseDetail());
  const resync = merge.reduceEmployeeStreamFrame(state, { kind: 'resync_required', reason: 'subscriber_queue_overflow' });
  check(resync.resync === true && resync.state === state, 'resync_required 应只置 resync');
  for (const frame of [
    { kind: 'heartbeat', at: 1 },
    { kind: 'connection', state: 'reconnecting', attempt: 1, delayMs: 500 },
    { kind: 'error', message: '事件流读取失败' },
    { kind: 'delta', delta: { type: 'reasoning_delta', text: '思考' } },
    { kind: 'delta', delta: { type: 'tool_call_delta', name: 'x' } },
    { kind: 'delta', delta: { type: 'phase_changed', phase: 'answer' } },
    eventFrame(50, 'prompt_fingerprint', { foo: 1 }),
    eventFrame(51, 'unknown_kind', {}),
  ]) {
    const out = merge.reduceEmployeeStreamFrame(state, frame);
    check(out.state.detail === state.detail, `帧 ${JSON.stringify(frame)} 不应改 detail`);
    check(out.resync === false, `帧 ${JSON.stringify(frame)} 不应 resync`);
  }
  const progressed = merge.reduceEmployeeStreamFrame(state, eventFrame(52, 'unknown_kind', {}));
  check(progressed.state.lastSeq === 52, '未知 kind 也应推进游标');
});

await test('normalizeEmployeeStreamFrame：坏 shape / 未知 kind → null', () => {
  check(merge.normalizeEmployeeStreamFrame(null) === null, 'null 应拒绝');
  check(merge.normalizeEmployeeStreamFrame({ kind: 'nope' }) === null, '未知 kind 应拒绝');
  check(merge.normalizeEmployeeStreamFrame({ kind: 'synced', lastSeq: 1 }) === null, '缺 status 应拒绝');
  check(merge.normalizeEmployeeStreamFrame({ kind: 'event', event: { seq: 1 } }) === null, '缺 kind 应拒绝');
  check(merge.normalizeEmployeeStreamFrame({ kind: 'delta', delta: { text: 'x' } }) === null, '缺 type 应拒绝');
  const ok = merge.normalizeEmployeeStreamFrame({ kind: 'heartbeat', at: 5 });
  check(ok && ok.kind === 'heartbeat' && ok.at === 5, '合法 heartbeat 应通过');
  const conn = merge.normalizeEmployeeStreamFrame({ kind: 'connection', state: 'reconnecting', attempt: 2, delayMs: 1000 });
  check(conn && conn.kind === 'connection' && conn.attempt === 2, '合法 connection 应通过');
});

await test('employee-stream-client：只收本会话帧；stop 取消监听并通知主进程', async () => {
  const listeners = [];
  const starts = [];
  const stops = [];
  globalThis.window = {
    electronAPI: {
      acfConsole: {
        employeeStreamStart: async (input) => { starts.push(input); return { ok: true, data: null }; },
        employeeStreamStop: async (input) => { stops.push(input); return { ok: true, data: null }; },
        onEmployeeStreamFrame: (cb) => {
          listeners.push(cb);
          return () => {
            const i = listeners.indexOf(cb);
            if (i >= 0) listeners.splice(i, 1);
          };
        },
      },
    },
  };
  const frames = [];
  const errors = [];
  const sub = client.subscribeEmployeeSessionStream(SESSION, {
    fromSeq: 9,
    onFrame: (frame) => frames.push(frame),
    onStartError: (message) => errors.push(message),
  });
  await Promise.resolve();
  await Promise.resolve();
  check(starts.length === 1 && starts[0].sessionId === SESSION && starts[0].fromSeq === 9, 'start 入参错');
  check(listeners.length === 1, '应注册 1 个帧监听');

  listeners[0]({ sessionId: 'other-session', frame: { kind: 'heartbeat', at: 1 } });
  listeners[0]({ sessionId: SESSION, frame: { kind: 'nope' } });
  listeners[0]({ sessionId: SESSION, frame: null });
  listeners[0]({ sessionId: SESSION, frame: { kind: 'heartbeat', at: 2 } });
  check(frames.length === 1 && frames[0].kind === 'heartbeat', '只应收到本会话的合法帧');
  check(errors.length === 0, '合法启动不应报错');

  sub.stop();
  check(listeners.length === 0, 'stop 应取消监听');
  await Promise.resolve();
  await Promise.resolve();
  check(stops.length === 1 && stops[0].sessionId === SESSION, 'stop 应通知主进程');
});

await test('employee-stream-client：桥缺失 / start 返回 ok:false → onStartError 一次，不抛', async () => {
  globalThis.window = {};
  let missing = 0;
  const sub = client.subscribeEmployeeSessionStream(SESSION, {
    onFrame: () => undefined,
    onStartError: () => { missing += 1; },
  });
  check(missing === 1, '桥缺失应回调一次 onStartError');
  sub.stop();

  globalThis.window = {
    electronAPI: {
      acfConsole: {
        employeeStreamStart: async () => ({ ok: false, error: '未登录或会话已失效' }),
        employeeStreamStop: async () => ({ ok: true, data: null }),
        onEmployeeStreamFrame: () => () => undefined,
      },
    },
  };
  const errors = [];
  const sub2 = client.subscribeEmployeeSessionStream(SESSION, {
    onFrame: () => undefined,
    onStartError: (message) => errors.push(message),
  });
  await Promise.resolve();
  await Promise.resolve();
  check(errors.length === 1 && errors[0] === '未登录或会话已失效', 'start 失败应透传错误一次');
  sub2.stop();
});

await test('轮询兜底判据：未 synced 或连续失败 3 次才回退轮询', () => {
  check(merge.EMPLOYEE_STREAM_FALLBACK_FAILURES === 3, '阈值应为 3');
  check(merge.shouldPollAfterStreamFailure({ live: false, failures: 0 }) === true, '未 synced 应轮询');
  check(merge.shouldPollAfterStreamFailure({ live: true, failures: 0 }) === false, 'live 应停轮询');
  check(merge.shouldPollAfterStreamFailure({ live: true, failures: 2 }) === false, '2 次失败仍应 live');
  check(merge.shouldPollAfterStreamFailure({ live: true, failures: 3 }) === true, '3 次失败应回退轮询');
});

await test('SessionPane 接线护栏：synced 停轮询 / 3 次失败兜底 / 离开 stop', () => {
  const src = readFileSync(resolve(here, 'SessionPane.tsx'), 'utf8');
  check(src.includes('shouldPollAfterStreamFailure(sse)'), '缺少连续失败兜底判据');
  check(src.includes('subscribeEmployeeSessionStream(sessionId'), '未订阅 SSE');
  check(src.includes('return () => subscription.stop()'), '缺少离开/切会话 stop');
  check(src.includes('shouldPollDetail(active, status)'), '缺少轮询门禁');
  check(src.includes("frame.kind === 'synced'"), '缺少 synced 首帧处理');
  check(src.includes("frame.kind === 'lost'"), 'R79：缺少 lost 帧降级处理');
  check(src.includes('SessionStreamLostNotice'), 'R79：缺少断流提示条挂载');
  check(src.includes('streamLostNotice'), 'R79：缺少断流视图派生');
});

await test('R79：normalize 接受 lost 与 resync/resync_required，并逐字段校验', () => {
  const lost = merge.normalizeEmployeeStreamFrame({
    kind: 'lost', sessionId: SESSION, reason: 'worker_exit', exitCode: 137, signal: 'SIGKILL', resumable: false,
  });
  check(lost && lost.kind === 'lost', 'lost 帧应通过');
  check(lost.reason === 'worker_exit' && lost.exitCode === 137 && lost.signal === 'SIGKILL' && lost.resumable === false, 'lost 字段应保留');
  const bad = merge.normalizeEmployeeStreamFrame({ kind: 'lost' });
  check(bad && bad.kind === 'lost' && bad.reason === 'unknown' && bad.resumable === false, '缺字段 lost 不得伪造 resumable=true');

  const server = merge.normalizeEmployeeStreamFrame({ kind: 'resync', reason: 'generation_mismatch', generation: 'g2', baseSequence: 20 });
  check(server && server.kind === 'resync_required' && server.source === 'server', 'resync 应归一到 resync_required/server');
  check(server.generation === 'g2' && server.baseSequence === 20, 'resync 应保留重建起点');
  const queue = merge.normalizeEmployeeStreamFrame({ kind: 'resync_required', reason: 'subscriber_queue_overflow' });
  check(queue && queue.kind === 'resync_required' && queue.source === 'queue', 'resync_required 应为 queue');

  const synced = merge.normalizeEmployeeStreamFrame({
    kind: 'synced', lastSeq: 3, status: 'running', activeStream: true,
    generation: 'g1', baseSequence: 5, readCursor: 4, lostReason: 'worker_exit', exitCode: 1, signal: 'SIGTERM',
  });
  check(synced && synced.kind === 'synced' && synced.generation === 'g1' && synced.baseSequence === 5, 'synced 游标字段应保留');
  check(synced.readCursor === 4 && synced.lostReason === 'worker_exit' && synced.exitCode === 1 && synced.signal === 'SIGTERM', 'synced 断流字段应保留');
});

await test('R79：lost → 显式断流事实（不改 status）；synced.lostReason → 带原因恢复；终态清空', () => {
  const lostTexts = loadTsModule(resolve(here, 'employee-stream-lost-texts.ts'), {
    '../i18n': { resolveRendererLocale: () => 'zh' },
  });
  const lostView = loadTsModule(resolve(here, 'employee-stream-lost-view.ts'), {
    './employee-stream-lost-texts': lostTexts,
    './employee-stream-merge': merge,
  });

  const state = withDetail(baseDetail('running'));
  const out = merge.reduceEmployeeStreamFrame(state, {
    kind: 'lost', sessionId: SESSION, reason: 'worker_exit', exitCode: 137, signal: 'SIGKILL', resumable: false,
  });
  check(out.resync === false, 'lost 不应触发 resync');
  check(out.state.lost && out.state.lost.reason === 'worker_exit' && out.state.lost.recovered === false, 'lost 应落断流事实');
  check(out.state.lost.resumable === false && out.state.lost.exitCode === 137 && out.state.lost.signal === 'SIGKILL', 'lost 字段丢失');
  check(out.state.detail.session.status === 'running', 'lost 是非终态，不得伪造 session status');
  check(out.state.detail === state.detail, 'lost 不应重建 detail');

  const notice = lostView.streamLostNotice(out.state);
  check(notice && notice.kind === 'interrupted' && notice.tone === 'danger', '不可重连的中断应为 danger');
  check(notice.text.includes('执行器进程已退出') && notice.text.includes('exitCode 137') && notice.text.includes('SIGKILL'), '提示应含原因与退出信息');
  check(notice.text.includes('不会自动重连'), 'resumable=false 应明确告知不会自动重连');

  const recovered = merge.reduceEmployeeStreamFrame(out.state, {
    kind: 'synced', lastSeq: 8, status: 'running', activeStream: true, lostReason: 'worker_exit', exitCode: 137,
  });
  check(recovered.state.lost && recovered.state.lost.recovered === true, 'synced.lostReason 应标 recovered');
  const recNotice = lostView.streamLostNotice(recovered.state);
  check(recNotice && recNotice.kind === 'recovered' && recNotice.tone === 'info', '恢复应为 info 提示');
  check(recNotice.text.includes('执行器进程已退出'), '恢复提示应带上次中断原因');

  const clean = merge.reduceEmployeeStreamFrame(recovered.state, {
    kind: 'synced', lastSeq: 9, status: 'running', activeStream: true,
  });
  check(clean.state.lost === null, '不带 lostReason 的 synced 应清空断流事实');
  check(lostView.streamLostNotice(clean.state) === null, '清空后提示应消失');

  const terminal = merge.reduceEmployeeStreamFrame(out.state, eventFrame(30, 'session_finished', { status: 'failed' }));
  check(terminal.state.lost === null, '终态事件应清空断流事实');
  const terminalState = { ...out.state, detail: { ...out.state.detail, session: { ...out.state.detail.session, status: 'failed' } } };
  check(lostView.streamLostNotice(terminalState) === null, '终态会话不应再显示断流提示');

  // R79：服务端 resync 带 baseSequence ⇒ 本地游标回退重建（否则重放被去重吞掉）。
  const reset = merge.reduceEmployeeStreamFrame(withDetail(baseDetail('running'), 30), {
    kind: 'resync_required', source: 'server', generation: 'g2', baseSequence: 9,
  });
  check(reset.resync === true, 'resync 应触发整拉');
  check(reset.state.lastSeq === 8, '游标应回退到 baseSequence-1');
  const afterReset = merge.reduceEmployeeStreamFrame(reset.state, eventFrame(9, 'unknown_kind', {}));
  check(afterReset.state.lastSeq === 9, '回退后 baseSequence 起的事件必须被接受');
  const queueOnly = merge.reduceEmployeeStreamFrame(withDetail(baseDetail('running'), 30), {
    kind: 'resync_required', source: 'queue', reason: 'subscriber_queue_overflow',
  });
  check(queueOnly.resync === true && queueOnly.state.lastSeq === 30, '队列溢出 resync_required 不得动游标');

  // 语言键集一致（zh/en 同键）。
  const enTexts = loadTsModule(resolve(here, 'employee-stream-lost-texts.ts'), {
    '../i18n': { resolveRendererLocale: () => 'en' },
  });
  const zhKeys = Object.keys(lostTexts.EMPLOYEE_STREAM_LOST_TEXTS.zh).sort().join(',');
  const enKeys = Object.keys(enTexts.EMPLOYEE_STREAM_LOST_TEXTS.en).sort().join(',');
  check(zhKeys === enKeys, 'lost 文案 zh/en 键集必须一致');
});

// ── R81-V1（D-8）：read-cursor 消费（synced.readCursor → 未读推导）─────────────
await test('R81-V1 readCursor：synced 带游标才算已知；缺省为未知（不得当 0）', () => {
  const base = withDetail(baseDetail('running'), 10);
  check(base.readCursor === null, '初始态 readCursor 应为 null（未知）');
  const known = merge.reduceEmployeeStreamFrame(base, {
    kind: 'synced', lastSeq: 10, status: 'running', activeStream: true, readCursor: 4,
  });
  check(known.state.readCursor === 4, 'synced.readCursor 应写进状态');
  check(merge.employeeStreamUnread(known.state) === 6, 'lastSeq - readCursor = 6 条未读');
  const covered = merge.reduceEmployeeStreamFrame(withDetail(baseDetail('running'), 4), {
    kind: 'synced', lastSeq: 4, status: 'running', activeStream: true, readCursor: 4,
  });
  check(merge.employeeStreamUnread(covered.state) === 0, '游标覆盖到的事件不算未读');
  const missing = merge.reduceEmployeeStreamFrame(known.state, {
    kind: 'synced', lastSeq: 10, status: 'running', activeStream: true,
  });
  check(missing.state.readCursor === null, '缺 readCursor 的 synced ⇒ 未知（null），不沿用旧值');
  check(merge.employeeStreamUnread(missing.state) === null, '未知游标 ⇒ 未读为 null（不伪造 0）');
});

await test('R81-V1 readCursor：纯函数（归一 / 徽标 / 单调 ack / 响应解析）', () => {
  check(readCursor.normalizeReadCursor(undefined) === null, 'undefined ⇒ null');
  check(readCursor.normalizeReadCursor(-1) === null, '负数 ⇒ null');
  check(readCursor.normalizeReadCursor('4') === null, '字符串 ⇒ null');
  check(readCursor.normalizeReadCursor(0) === 0, '0 是合法值（尚未读）');
  check(readCursor.employeeUnreadFromCursor(10, 0) === 10, '游标 0 ⇒ 未读 = lastSeq');
  check(readCursor.employeeUnreadFromCursor(10, null) === null, '游标未知 ⇒ null');
  check(readCursor.employeeUnreadFromCursor(10, 12) === 0, '游标超前 ⇒ 0 条未读');
  check(readCursor.employeeUnreadFromCursor(50000, 0) === 10000, '未读上限 10000');
  check(readCursor.formatUnreadBadge(0) === null, '0 不显示徽标');
  check(readCursor.formatUnreadBadge(null) === null, '未知不显示徽标');
  check(readCursor.formatUnreadBadge(7) === '7', '个位直接显示');
  check(readCursor.formatUnreadBadge(99) === '99', '99 边界');
  check(readCursor.formatUnreadBadge(100) === '99+', '超过 99 显示 99+');
  check(readCursor.nextReadCursorAck(null, 0) === null, '0 不 ack');
  check(readCursor.nextReadCursorAck(null, 5) === 5, '首次 ack 取当前 lastSeq');
  check(readCursor.nextReadCursorAck(5, 5) === null, '相同值不重发');
  check(readCursor.nextReadCursorAck(5, 3) === null, '更小的值不重发（单调）');
  check(readCursor.nextReadCursorAck(5, 8) === 8, '前进则 ack');
  const view = readCursor.normalizeReadCursorView({ sessionId: 's', lastReadSeq: 4, unread: 6 });
  check(view && view.lastReadSeq === 4 && view.unread === 6, '响应形状应被解析');
  check(readCursor.normalizeReadCursorView({ sessionId: 's' }) === null, '缺字段 ⇒ null');
  const merged = readCursor.mergeUnreadMap({ a: 2 }, [
    { sessionId: 'a', unread: 0 }, { sessionId: 'b', unread: 5 }, { sessionId: 'c', unread: null },
  ]);
  check(!('a' in merged), '未读清零的会话应从映射移除');
  check(merged.b === 5, '未读 > 0 写入映射');
  check(!('c' in merged), '未知不写入（缺项 = 未知）');
});

console.log(`\nemployee-stream-merge selftest: ${passed} cases passed`);
