/**
 * R27：会话思考档位自检。
 *
 * 真跑：ComposerToolbar 的档位选择器/禁用态、preload 的会话投影与桥参数、api.ts 的真实桥调用；
 * 静态：主进程/服务/控制器/Composer/ConversationPane 的接线锚点。
 * 边界：不启动 Electron，不伪造 IPC 主进程；主进程语义由 provider/service/session-store selftest 覆盖。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createLucideStub, createUiStub } from '../selftest-ui-stub.mjs';

const here = resolve(import.meta.dirname);
const localAgentRoot = resolve(here, '..');
const appRoot = resolve(here, '../../../..');
const ts = (await import('typescript')).default;

let checks = 0;
function ok(cond, msg) { assert.ok(cond, msg); checks += 1; }
function eq(actual, expected, msg) { assert.equal(actual, expected, msg); checks += 1; }
function deepEq(actual, expected, msg) { assert.deepEqual(actual, expected, msg); checks += 1; }

function loadTsModule(file, deps = {}, sourceOverride) {
  const source = sourceOverride ?? readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  const createElement = deps.react?.createElement
    ?? ((type, props, ...children) => ({ type: String(type), props: props || {}, children }));
  const lucide = createLucideStub(createElement);
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    if (spec === 'lucide-react') return lucide;
    throw new Error(`thought-level selftest: 未注入依赖 ${spec}`);
  });
  return mod.exports;
}

function createElement(type, props, ...children) {
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
  };
}
function walk(node, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out;
  out.push(node);
  (node.children || []).forEach((child) => walk(child, out));
  return out;
}
const byTestId = (tree, id) => walk(tree).filter((node) => node.props?.['data-testid'] === id);

function makeReactStub() {
  const react = {
    __esModule: true,
    createElement,
    Fragment: Symbol.for('thought-level.Fragment'),
    useState(init) { return [typeof init === 'function' ? init() : init, () => undefined]; },
    useRef(value) { return { current: value }; },
    useEffect() {},
    useMemo(factory) { return factory(); },
    useCallback(fn) { return fn; },
  };
  react.default = react;
  return react;
}

// ── ① ComposerToolbar：档位选择器、禁用态、现有 testid 不漂移 ─────────────
const react = makeReactStub();
const ComposerToolbar = loadTsModule(resolve(localAgentRoot, 'components/ComposerToolbar.tsx'), {
  react,
  '../../ui': createUiStub(createElement),
  '../texts': { lt: (key) => key },
  '../composer': {
    tComposer: (key) => key,
    contextUsageOf: () => ({ tone: 'ok', text: '0', title: 'context' }),
  },
  '../composer/action-state': { composerActionDisabled: () => false },
  '../composer/PermissionMenu': { PermissionMenu: () => null },
}).ComposerToolbar;
const baseProps = {
  fileTriggerSlot: null,
  models: [{ id: 'p1', label: 'Local', model: 'm' }],
  model: 'p1',
  relayReady: false,
  onModelChange: () => undefined,
  thoughtLevel: 'high',
  onThoughtLevelChange: () => undefined,
  hasUsage: false,
  usageText: '—',
  usageUnit: '',
  usageTitle: 'usage',
  active: false,
  busy: false,
  canCancel: false,
  sendDisabled: false,
  onSend: () => undefined,
  onCancel: () => undefined,
};
let tree = ComposerToolbar(baseProps);
let thoughtSelect = byTestId(tree, 'wb-thought-level');
eq(thoughtSelect.length, 1, 'Composer 必须渲染一个 wb-thought-level');
eq(thoughtSelect[0].props.value, 'high', '当前会话档位必须显示');
eq(thoughtSelect[0].props.disabled, false, '本地模型可编辑');
const optionValues = walk(thoughtSelect[0]).filter((node) => node.type === 'option').map((node) => node.props.value);
for (const value of ['', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']) {
  ok(optionValues.includes(value), `档位选项必须包含 ${JSON.stringify(value)}`);
}
for (const id of ['wb-model-select', 'wb-header-usage', 'wb-send']) {
  eq(byTestId(tree, id).length, 1, `既有 ${id} 必须保留`);
}
let changed;
tree = ComposerToolbar({ ...baseProps, onThoughtLevelChange: (level) => { changed = level; } });
thoughtSelect = byTestId(tree, 'wb-thought-level')[0];
thoughtSelect.props.onChange({ target: { value: 'low' } });
eq(changed, 'low', '切换档位必须回调真实值');
thoughtSelect.props.onChange({ target: { value: '' } });
eq(changed, undefined, '空值表示清除覆盖');
tree = ComposerToolbar({ ...baseProps, thoughtLevel: 'turbo' });
thoughtSelect = byTestId(tree, 'wb-thought-level')[0];
eq(walk(thoughtSelect).some((node) => node.type === 'option' && node.props.value === 'turbo'), true,
  '自定义当前值必须出现在选项中');
tree = ComposerToolbar({ ...baseProps, thoughtLevelDisabled: true, thoughtLevelTitle: 'relay-disabled' });
thoughtSelect = byTestId(tree, 'wb-thought-level')[0];
eq(thoughtSelect.props.disabled, true, 'relay 模型必须禁用档位选择器');
eq(thoughtSelect.props.title, 'relay-disabled', '禁用态必须解释原因');

// ── ② preload：会话投影消毒 + 真实桥 channel/参数 ─────────────────────────
const session = {
  id: 's1', title: '会话', goal: '目标', workspaceRoot: '/tmp/w', status: 'idle',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  model: 'p1', steps: [], approvals: [],
};
const exposed = {};
const ipcCalls = [];
const electronMock = {
  contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api; } },
  ipcRenderer: {
    sendSync: () => null,
    on: () => () => undefined,
    invoke: async (channel, payload) => {
      ipcCalls.push({ channel, payload });
      return { ok: true, data: { ...session, thoughtLevel: payload.thoughtLevel || undefined } };
    },
  },
};
const preloadFile = resolve(appRoot, 'src/preload/index.ts');
const preload = loadTsModule(preloadFile, {
  electron: electronMock,
  './bridge-args': loadTsModule(resolve(appRoot, 'src/preload/bridge-args.ts')),
  './local-app-control-view': loadTsModule(resolve(appRoot, 'src/preload/local-app-control-view.ts')),
  '../main/switch-tab-buffer': loadTsModule(resolve(appRoot, 'src/main/switch-tab-buffer.ts')),
}, `${readFileSync(preloadFile, 'utf8')}\nexport { projectLocalSessionSummary };`);
for (const [raw, expected, label] of [
  ['high', 'high', '合法档位'],
  [' off ', 'off', "'off' 合法且去空白"],
  ['bad value!', undefined, '脏值丢弃'],
  ['x'.repeat(33), undefined, '超长丢弃'],
  [42, undefined, '非字符串丢弃'],
]) {
  const projected = preload.projectLocalSessionSummary({ ...session, thoughtLevel: raw });
  eq(projected?.thoughtLevel, expected, `preload 投影：${label}`);
}
const bridge = exposed.electronAPI;
ok(bridge && typeof bridge.setSessionThoughtLevel === 'function', 'preload 必须暴露 setSessionThoughtLevel');
let bridgeResult = await bridge.setSessionThoughtLevel('s1', 'high');
eq(bridgeResult.ok, true);
deepEq(ipcCalls[0], {
  channel: 'localAgent:setSessionThoughtLevel',
  payload: { id: 's1', thoughtLevel: 'high' },
}, '桥必须只传 id + 有界档位');
eq(bridgeResult.data.thoughtLevel, 'high');
await bridge.setSessionThoughtLevel('s1');
deepEq(ipcCalls[1], {
  channel: 'localAgent:setSessionThoughtLevel',
  payload: { id: 's1', thoughtLevel: '' },
}, '缺省档位以空串表示清除覆盖');
const beforeInvalid = ipcCalls.length;
const overlong = await bridge.setSessionThoughtLevel('s1', 'x'.repeat(33));
eq(overlong.ok, false, '超长档位必须拒绝而不是折成空串');
eq(overlong.error, 'invalid_input');
const nonString = await bridge.setSessionThoughtLevel('s1', 42);
eq(nonString.ok, false, '非字符串档位必须拒绝');
eq(ipcCalls.length, beforeInvalid, '非法档位不得发起 IPC（fail-closed）');

// ── ③ renderer api：真实桥调用、非法值/缺桥/失败均不伪造成功 ───────────────
const apiCalls = [];
globalThis.electronAPI = {
  setSessionThoughtLevel: async (id, level) => {
    apiCalls.push([id, level]);
    return { ok: true, data: { ...session, thoughtLevel: level || undefined } };
  },
};
const apiView = {
  bridgeHasMethod: (target, name) => Boolean(target && typeof target[name] === 'function'),
  decisionOptions: () => ({}),
  expectArray: (value, message) => {
    if (!Array.isArray(value)) throw new Error(message);
    return value;
  },
  normalizeEnvelope: (raw, fallback) => {
    if (!raw || typeof raw !== 'object' || raw.ok !== true) throw new Error(raw?.error || fallback);
    return raw;
  },
  relayConfigReady: () => false,
  normalizeWorkspaceFiles: (value) => (Array.isArray(value) ? value : []),
  readEnvelopeData: (raw, fallback) => {
    if (!raw || typeof raw !== 'object' || !('data' in raw)) throw new Error(fallback);
    return raw.data;
  },
  readLocalAgentEvent: () => null,
};
const api = loadTsModule(resolve(localAgentRoot, 'api.ts'), {
  '../ipc-error': { ipcErrorMessage: (err) => (err instanceof Error ? err.message : String(err)) },
  './view-model': apiView,
  './workspace-dir-api': {},
});
const updated = await api.setSessionThoughtLevel('s1', 'high');
eq(updated.thoughtLevel, 'high');
deepEq(apiCalls[0], ['s1', 'high'], 'api 必须把档位原样交给桥');
await api.setSessionThoughtLevel('s1');
deepEq(apiCalls[1], ['s1', ''], 'api 缺省档位发空串清除覆盖');
await assert.rejects(api.setSessionThoughtLevel('s1', 'bad value!'), /无效的思考档位/);
globalThis.electronAPI = {};
await assert.rejects(api.setSessionThoughtLevel('s1', 'high'), /setSessionThoughtLevel 缺失/);
globalThis.electronAPI = {
  setSessionThoughtLevel: async () => ({ ok: false, error: '主进程拒绝' }),
};
await assert.rejects(api.setSessionThoughtLevel('s1', 'high'), /主进程拒绝/);

// ── ④ texts：zh/en 成对 ──────────────────────────────────────────────────
const composerTexts = loadTsModule(resolve(localAgentRoot, 'composer/texts.ts'), {
  '../../i18n': { resolveRendererLocale: () => 'zh' },
});
deepEq(composerTexts.COMPOSER_ZH_KEYS, composerTexts.COMPOSER_EN_KEYS, 'Composer 文案 zh/en 键集合必须相等');
for (const key of [
  'composer.thought.label', 'composer.thought.title', 'composer.thought.relayDisabled',
  'composer.thought.default', 'composer.thought.off',
]) {
  ok(composerTexts.COMPOSER_ZH_KEYS.includes(key), `zh 必须包含 ${key}`);
  ok(composerTexts.COMPOSER_EN_KEYS.includes(key), `en 必须包含 ${key}`);
}

// ── ⑤ 源码接线锚点 ───────────────────────────────────────────────────────
const sources = {
  store: readFileSync(resolve(appRoot, 'src/main/local-agent/session-store.ts'), 'utf8'),
  service: readFileSync(resolve(appRoot, 'src/main/local-agent/service.ts'), 'utf8'),
  ipc: readFileSync(resolve(appRoot, 'src/main/local-agent/ipc.ts'), 'utf8'),
  preload: readFileSync(preloadFile, 'utf8'),
  controller: readFileSync(resolve(localAgentRoot, 'components/useLocalWorkbenchController.ts'), 'utf8'),
  pane: readFileSync(resolve(localAgentRoot, 'components/ConversationPane.tsx'), 'utf8'),
  composer: readFileSync(resolve(localAgentRoot, 'components/ComposerToolbar.tsx'), 'utf8'),
  e2e: readFileSync(resolve(appRoot, 'e2e/desktop-smoke.spec.js'), 'utf8'),
};
for (const [label, source, anchors] of [
  ['session-store', sources.store, ['cleanProviderEffort(raw.thoughtLevel)', 'async setThoughtLevel(']],
  ['service', sources.service, [
    'async setSessionThoughtLevel(', 'reasoningEffortOverride', 'this.llmFor(saved.model, saved.thoughtLevel)',
    'return this.relayFactory(model)',
  ]],
  ['ipc', sources.ipc, ["localAgent:setSessionThoughtLevel", 'raw.length > 32', 'localAgentService.setSessionThoughtLevel']],
  ['preload', sources.preload, ['localAgent:setSessionThoughtLevel', 'projectThoughtLevel', 'setSessionThoughtLevel:']],
  ['api', readFileSync(resolve(localAgentRoot, 'api.ts'), 'utf8'), ['setSessionThoughtLevel', "SESSION_THOUGHT_LEVEL_RE"]],
  ['controller', sources.controller, [
    'getThoughtLevelBridge', 'api.setSessionThoughtLevel', "fail('中继模型不支持思考档位'",
    'fail(', 'thoughtLevelRelay',
  ]],
  ['pane', sources.pane, ['getThoughtLevelBridge', 'onThoughtLevelChange']],
  ['composer', sources.composer, ['data-testid="wb-thought-level"', "'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'"]],
  ['e2e', sources.e2e, ['setSessionThoughtLevel']],
  ['electron-api', readFileSync(resolve(appRoot, 'src/renderer/electron-api.d.ts'), 'utf8'),
    ['setSessionThoughtLevel:', 'thoughtLevel?: string;']],
]) {
  for (const anchor of anchors) ok(source.includes(anchor), `${label} 必须接线锚点：${anchor}`);
}

console.log(`thought-level selftest: ${checks} 项断言通过`);
