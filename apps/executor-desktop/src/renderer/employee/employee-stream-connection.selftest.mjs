/**
 * C5（Wave 30）SSE 降级**可见性** selftest（裸 Node：纯函数状态机 + 组件内存替身）。
 *
 * 运行：node src/renderer/employee/employee-stream-connection.selftest.mjs
 *
 * 覆盖：
 *  ① 初始态（未 synced、无失败）⇒ 不占位（首连不是降级）；
 *  ② `connection/reconnecting` 帧：failures+1、记下 attempt/delayMs；
 *     「第 N 次重连，约 X 秒」按主进程给的 delayMs 取整到整秒；
 *  ③ 连续失败到阈值（3）⇒「实时更新已暂停，正在定时刷新」，且
 *     `shouldPollAfterStreamFailure` 为真（与轮询兜底同一判据）；
 *  ④ `synced` ⇒ live/failures/phase/attempt/delayMs 全复位，状态行消失；
 *  ⑤ 订阅启动失败（没有 attempt/delayMs）⇒ 只说次数，不编秒数；
 *  ⑥ `connecting` 保留上一轮 delayMs、`open` 清掉它；
 *  ⑦ 坏帧/坏值（NaN/负数/超长/未知 state）不抛、不误报；
 *  ⑧ SessionStreamStatus：null ⇒ 空输出、degraded/reconnecting 的 data-state/aria；
 *  ⑨ 文案 zh/en 键集一致；
 *  ⑩ 静态护栏：SessionPane 存 delayMs 并喂给视图、**没有**重写退避算法。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createUiStub } from '../local-agent/selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function loadTsModule(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireStub = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`employee-stream-connection selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireStub, mod, mod.exports);
  return mod.exports;
}

// 真合并模块（阈值常量与轮询判据必须与生产同一份，不能复制数值）。
const readCursor = loadTsModule(resolve(here, 'employee-read-cursor.ts'));
const merge = loadTsModule(resolve(here, 'employee-stream-merge.ts'), {
  './employee-read-cursor': readCursor,
});
const textsZh = loadTsModule(resolve(here, 'employee-stream-connection-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const textsEn = loadTsModule(resolve(here, 'employee-stream-connection-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'en' },
});
const view = loadTsModule(resolve(here, 'employee-stream-connection-view.ts'), {
  './employee-stream-merge': merge,
  './employee-stream-connection-texts': textsZh,
});

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

const reconnectFrame = (attempt, delayMs) => ({
  kind: 'connection',
  state: 'reconnecting',
  attempt,
  delayMs,
});

/* --------------------------- ① 初始态不占位 ----------------------------- */

test('① 未 synced 且无失败：不占位（首连不是降级）', () => {
  const initial = view.initialStreamConnectionState();
  assert.deepEqual(initial, { live: false, failures: 0, phase: 'idle', attempt: null, delayMs: null });
  assert.equal(view.streamConnectionStatus(initial), null);
  assert.equal(view.streamConnectionStatus(null), null, 'null 状态同样不占位');
  // 反证：`shouldPollAfterStreamFailure` 在首连时就是 true，所以降级判据不能只靠它。
  assert.equal(merge.shouldPollAfterStreamFailure({ live: false, failures: 0 }), true);
});

/* ------------------------- ② 重连帧 → 一行状态 -------------------------- */

test('② reconnecting 帧：计数 + attempt/delayMs → 「第 N 次重连，约 X 秒」', () => {
  const first = view.applyStreamConnectionFrame(view.initialStreamConnectionState(), reconnectFrame(1, 500));
  assert.equal(first.failures, 1);
  assert.equal(first.phase, 'reconnecting');
  assert.equal(first.attempt, 1);
  assert.equal(first.delayMs, 500);
  assert.equal(first.live, false, 'synced 之前不能自称 live');

  const status = view.streamConnectionStatus(first);
  assert.equal(status.kind, 'reconnecting');
  assert.equal(status.tone, 'info');
  assert.equal(status.attempt, 1);
  assert.equal(status.delaySeconds, 1, '500ms 向上取整为 1 秒');
  assert.equal(status.text, textsZh.tStreamConnection('employee.stream.reconnecting', 1, 1));
  assert.ok(status.text.includes('第 1 次重连'));
  assert.ok(status.text.includes('约 1 秒'));
  assert.equal(status.badge, '重连中');

  const second = view.applyStreamConnectionFrame(first, reconnectFrame(2, 3000));
  assert.equal(second.failures, 2);
  const secondStatus = view.streamConnectionStatus(second);
  assert.equal(secondStatus.attempt, 2);
  assert.equal(secondStatus.delaySeconds, 3);
  assert.ok(secondStatus.text.includes('第 2 次重连'));

  // 主进程给的 attempt 优先（例如它自己判死计数与本进程不同步）。
  const fromFrame = view.applyStreamConnectionFrame(first, reconnectFrame(7, 5000));
  assert.equal(fromFrame.attempt, 7);
  assert.equal(view.streamConnectionStatus(fromFrame).text, textsZh.tStreamConnection('employee.stream.reconnecting', 7, 5));

  assert.equal(view.formatRetrySeconds(500), 1);
  assert.equal(view.formatRetrySeconds(1500), 2);
  assert.equal(view.formatRetrySeconds(5000), 5);
  assert.equal(view.formatRetrySeconds(0), null);
  assert.equal(view.formatRetrySeconds(-3), null);
  assert.equal(view.formatRetrySeconds(Number.NaN), null);
  assert.equal(view.formatRetrySeconds('5'), null);
});

/* ---------------------- ③ 连续失败 3 次 → 已降级 ------------------------ */

test('③ 失败到阈值：轮询兜底接管 ⇒ 「实时更新已暂停，正在定时刷新」', () => {
  let state = view.initialStreamConnectionState();
  for (let i = 0; i < merge.EMPLOYEE_STREAM_FALLBACK_FAILURES; i += 1) {
    state = view.applyStreamConnectionFrame(state, reconnectFrame(undefined, 500 + i * 500));
  }
  assert.equal(state.failures, merge.EMPLOYEE_STREAM_FALLBACK_FAILURES);
  assert.equal(state.attempt, merge.EMPLOYEE_STREAM_FALLBACK_FAILURES, '没有 attempt 时退回自己的失败计数');

  const status = view.streamConnectionStatus(state);
  assert.equal(status.kind, 'degraded');
  assert.equal(status.tone, 'warning');
  assert.equal(status.text, '实时更新已暂停，正在定时刷新');
  assert.equal(status.badge, '定时刷新');
  assert.equal(status.delaySeconds, null, '降级时不再预告秒数（已经在刷新了）');
  // 与轮询兜底同一判据。
  assert.equal(merge.shouldPollAfterStreamFailure({ live: state.live, failures: state.failures }), true);
  // 2 次时还不算降级。
  const two = view.applyStreamConnectionFrame(view.initialStreamConnectionState(), reconnectFrame(1, 500));
  const twoMore = view.applyStreamConnectionFrame(two, reconnectFrame(2, 1000));
  assert.equal(view.streamConnectionStatus(twoMore).kind, 'reconnecting');
});

/* ------------------------ ④ synced ⇒ 一切复位 --------------------------- */

test('④ synced 复位：live/failures/phase/attempt/delayMs 归零，状态行消失', () => {
  let state = view.initialStreamConnectionState();
  for (let i = 0; i < 4; i += 1) state = view.applyStreamConnectionFrame(state, reconnectFrame(i + 1, 5000));
  assert.equal(view.streamConnectionStatus(state).kind, 'degraded');

  const synced = view.markStreamSynced(state);
  assert.deepEqual(synced, { live: true, failures: 0, phase: 'open', attempt: null, delayMs: null });
  assert.equal(view.streamConnectionStatus(synced), null, '恢复后整行消失');
  assert.equal(merge.shouldPollAfterStreamFailure({ live: synced.live, failures: synced.failures }), false, '恢复后停轮询');
  assert.equal(view.markStreamSynced(null).live, true);

  // synced 之后再断一次：失败计数从 0 重新数，但立刻能看到重连行。
  const afterBreak = view.applyStreamConnectionFrame(synced, reconnectFrame(1, 500));
  assert.equal(afterBreak.failures, 1);
  assert.equal(view.streamConnectionStatus(afterBreak).kind, 'reconnecting');
});

/* ---------------------- ⑤ 启动失败（没有 delayMs） ---------------------- */

test('⑤ 订阅启动失败：只说次数，不编秒数', () => {
  const failed = view.markStreamStartFailure(view.initialStreamConnectionState());
  assert.equal(failed.failures, 1);
  assert.equal(failed.phase, 'idle');
  const status = view.streamConnectionStatus(failed);
  assert.equal(status.kind, 'reconnecting');
  assert.equal(status.delaySeconds, null);
  assert.ok(!status.text.includes('秒'), `没有 delayMs 时不该出现秒数：${status.text}`);
  assert.equal(status.text, textsZh.tStreamConnection('employee.stream.reconnectingNoDelay', 1));
  // 连续启动失败也会走到降级。
  let state = failed;
  for (let i = 0; i < 2; i += 1) state = view.markStreamStartFailure(state);
  assert.equal(view.streamConnectionStatus(state).kind, 'degraded');
});

/* ------------------- ⑥ connecting 保留 delayMs、open 清掉 --------------- */

test('⑥ connecting / open 帧：attempt 保留、delayMs 生命周期', () => {
  const reconnecting = view.applyStreamConnectionFrame(view.initialStreamConnectionState(), reconnectFrame(2, 4000));
  const connecting = view.applyStreamConnectionFrame(reconnecting, { kind: 'connection', state: 'connecting', attempt: 3 });
  assert.equal(connecting.phase, 'connecting');
  assert.equal(connecting.attempt, 3);
  assert.equal(connecting.delayMs, 4000, 'connecting 期间上一轮等待时长仍然成立');
  assert.equal(view.streamConnectionStatus(connecting).delaySeconds, 4);

  const opened = view.applyStreamConnectionFrame(connecting, { kind: 'connection', state: 'open' });
  assert.equal(opened.phase, 'open');
  assert.equal(opened.delayMs, null);
  assert.equal(opened.attempt, null);
  assert.equal(opened.failures, 1, 'open 不清失败计数（synced 才清）');
  // open 之后仍显示重连行，但不带秒数（那轮等待已经结束）。
  const openedStatus = view.streamConnectionStatus(opened);
  assert.equal(openedStatus.kind, 'reconnecting');
  assert.equal(openedStatus.delaySeconds, null);

  // connecting 帧没有 attempt 时保留上一次 attempt。
  const keepAttempt = view.applyStreamConnectionFrame(connecting, { kind: 'connection', state: 'connecting' });
  assert.equal(keepAttempt.attempt, 3);
});

/* ------------------------------ ⑦ 坏值 -------------------------------- */

test('⑦ 坏帧/坏值：不抛、不误报', () => {
  const bad = [
    null,
    undefined,
    { kind: 'connection', state: 'open' },
    { kind: 'connection', state: 'reconnecting', attempt: Number.NaN, delayMs: Number.NaN },
    { kind: 'connection', state: 'reconnecting', attempt: -5, delayMs: -10 },
    { kind: 'connection', state: 'reconnecting', attempt: 1e9, delayMs: 1e9 },
    { kind: 'connection', state: 'weird' },
  ];
  for (const frame of bad) {
    const state = view.applyStreamConnectionFrame(view.initialStreamConnectionState(), frame);
    assert.ok(Number.isFinite(state.failures) && state.failures >= 0, `failures 应有限：${JSON.stringify(frame)}`);
    assert.equal(typeof state.phase, 'string');
    assert.equal(view.formatRetrySeconds(state.delayMs) === null || view.formatRetrySeconds(state.delayMs) >= 1, true);
  }
  // 未知 state 等于没收到（不改状态）。
  assert.deepEqual(
    view.applyStreamConnectionFrame(view.initialStreamConnectionState(), { kind: 'connection', state: 'weird' }),
    view.initialStreamConnectionState(),
  );
  // 失败计数为负/小数：归一成整数。
  const weird = { ...view.initialStreamConnectionState(), failures: -2 };
  assert.equal(view.streamConnectionStatus(weird), null);
  const fractional = { ...view.initialStreamConnectionState(), failures: 3.9, phase: 'reconnecting' };
  assert.equal(view.streamConnectionStatus(fractional).kind, 'degraded');
});

/* ------------------ ⑧ SessionStreamStatus（内存替身） ------------------- */

const uiStub = createUiStub(React.createElement);
const statusModule = loadTsModule(resolve(here, 'SessionStreamStatus.tsx'), {
  react: { ...React, __esModule: true, default: React },
  '../ui': uiStub,
  './employee-stream-connection-view': view,
  './employee-stream-connection-texts': textsZh,
});

test('⑧ SessionStreamStatus：null 不渲染、降级/重连的 aria 与 data-state', () => {
  const none = renderToStaticMarkup(
    React.createElement(statusModule.SessionStreamStatus, { status: null }),
  );
  assert.equal(none, '', '健康时不占位（不渲染任何节点）');

  const degradedStatus = view.streamConnectionStatus({
    ...view.initialStreamConnectionState(),
    failures: 3,
    phase: 'reconnecting',
  });
  const degraded = renderToStaticMarkup(
    React.createElement(statusModule.SessionStreamStatus, { status: degradedStatus }),
  );
  assert.ok(degraded.includes(`data-testid="${view.EMPLOYEE_STREAM_STATUS_TESTID}"`), '缺少测试锚');
  assert.ok(degraded.includes('data-state="degraded"'), '应暴露 data-state=degraded');
  assert.ok(degraded.includes('role="status"'), '应带 status 语义');
  assert.ok(degraded.includes('aria-live="polite"'), '应轮询念一次而不是每次打断');
  assert.ok(degraded.includes('实时更新已暂停，正在定时刷新'), '降级文案必须在');

  const reconnectStatus = view.streamConnectionStatus(view.applyStreamConnectionFrame(
    view.initialStreamConnectionState(),
    reconnectFrame(2, 3000),
  ));
  const reconnect = renderToStaticMarkup(
    React.createElement(statusModule.SessionStreamStatus, { status: reconnectStatus }),
  );
  assert.ok(reconnect.includes('data-state="reconnecting"'));
  assert.ok(reconnect.includes('第 2 次重连'));
  assert.ok(reconnect.includes('约 3 秒'));
  assert.ok(reconnect.includes('重连中'));
});

/* --------------------------------- ⑨ 文案 ------------------------------ */

test('⑨ 文案：zh/en 键集严格一致、取词非空', () => {
  const zh = Object.keys(textsZh.EMPLOYEE_STREAM_CONNECTION_TEXTS.zh).sort();
  const en = Object.keys(textsEn.EMPLOYEE_STREAM_CONNECTION_TEXTS.en).sort();
  assert.deepEqual(zh, en);
  for (const key of zh) {
    assert.ok(textsZh.tStreamConnection(key, 2, 3).length > 0, `zh 缺文案 ${key}`);
    assert.ok(textsEn.tStreamConnection(key, 2, 3).length > 0, `en 缺文案 ${key}`);
  }
  assert.equal(textsZh.tStreamConnection('employee.stream.degraded'), '实时更新已暂停，正在定时刷新');
  assert.ok(textsEn.tStreamConnection('employee.stream.degraded').includes('Live updates paused'));
});

/* -------------------------------- ⑩ 护栏 ------------------------------- */

test('⑩ 静态护栏：Pane 存 delayMs 喂视图，退避算法仍在主进程', () => {
  const pane = readFileSync(resolve(here, 'SessionPane.tsx'), 'utf8');
  for (const token of [
    "from './employee-stream-connection-view'",
    'applyStreamConnectionFrame(',
    'markStreamSynced',
    'markStreamStartFailure',
    'streamConnectionStatus(',
    'SessionStreamStatus',
    'shouldPollAfterStreamFailure(sse)',
  ]) {
    assert.ok(pane.includes(token), `SessionPane 缺少 C5 接线：${token}`);
  }
  // 状态里必须真的存下 attempt/delayMs（不是只数 failures）。
  assert.ok(pane.includes('const [sse, setSse] = useState<StreamConnectionState>('), 'sse 必须存完整连接态');
  // 不重写退避：渲染层不得出现退避参数（阈值/基数只在主进程）。
  const code = pane.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const forbidden of ['SSE_RETRY_BASE_MS', 'SSE_RETRY_MAX_MS', 'setTimeout(() => connect', '2 ** ']) {
    assert.ok(!code.includes(forbidden), `渲染层不得出现退避实现：${forbidden}`);
  }
  // 主进程消退避仍是唯一实现（本切片没改它）。
  const streamMain = readFileSync(resolve(here, '../../main/acf-console/employee-stream.ts'), 'utf8');
  assert.ok(streamMain.includes('SSE_RETRY_BASE_MS'), '退避算法应仍在主进程');
  assert.ok(streamMain.includes("emit({ kind: 'connection', state: 'reconnecting', attempt: failures, delayMs: delay, reason })"), '主进程重连帧仍带 attempt/delayMs');

  // 组件不取数。
  const comp = readFileSync(resolve(here, 'SessionStreamStatus.tsx'), 'utf8');
  assert.ok(!/from '\.\/api'/.test(comp), '状态行不得取数');
  assert.ok(!comp.includes('subscribeEmployeeSessionStream'), '状态行不得自己订阅流');
});

/* ------------------------- ⑪ R79 断流降级与恢复 ------------------------ */

test('⑪ R79：markStreamInterrupted 立即降级到轮询兜底，synced 后复位', () => {
  const live = view.markStreamSynced(view.initialStreamConnectionState());
  assert.equal(merge.shouldPollAfterStreamFailure(live), false, '健康态不应轮询');
  const interrupted = view.markStreamInterrupted(live);
  assert.equal(interrupted.live, false, '断流后 live 必须为 false');
  assert.equal(interrupted.failures, merge.EMPLOYEE_STREAM_FALLBACK_FAILURES, '断流应直接把 failures 拉到阈值');
  assert.equal(merge.shouldPollAfterStreamFailure(interrupted), true, '断流后应立刻回退轮询');
  const restored = view.markStreamSynced(interrupted);
  assert.equal(restored.live, true);
  assert.equal(restored.failures, 0);
  assert.equal(merge.shouldPollAfterStreamFailure(restored), false, '重连 synced 后应停轮询');
});

assert.ok(passed >= 10, `用例数偏少：${passed}`);
console.log(`employee-stream-connection selftest: ${passed} passed`);
