/**
 * renderer 撤销控件自检：只加载本切片新增的 texts-revert.ts（transpile TS → CJS，
 * 依赖注入 i18n），覆盖桥守卫 / 参数门禁 / 错误码归一 / 双语文案。
 * 运行：node apps/executor-desktop/src/renderer/local-agent/revert-ui.selftest.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
// 仓库根 node_modules 没有 typescript；executor-desktop 本地有。
const ts = require(resolve(here, '../../../node_modules/typescript'));

const loadTsModule = (file, deps = {}) => {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`revert-ui-01：未注入依赖 ${spec}`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
};

const vm = loadTsModule(resolve(here, 'texts-revert.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});

// ① 无 window ⇒ 桥不可用，callRevertFile 不抛错且返回稳定码。
assert.equal(vm.hasRevertBridge(), false, '① 无 window 时桥不可用');
const noBridge = await vm.callRevertFile({ sessionId: 's1', seq: 3 });
assert.deepEqual(noBridge, { ok: false, reason: 'bridge_unavailable' }, '① 无桥稳定码');

// ② 有 window 但方法缺失 / 非函数 ⇒ 禁用。
globalThis.window = { electronAPI: {} };
assert.equal(vm.hasRevertBridge(), false, '② 方法缺失时禁用');
assert.equal(vm.getRevertBridge() === null, false, '② electronAPI 对象仍可见');
globalThis.window = { electronAPI: { revertFile: 42 } };
assert.equal(vm.hasRevertBridge(), false, '② 非函数时禁用');

// ③ 正常桥：ok:true 透传；ok:false 错误码透传；未知码收敛 invalid_input。
let lastInput = null;
globalThis.window = {
  electronAPI: {
    revertFile: async (input) => { lastInput = input; return { ok: true }; },
  },
};
assert.equal(vm.hasRevertBridge(), true, '③ 桥就绪');
assert.deepEqual(await vm.callRevertFile({ sessionId: 's1', seq: 7 }), { ok: true }, '③ ok 透传');
assert.deepEqual(lastInput, { sessionId: 's1', seq: 7 }, '③ 只传定位符，不传 before/after');

globalThis.window = {
  electronAPI: { revertFile: async () => ({ ok: false, error: 'changed_since_diff' }) },
};
assert.deepEqual(
  await vm.callRevertFile({ sessionId: 's1', seq: 7 }),
  { ok: false, reason: 'changed_since_diff' },
  '③ 具体原因码透传',
);
globalThis.window = {
  electronAPI: { revertFile: async () => ({ ok: false, error: 'weird_code' }) },
};
assert.deepEqual(
  await vm.callRevertFile({ sessionId: 's1', seq: 7 }),
  { ok: false, reason: 'invalid_input' },
  '③ 未知码收敛 invalid_input',
);

// ④ 参数门禁：空 sessionId / 非法 seq 不发起 IPC。
let calls = 0;
globalThis.window = {
  electronAPI: { revertFile: async () => { calls += 1; return { ok: true }; } },
};
assert.deepEqual(
  await vm.callRevertFile({ sessionId: '', seq: 1 }),
  { ok: false, reason: 'invalid_input' },
  '④ 空 sessionId',
);
assert.deepEqual(
  await vm.callRevertFile({ sessionId: 's1', seq: 0 }),
  { ok: false, reason: 'invalid_input' },
  '④ 非法 seq',
);
assert.equal(calls, 0, '④ 非法参数不得发起 IPC');

// ⑤ IPC throw ⇒ bridge_unavailable（不吞成成功）。
globalThis.window = {
  electronAPI: { revertFile: async () => { throw new Error('boom'); } },
};
assert.deepEqual(
  await vm.callRevertFile({ sessionId: 's1', seq: 1 }),
  { ok: false, reason: 'bridge_unavailable' },
  '⑤ throw 收敛',
);

// ⑥ 文案：zh/en 与失败原因可见。
assert.equal(vm.tRevert('revert.button'), '撤销这次改动', '⑥ 中文按钮');
assert.equal(vm.tRevert('revert.summary.seq', 4, 'a.txt'), '第 4 步 · a.txt', '⑥ 插值');
assert.match(vm.revertErrorText('changed_since_diff'), /文件在 diff 之后已被改动/, '⑥ 具体失败原因');
assert.match(vm.revertErrorText('path_outside_workspace'), /越界/, '⑥ 越界原因');
assert.match(vm.revertErrorText('bridge_unavailable', 'en'), /Bridge unavailable/, '⑥ 英文文案');
assert.match(vm.revertErrorText('unknown_code'), /参数不合法/, '⑥ 未知码不吞成成功');

delete globalThis.window;
console.log('revert-ui.selftest ok');
