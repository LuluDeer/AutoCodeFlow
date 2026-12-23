/**
 * R33 PERF 自检（desktop-perf-renderer2）：useWorkbenchAttention 角标引用稳定。
 *
 * 真执行 useWorkbenchAttention（最小 hooks 替身）：基线 listSessions + 实时事件，
 * 断言「无变化事件复用同一个 badge / firstNeedSessionId 引用」——React 对同一引用
 * bail out，App 级不再因为每步事件都 set 新对象而整树重渲染；真实变化仍更新计数。
 * 运行：node src/renderer/local-agent/perf-renderer-r33.selftest.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;

function loadTsModule(file, deps = {}) {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`perf-renderer-r33 selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

let checks = 0;
const eq = (actual, expected, msg) => { assert.equal(actual, expected, msg); checks += 1; };
const deepEq = (actual, expected, msg) => { assert.deepEqual(actual, expected, msg); checks += 1; };

const sessions = [
  { id: 'need-approval', status: 'waiting_approval' },
  { id: 'fail-1', status: 'failed' },
  { id: 'fail-2', status: 'failed' },
  { id: 'done', status: 'succeeded' },
];

const previousWindow = globalThis.window;
let emitEvent = () => {};
globalThis.window = {
  electronAPI: {
    listSessions: async () => ({ ok: true, data: sessions }),
    onLocalAgentEvent: (handler) => {
      emitEvent = handler;
      return () => { emitEvent = () => {}; };
    },
  },
};
try {
  const slots = [];
  let cursor = 0;
  let pendingEffects = [];
  const react = {
    useState: (initial) => {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], (next) => {
        slots[index] = typeof next === 'function' ? next(slots[index]) : next;
      }];
    },
    useRef: (initial) => {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { current: initial };
      return slots[index];
    },
    useCallback: (fn) => {
      const index = cursor++;
      if (!(index in slots)) slots[index] = fn;
      return slots[index];
    },
    useEffect: (fn) => { pendingEffects.push(fn); },
  };
  const hookModule = loadTsModule(resolve(root, 'useWorkbenchAttention.ts'), { react });
  let mounted = false;
  const render = () => {
    cursor = 0;
    pendingEffects = [];
    const result = hookModule.useWorkbenchAttention('workbench');
    if (!mounted) {
      mounted = true;
      for (const effect of pendingEffects) effect();
    }
    return result;
  };

  let state = render();
  await new Promise((done) => { setTimeout(done, 20); });
  state = render();
  deepEq(state.badge, { count: 3, failed: true }, 'R33：基线角标 = 1 待审批 + 2 失败');
  eq(state.firstNeedSessionId, 'need-approval', 'R33：角标直达目标 = 首个待处理会话');

  // ① 无变化的实时事件（已解决会话的普通 status 事件）不得换 badge 引用。
  const stableBadge = state.badge;
  const stableFirstNeed = state.firstNeedSessionId;
  emitEvent({ sessionId: 'done', session: { status: 'succeeded' } });
  state = render();
  eq(state.badge, stableBadge, 'R33：无变化事件复用同一 badge 引用（React bail out）');
  eq(state.firstNeedSessionId, stableFirstNeed, 'R33：无变化事件不重设 firstNeedSessionId');

  // ② 真正新增待处理：仍必须换引用并更新计数（不能把更新吞掉）。
  emitEvent({ type: 'error', sessionId: 'fail-3', session: { status: 'failed' } });
  state = render();
  deepEq(state.badge, { count: 4, failed: true }, 'R33：新增失败会话后角标为 4');
  assert.notEqual(state.badge, stableBadge, 'R33：真变化时换新引用');
  checks += 1;
  const afterNewNeed = state.badge;

  // ③ 同一失败会话的重复状态事件：不回退计数，也不换引用。
  emitEvent({ sessionId: 'fail-3', session: { status: 'failed' } });
  state = render();
  deepEq(state.badge, { count: 4, failed: true }, 'R33：重复状态事件不回退计数');
  eq(state.badge, afterNewNeed, 'R33：重复状态事件保持同一引用');

  // ④ markSeen 真清空后归零：语义不变；之后再无事件重渲染仍复用归零后的引用。
  for (const id of ['need-approval', 'fail-1', 'fail-2', 'fail-3']) state.markSeen(id);
  state = render();
  deepEq(state.badge, { count: 0, failed: false }, 'R33：全部已读后角标归零');
  eq(state.firstNeedSessionId, null, 'R33：全部已读后 firstNeedSessionId 归 null');
  const clearedBadge = state.badge;
  state = render();
  eq(state.badge, clearedBadge, 'R33：无事件重渲染不换引用');

  // ⑤ 源接线（防回退）：syncBadge 用函数式 setState 做值相等守卫，而不是每次 new 对象。
  const src = readFileSync(resolve(root, 'useWorkbenchAttention.ts'), 'utf8');
  assert.match(src, /setBadge\(\(prev\) => \(prev\.count === count && prev\.failed === failed \? prev : \{ count, failed \}\)\)/);
  checks += 1;
  assert.match(src, /setFirstNeedSessionId\(\(prev\) => \(prev === firstNeed \? prev : firstNeed\)\)/);
  checks += 1;

  console.log(`R33 attention-ref selftest: ${checks} checks passed`);
} finally {
  if (previousWindow === undefined) delete globalThis.window;
  else globalThis.window = previousWindow;
}
