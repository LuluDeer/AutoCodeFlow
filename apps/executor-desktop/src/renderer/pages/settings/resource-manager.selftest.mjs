#!/usr/bin/env node
/**
 * R33 资源管理作用域韧性自检（裸 Node，无 DOM）。
 *
 * 覆盖审计 audit-ux-i18n #4/#6：
 *  ① scope 切换清掉 A 的编辑草稿 / 删除确认 / 提示，不把 A 的草稿写进 B；
 *  ② 在途列表 / 保存 / 删除响应按 scope + 序号作废，A 的迟到响应不覆盖 B；
 *  ③ 保存 / 删除失败是 error（role=alert + 危险 tone + 可重试），不再是成功绿 status；
 *  ④ 成功仍是 role=status 绿色，且不带重试按钮。
 * R37 D2：⑤ list 失败时不得同时渲染「暂无配置」空态与新增入口（假空态）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const here = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;
const React = (await import('react')).default ?? (await import('react'));
const { renderToStaticMarkup } = await import('react-dom/server');
const { createUiStub, createLucideStub } = await import('../../local-agent/selftest-ui-stub.mjs');

// ResourceSection.tsx 没有默认 React 导入（走 automatic runtime）；经典 JSX 转译需要全局 React。
globalThis.React = React;

let checks = 0;
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
const tick = () => new Promise((done) => setImmediate(done));

function loadTs(rel, deps = {}) {
  const file = resolve(here, rel);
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
    throw new Error(`resource-manager selftest: ${rel} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

// ── 带依赖缓存的 hooks 替身：setState 后由测试手动重渲染 ──────────────────
function makeRunner() {
  const state = new Map();
  const memo = new Map();
  const effects = new Map();
  const cleanups = new Map();
  let cursor = 0;
  let pending = [];
  const changed = (prev, next) => !prev || !Array.isArray(next)
    || next.length !== prev.length
    || next.some((value, i) => !Object.is(value, prev[i]));
  const hooks = {
    useState(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, typeof init === 'function' ? init() : init);
      return [state.get(i), (v) => { state.set(i, typeof v === 'function' ? v(state.get(i)) : v); }];
    },
    useRef(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, { current: init });
      return state.get(i);
    },
    useMemo(fn, deps) {
      const i = cursor++;
      const prev = memo.get(i);
      if (!prev || changed(prev.deps, deps)) memo.set(i, { deps, value: fn() });
      return memo.get(i).value;
    },
    useCallback(fn, deps) {
      const i = cursor++;
      const prev = memo.get(i);
      if (!prev || changed(prev.deps, deps)) memo.set(i, { deps, value: fn });
      return memo.get(i).value;
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const prev = effects.get(i);
      if (!changed(prev?.deps, deps)) return;
      effects.set(i, { deps });
      pending.push({ i, fn });
    },
  };
  return {
    hooks,
    render(fn) { cursor = 0; return fn(); },
    flush() {
      const list = pending.splice(0);
      for (const { i, fn } of list) {
        const off = cleanups.get(i);
        if (typeof off === 'function') off();
        const next = fn();
        cleanups.set(i, typeof next === 'function' ? next : null);
      }
    },
    unmount() {
      for (const off of cleanups.values()) if (typeof off === 'function') off();
      cleanups.clear();
    },
  };
}

const extModel = loadTs('extension-model.ts');
const t = (key) => key;

// ── 桥替身：每个用例替换 handlers，记录调用参数 ─────────────────────────────
let handlers = {};
let bridgeCalls = [];
const bridge = {
  NEWER_CLIENT: 'NEWER_CLIENT',
  bridgeFunction(name) { return typeof handlers[name] === 'function' ? handlers[name] : null; },
  isBridgeReady(names) { return names.every((name) => typeof handlers[name] === 'function'); },
  async callBridge(name, args = []) {
    bridgeCalls.push({ name, args });
    const fn = handlers[name];
    if (typeof fn !== 'function') return { ok: false, error: 'NEWER_CLIENT' };
    try {
      const raw = await fn(...args);
      if (raw && raw.ok === false) return { ok: false, error: String(raw.error ?? 'bridge_error') };
      if (raw && raw.ok === true) return { ok: true, data: raw.data };
      return { ok: true, data: raw };
    } catch (err) {
      return { ok: false, error: String(err?.message ?? err) };
    }
  },
};

let runner = null;
const reactStub = {
  __esModule: true,
  default: React,
  createElement: React.createElement,
  Fragment: React.Fragment,
  useState: (...args) => runner.hooks.useState(...args),
  useRef: (...args) => runner.hooks.useRef(...args),
  useMemo: (...args) => runner.hooks.useMemo(...args),
  useCallback: (...args) => runner.hooks.useCallback(...args),
  useEffect: (...args) => runner.hooks.useEffect(...args),
};

const mod = loadTs('use-resource-manager.ts', {
  react: reactStub,
  './bridge': bridge,
  './extension-model': extModel,
});

const scopeA = { id: 'ws-a', label: 'A', kind: 'workspace' };
const scopeB = { id: 'ws-b', label: 'B', kind: 'workspace' };
const scopeC = { id: 'ws-c', label: 'C', kind: 'workspace' };

function mount(scope = scopeA) {
  const current = makeRunner();
  runner = current;
  const render = (nextScope = scope) => current.render(() => mod.useResourceManager('mcp', nextScope, t));
  render();
  current.flush();
  return { runner: current, render, flush: () => current.flush() };
}

function item(id, name = id) {
  return { id, name, enabled: true, status: 'active', raw: { id, name } };
}

// ① scope 切换：A 的编辑草稿 / 删除确认 / 提示必须清空，列表按新 scope 重取。
{
  handlers = {
    listMcpServers: async (scopeId) => ({ ok: true, data: [item(`mcp-${scopeId}`)] }),
    saveMcpServer: async () => ({ ok: true }),
    deleteMcpServer: async () => ({ ok: true }),
  };
  bridgeCalls = [];
  const { render, flush } = mount(scopeA);
  await tick(); await tick();
  let manager = render();
  eq(manager.items.map((entry) => entry.id), ['mcp-ws-a'], 'A 作用域列表就绪');

  manager.openEdit(manager.items[0]);
  manager.setDraft({ name: 'draft-A', description: 'desc-A', config: '{"a":1}' });
  manager.setConfirmId('mcp-ws-a');
  manager = render();
  eq(manager.editing?.id, 'mcp-ws-a', 'A 编辑态已建立');
  eq(manager.draft.name, 'draft-A', 'A 草稿已写入');

  manager = render(scopeB);
  flush();
  manager = render(scopeB);
  eq(manager.editing, null, 'scope 切换清空编辑对象');
  eq(manager.adding, false, 'scope 切换关闭新增态');
  eq(manager.draft, { name: '', description: '', config: '' }, 'scope 切换清空 A 草稿');
  eq(manager.confirmId, null, 'scope 切换清空删除确认');
  eq(manager.notice, null, 'scope 切换清空提示');
  eq(bridgeCalls.filter((call) => call.name === 'listMcpServers').at(-1).args[0], 'ws-b', '列表按 B scope 重取');
  await tick(); await tick();
  manager = render(scopeB);
  eq(manager.items.map((entry) => entry.id), ['mcp-ws-b'], 'B 作用域拿到自己的列表');
}

// ② 在途列表：A 的迟到响应不得覆盖已切到的 B。
{
  let resolveA;
  handlers = {
    listMcpServers: (scopeId) => (scopeId === 'ws-a'
      ? new Promise((done) => { resolveA = done; })
      : Promise.resolve({ ok: true, data: [item('mcp-b')] })),
  };
  bridgeCalls = [];
  const { render, flush } = mount(scopeA);
  // A 的列表仍在途即切到 B。
  const managerB = render(scopeB);
  flush();
  await tick(); await tick();
  eq(render(scopeB).items.map((entry) => entry.id), ['mcp-b'], 'B 先返回并生效');
  resolveA({ ok: true, data: [item('mcp-a-late')] });
  await tick(); await tick();
  eq(render(scopeB).items.map((entry) => entry.id), ['mcp-b'], 'A 的迟到列表响应被序号作废');
  ok(managerB !== null, 'B 渲染不崩');
}

// ③ 保存中切换 scope：A 的成功响应不能写进 B，也不弹成功提示。
{
  let resolveSave;
  handlers = {
    listMcpServers: async (scopeId) => ({ ok: true, data: [item(`mcp-${scopeId}`)] }),
    saveMcpServer: () => new Promise((done) => { resolveSave = done; }),
  };
  bridgeCalls = [];
  const { render, flush } = mount(scopeA);
  await tick(); await tick();
  let manager = render();
  manager.openAdd();
  manager.setDraft({ name: 'only-a', description: '', config: '' });
  const saving = manager.saveDraft();
  manager = render(scopeB);
  flush();
  await tick(); await tick();
  resolveSave({ ok: true });
  await saving; await tick(); await tick();
  manager = render(scopeB);
  eq(manager.notice, null, 'A 的保存结果不写进 B 的提示');
  eq(manager.editing, null, 'B 不继承 A 的编辑表单');
  eq(manager.adding, false, 'B 不继承 A 的新增表单');
  eq(manager.draft, { name: '', description: '', config: '' }, 'B 不继承 A 的草稿');
  eq(manager.items.map((entry) => entry.id), ['mcp-ws-b'], 'B 列表未被 A 的 reload 覆盖');
}

// ④ 保存失败：error 提示 + retry，且保留草稿与表单；重试成功转 ok。
{
  handlers = {
    listMcpServers: async () => ({ ok: true, data: [item('mcp-ws-a')] }),
    saveMcpServer: async () => ({ ok: false, error: 'disk full' }),
  };
  bridgeCalls = [];
  const { render } = mount(scopeA);
  await tick(); await tick();
  let manager = render();
  manager.openAdd();
  manager = render();
  ok(manager.adding === true && manager.editing === null, '新增态可打开表单（不依赖 editing）');
  manager.setDraft({ name: 'new-mcp', description: '', config: '' });
  await manager.saveDraft();
  await tick(); await tick();
  manager = render();
  eq(manager.notice?.kind, 'error', '保存失败是 error tone');
  eq(manager.notice?.text, 'settings.ext.failed', '保存失败走失败文案');
  eq(typeof manager.notice?.retry, 'function', '保存失败保留重试入口');
  ok(manager.adding === true, '保存失败不清掉新增表单');
  eq(manager.draft.name, 'new-mcp', '保存失败保留草稿，可直接重试');

  // 失败后用户继续改草稿，「重试」必须提交最新草稿而不是失败时那一版。
  manager.setDraft({ ...manager.draft, name: 'renamed-after-failure' });
  manager = render();
  let retriedPayload = null;
  handlers.saveMcpServer = async (payload) => { retriedPayload = payload; return { ok: true }; };
  manager.notice.retry();
  await tick(); await tick();
  manager = render();
  eq(retriedPayload?.name, 'renamed-after-failure', '重试提交当前最新草稿');
  eq(manager.notice?.kind, 'ok', '重试成功后转成功提示');
  eq(manager.notice?.text, 'settings.ext.saved', '重试成功走已保存文案');
  eq(manager.adding, false, '保存成功后关闭新增表单');
}

// ⑤ 删除失败：确认条保留 + error 提示 + retry；成功才关闭确认条。
{
  handlers = {
    listMcpServers: async () => ({ ok: true, data: [item('mcp-ws-a'), item('mcp-ws-b')] }),
    deleteMcpServer: async () => ({ ok: false, error: 'locked' }),
  };
  bridgeCalls = [];
  const { render } = mount(scopeA);
  await tick(); await tick();
  let manager = render();
  manager.setConfirmId('mcp-ws-a');
  await manager.remove(manager.items[0]);
  await tick(); await tick();
  manager = render();
  eq(manager.notice?.kind, 'error', '删除失败是 error tone');
  eq(manager.confirmId, 'mcp-ws-a', '删除失败保留确认条，便于原地重试');
  eq(typeof manager.notice?.retry, 'function', '删除失败保留重试入口');

  handlers.deleteMcpServer = async () => ({ ok: true });
  manager.notice.retry();
  await tick(); await tick();
  manager = render();
  eq(manager.notice?.kind, 'ok', '删除重试成功转成功提示');
  eq(manager.confirmId, null, '删除成功才关闭确认条');
}

// ⑥ ResourceSection 渲染：失败 role=alert + 危险 tone + 重试；成功 role=status 绿色。
{
  const ui = createUiStub(React.createElement);
  let fakeManager = null;
  const resourceManagerStub = {
    RESOURCE_METHODS: {
      mcp: { list: 'listMcpServers', save: 'saveMcpServer', delete: 'deleteMcpServer' },
      plugins: { list: 'listPlugins', enable: 'setPluginEnabled' },
      skills: { list: 'listSkills', save: 'saveSkill', delete: 'deleteSkill' },
      commands: { list: 'listCommands', save: 'saveCommand', delete: 'deleteCommand' },
      hooks: { list: 'listHooks', save: 'saveHook', delete: 'deleteHook' },
      remote: { list: 'listSettingsTargets' },
    },
    useResourceManager: () => fakeManager,
  };
  const section = loadTs('ResourceSection.tsx', {
    react: { __esModule: true, default: React, ...React },
    'lucide-react': createLucideStub(React.createElement),
    '../../ui': ui,
    './use-resource-manager': resourceManagerStub,
    './extension-model': {},
    './ResourceForm': {
      __esModule: true,
      default: (props) => React.createElement('form', { 'data-testid': 'resource-form-stub', 'data-editing': String(props.editing) }),
    },
    './ResourceRow': { __esModule: true, default: () => null },
    './settings-density': {
      SettingsContextSummary: () => null,
      buildExtensionSummaryRows: () => [],
    },
    './settings-density-texts': { createSettingsDensityTexts: () => (key) => key },
  }).default;
  const baseManager = {
    items: [item('mcp-ws-a')], loading: false, error: null, notice: null, busy: null,
    editing: null, adding: false, draft: { name: '', description: '', config: '' }, confirmId: null,
    canAdd: true, canDelete: true, canToggle: true, readOnly: false,
    openAdd() {}, openEdit() {}, setDraft() {}, saveDraft: async () => {}, remove: async () => {},
    toggle: async () => {}, trust() {}, needsTrust: () => false, reload: async () => {},
    closeForm() {}, clearNotice() {}, setConfirmId() {},
  };
  const renderSection = (notice, overrides = {}) => {
    fakeManager = { ...baseManager, notice, ...overrides };
    return renderToStaticMarkup(React.createElement(section, {
      kind: 'mcp', scope: scopeA, t, locale: 'zh',
    }));
  };
  const adding = renderSection(null, { adding: true });
  ok(adding.includes('resource-form-stub'), '新增态（editing=null）也渲染表单');
  ok(adding.includes('data-editing="false"'), '新增态把 editing 透传为 false');
  const editing = renderSection(null, { editing: item('mcp-ws-a') });
  ok(editing.includes('resource-form-stub') && editing.includes('data-editing="true"'), '编辑态渲染表单并透传 editing=true');
  const failed = renderSection({
    kind: 'error', text: '保存失败', retry: () => {},
  });
  ok(failed.includes('role="alert"'), '失败提示 role=alert');
  ok(failed.includes('data-tone="error"'), '失败提示 data-tone=error');
  ok(failed.includes('settings-ext-notice-retry'), '失败提示带重试按钮');
  ok(failed.includes('border-danger/25') && failed.includes('text-danger'), '失败提示用危险色，不沿用成功绿');
  ok(!failed.includes('bg-success-soft/50'), '失败提示不出现成功底色');

  const succeeded = renderSection({ kind: 'ok', text: '已保存' });
  ok(succeeded.includes('role="status"'), '成功提示 role=status');
  ok(succeeded.includes('data-tone="ok"'), '成功提示 data-tone=ok');
  ok(succeeded.includes('bg-success-soft/50'), '成功提示仍是成功绿');
  ok(!succeeded.includes('settings-ext-notice-retry'), '成功提示不带重试按钮');

  const warned = renderSection({ kind: 'warn', text: '需先信任' });
  ok(warned.includes('data-tone="warn"') && warned.includes('text-warning'), '警示提示走 warning tone');

  const none = renderSection(null);
  ok(!none.includes('settings-ext-notice'), '无提示时不渲染提示条');

  // R37 D2：错误态只保留错误条与重试；假空态（含新增按钮）一律不渲染。
  const listFailed = renderSection(null, { items: [], error: 'settings.ext.failed', canAdd: true });
  ok(listFailed.includes('role="alert"'), 'list 失败渲染红色错误条');
  ok(listFailed.includes('settings.ext.retry'), '错误条保留重试入口');
  ok(!listFailed.includes('settings.ext.empty'), 'list 失败不得显示「暂无配置」空态');
  ok(!listFailed.includes('settings.ext.add'), 'list 失败不得显示新增按钮（工具栏与空态均无）');
  const trulyEmpty = renderSection(null, { items: [], error: null, canAdd: true });
  ok(trulyEmpty.includes('settings.ext.empty') && trulyEmpty.includes('settings.ext.add'),
    '正向对照：真空态仍显示空态文案与新增按钮');
  ok(!trulyEmpty.includes('role="alert"'), '正向对照：真空态不显示错误条');
}

// ⑦ R37 D2：真实 hook 的 list 失败态 → error 非空、items 为空、reload 成功后恢复。
{
  handlers = {
    listMcpServers: async () => ({ ok: false, error: 'settings_unavailable' }),
    saveMcpServer: async () => ({ ok: true }),
    deleteMcpServer: async () => ({ ok: true }),
  };
  const { render } = mount(scopeA);
  await tick(); await tick();
  let manager = render();
  eq(manager.error, 'settings.ext.failed', 'list 失败设 error 文案');
  eq(manager.items.length, 0, 'list 失败 items 为空');
  eq(manager.loading, false, 'list 失败 loading 归零');
  eq(manager.canAdd, true, 'bridge 仍在，canAdd 仍为真（由渲染层按 error 隐藏入口）');

  handlers.listMcpServers = async () => ({ ok: true, data: [item('mcp-recovered')] });
  await manager.reload();
  await tick();
  manager = render();
  eq(manager.error, null, '重试成功后清掉 error');
  eq(manager.items.map((entry) => entry.id), ['mcp-recovered'], '重试成功后恢复列表');
}

console.log(`RESOURCE MANAGER SELFTEST: ${checks} checks passed`);
