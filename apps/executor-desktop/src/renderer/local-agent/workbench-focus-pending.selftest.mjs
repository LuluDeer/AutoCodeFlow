/**
 * R24 工作台会话定位补发自检（独立运行，不依赖测试框架）。
 * Run: node src/renderer/local-agent/workbench-focus-pending.selftest.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;

function loadTs(file, deps = {}) {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`unmocked dependency ${spec}`);
  });
  return mod.exports;
}

const events = [];
const pending = loadTs(resolve(root, 'workbench-focus-pending.ts'), {
  './useWorkbenchAttention': {
    WORKBENCH_FOCUS_SESSION_EVENT: 'acf:workbench-focus-session',
  },
});
// 伪装 window.dispatchEvent，验证补发确实发出既有事件名与 detail 形状。
globalThis.window = {
  dispatchEvent(event) {
    events.push({ type: event.type, detail: event.detail });
    return true;
  },
};

assert.equal(pending.normalizeWorkbenchFocusTarget('  s-1  '), 's-1', '裁剪后保留');
assert.equal(pending.normalizeWorkbenchFocusTarget(''), null, '空拒绝');
assert.equal(pending.normalizeWorkbenchFocusTarget('x'.repeat(257)), null, '超长拒绝');
assert.equal(pending.normalizeWorkbenchFocusTarget('/Users/me/app'), '/Users/me/app', '由主进程白名单先行拒绝，缓冲只做形状归一');

pending.resetPendingWorkbenchFocus();
pending.requestWorkbenchFocus('s-cold');
assert.equal(events.length, 0, '入队时不直接 dispatch（冷启动场景）');
assert.equal(pending.drainPendingWorkbenchFocus(), true, '挂载后补发一次');
assert.deepEqual(events, [
  { type: 'acf:workbench-focus-session', detail: { sessionId: 's-cold' } },
], '补发使用既有事件名与 detail 形状');
assert.equal(pending.drainPendingWorkbenchFocus(), false, '单次消费，不重复补发');

pending.requestWorkbenchFocus('s-first');
pending.requestWorkbenchFocus('s-latest');
assert.equal(pending.drainPendingWorkbenchFocus(), true, '最新请求补发一次');
assert.equal(events[1].detail.sessionId, 's-latest', '只保留最新会话，不回退旧会话');

// 源码锚点：App 必须在 switch-tab 后入队并补发；tab-switch 必须保留白名单字段。
const appSrc = readFileSync(resolve(root, '..', 'App.tsx'), 'utf8');
const tabSrc = readFileSync(resolve(root, '..', 'tab-switch.ts'), 'utf8');
assert.ok(appSrc.includes('requestWorkbenchFocus(detail.workbenchSessionId)'), 'App 必须入队 workbenchSessionId');
assert.ok(appSrc.includes('drainPendingWorkbenchFocus()'), 'App 必须在挂载后补发');
assert.ok(tabSrc.includes('workbenchSessionId?: string'), 'tab-switch 白名单必须含 workbenchSessionId');
assert.ok(tabSrc.includes("readDetailString(obj, 'workbenchSessionId')"), 'workbenchSessionId 必须走 ≤256 白名单归一');

console.log('r24 workbench-focus-pending selftest: all assertions passed');
