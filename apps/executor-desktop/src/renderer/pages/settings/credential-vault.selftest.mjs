#!/usr/bin/env node
/**
 * R81-V2 凭据保险库只读诊断自检（不跑 vite/tsc/e2e）。
 *
 * 覆盖：
 *  ① 只读通道齐全性（缺任一 → 不可用降级）与只读白名单；
 *  ② 信封归一 / 状态·凭据·目标壁·使用投影的容错（非法形状 → null，不伪造数据）；
 *  ③ 状态语气、需关注集合、原因映射与时间格式；
 *  ④ 文案 zh/en 键集逐项一致，11 个状态 + unknown 都有词条；
 *  ⑤ 源码护栏：不得出现交付/写入类通道调用；
 *  ⑥ 注入最小 React 替身后真渲染：概览/凭据/目标壁、uncertain/blocked 原因上屏、
 *     ok:false 信封 → 错误可见并可重试、非法 useId 不发请求、桥缺失/不全 → 降级不崩。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { createUiStub, createLucideStub } from '../../local-agent/selftest-ui-stub.mjs';

const here = resolve(import.meta.dirname);
const read = (rel) => readFileSync(resolve(here, rel), 'utf8');

let checks = 0;
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };

// ── 最小 React 替身（同 rewind-ui.selftest：createElement + useState 槽位）──
let slots = [];
let cursor = 0;
function createElement(type, props, ...children) {
  return {
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
  };
}
const react = {
  __esModule: true,
  createElement,
  Fragment: Symbol.for('credential-vault.Fragment'),
  memo: (fn) => fn,
  useState(init) {
    const i = cursor++;
    if (!(i in slots)) slots[i] = init;
    return [slots[i], (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }];
  },
  useRef(value) { const i = cursor++; if (!(i in slots)) slots[i] = { current: value }; return slots[i]; },
  useEffect() {},
  useMemo(fn) { return fn(); },
  useCallback(fn) { return fn; },
};
react.default = react;
const beginRender = () => { cursor = 0; };
const resetHooks = () => { slots = []; cursor = 0; };
const render = (Comp, props) => { beginRender(); return Comp(props); };

function loadTs(rel, deps) {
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
    throw new Error(`credential-vault selftest: ${rel} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

/** 深遍历：节点、children、以及 props 里的节点（actions / title / description）。 */
function collect(root, predicate, out = []) {
  const seen = new Set();
  const visit = (node) => {
    if (node === null || node === undefined || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (node.props && typeof node.props === 'object') {
      if (predicate(node)) out.push(node);
      Object.values(node.props).forEach(visit);
    }
    if (node.children) visit(node.children);
  };
  visit(root);
  return out;
}
const byTestId = (tree, id) => collect(tree, (n) => n.props['data-testid'] === id || n.props.testId === id);
function flatten(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out; }
  if (Array.isArray(node)) { node.forEach((item) => flatten(item, out)); return out; }
  if (typeof node === 'object') {
    if (node.children) flatten(node.children, out);
    if (typeof node.props?.title === 'string') out.push(node.props.title);
    if (typeof node.props?.description === 'string') out.push(node.props.description);
  }
  return out;
}
const textOf = (tree) => flatten(tree).join(' ');

// ── 装载被测模块 ───────────────────────────────────────────────────────────
const model = loadTs('credential-vault-model.ts', {});
const texts = loadTs('credential-vault-texts.ts', {});
const lookupResultComponent = loadTs('credential-vault-lookup-result.tsx', {
  react,
  '../../ui': createUiStub(createElement),
  './credential-vault-model': model,
});
const useListComponent = loadTs('credential-vault-use-list.tsx', {
  react,
  '../../ui': createUiStub(createElement),
  './credential-vault-model': model,
});
const section = loadTs('CredentialVaultDiagnosticsSection.tsx', {
  react,
  '../../ui': createUiStub(createElement),
  'lucide-react': createLucideStub(createElement),
  './SettingsPrimitives': { SettingsGroup: function SettingsGroup() { return null; } },
  './credential-vault-texts': texts,
  './credential-vault-model': model,
  './credential-vault-use-list': useListComponent,
  './credential-vault-lookup-result': lookupResultComponent,
});

// ── ① 只读通道齐全性 ───────────────────────────────────────────────────────
eq(model.VAULT_READ_ONLY_METHODS.join(','), 'status,list,sinks,useStatus', '只读通道白名单');
eq(model.vaultBridgeAvailability(undefined).available, false, '无桥 → 不可用');
eq(model.vaultBridgeAvailability({ status() {}, list() {}, sinks() {} }).missing.join(','), 'useStatus', '缺 useStatus 被点名');
eq(
  model.vaultBridgeAvailability({ status() {}, list() {}, sinks() {}, useStatus() {} }).available,
  true,
  '四个只读通道齐全才可用',
);
eq(model.resolveVaultBridge(null), null, '非法桥 → null');

// ── ①b 使用列表只读通道（可选通道，老 preload 缺它不拖垮整卡）────────────────
ok(model.vaultUseListAvailable({ useList: async () => ({}) }), '有 useList → 可用');
ok(!model.vaultUseListAvailable({ status() {} }), '无 useList → 不可用');
eq(model.VAULT_USE_LIST_DEFAULT_LIMIT, 50, '使用列表默认上限 50');
{
  const view = model.normalizeVaultUseList({
    uses: [{ useId: 'u1', state: 'blocked' }, { state: 'missing-use-id' }, null],
    total: 7,
    truncated: true,
  });
  eq(view.uses.length, 1, '非法使用项被丢弃');
  eq(view.uses[0].state, 'blocked', '合法项保留');
  eq(view.total, 7, 'total 保留');
  eq(view.truncated, true, 'truncated 保留');
  eq(model.normalizeVaultUseList({ notUses: [] }), null, '缺 uses → null');
  eq(model.normalizeVaultUseList({ uses: [] }).total, 0, '缺 total 回落 uses.length');
  eq(model.normalizeVaultUseList({ uses: [], total: -3 }).total, 0, '负 total 回落 uses.length');
}
{
  const noChannel = { status() {}, list() {}, sinks() {}, useStatus() {} };
  const missing = await model.loadVaultUses(noChannel);
  eq(missing.ok, false, '缺通道 loadVaultUses 失败');
  eq(missing.code, 'channel_unavailable', '缺通道 code');
  const failing = { ...noChannel, useList: async () => ({ ok: false, code: 'invalid_request' }) };
  const bad = await model.loadVaultUses(failing);
  eq(bad.ok, false, '失败信封透传');
  eq(bad.code, 'invalid_request', '失败信封 code');
  const okBridge = { ...noChannel, useList: async () => ({ ok: true, data: { uses: [], total: 0, truncated: false } }) };
  const good = await model.loadVaultUses(okBridge);
  eq(good.ok, true, '成功装载');
  eq(good.view.uses.length, 0, '空 uses');
  const malformed = { ...noChannel, useList: async () => ({ ok: true, data: { nope: 1 } }) };
  eq((await model.loadVaultUses(malformed)).code, 'invalid_use_list', '形状非法 code');
  eq(model.vaultUsesAttentionCount([{ state: 'uncertain' }, { state: 'blocked' }, { state: 'settled_ok' }]), 2, '需关注计数');
}

// ── ② 信封与归一 ───────────────────────────────────────────────────────────
{
  const bad = model.unwrapVaultEnvelope({ ok: false, code: 'audit_unavailable', error: 'audit log missing' });
  eq(bad.ok, false, '失败信封 ok=false');
  eq(bad.code, 'audit_unavailable', '失败信封保留 code');
  eq(model.unwrapVaultEnvelope({ ok: true, data: { a: 1 } }).data.a, 1, '成功信封取 data');
  const raw = model.unwrapVaultEnvelope([1, 2]);
  eq(raw.ok, true, '非信封当数据本身');
  eq(raw.data.length, 2, '非信封数据保留');
}

eq(
  JSON.stringify(model.normalizeVaultStatus({ credentials: 2, activeUses: 1, epoch: 3, sinks: 1 })),
  JSON.stringify({ credentials: 2, activeUses: 1, epoch: 3, sinks: 1 }),
  '概览归一',
);
eq(model.normalizeVaultStatus({ credentials: 'x', activeUses: 0, epoch: 0, sinks: 0 }), null, '字段非法 → null');
eq(model.normalizeVaultStatus({ credentials: -1, activeUses: 0, epoch: 0, sinks: 0 }), null, '负数 → null');
eq(model.normalizeVaultStatus(null), null, 'null → null');

{
  const creds = model.normalizeVaultCredentials([
    { ref: 'api:demo', label: 'Demo', createdAt: 1700000000000, updatedAt: 1700000000000 },
    { label: 'no ref' },
    null,
  ]);
  eq(creds.length, 1, '缺 ref 的凭据被丢弃');
  eq(creds[0].label, 'Demo', 'label 保留');
  eq(creds[0].updatedAt, 1700000000000, '时间戳保留');
  eq(model.normalizeVaultCredentials({ not: 'array' }), null, '非数组 → null');

  const sinks = model.normalizeVaultSinks([
    { id: 'sink-a', origin: 'https://example.invalid', label: 'Sink A' },
    { origin: 'no id' },
  ]);
  eq(sinks.length, 1, '缺 id 的目标壁被丢弃');
  eq(sinks[0].id, 'sink-a', '目标壁 id 保留');
  eq(model.normalizeVaultSinks(null), null, '目标壁 null → null');
}

{
  const use = model.normalizeVaultUse({
    useId: 'u-1', state: 'uncertain', uncertainReason: 'delivery_failed', outcome: 'bogus',
  });
  eq(use.state, 'uncertain', '使用状态保留');
  eq(use.uncertainReason, 'delivery_failed', 'uncertainReason 保留');
  eq(use.outcome, null, '非法 outcome 归一为 null');
  eq(model.normalizeVaultUse({ state: 'uncertain' }), null, '缺 useId → null');
  eq(model.normalizeVaultUse({ useId: 'u-1' }), null, '缺 state → null');
}

// ── ③ 语气 / 关注 / 原因 / 时间 ────────────────────────────────────────────
eq(model.vaultUseStateTone('uncertain'), 'warning', 'uncertain 用 warning');
eq(model.vaultUseStateTone('blocked'), 'danger', 'blocked 用 danger');
eq(model.vaultUseStateTone('settled_ok'), 'success', 'settled_ok 用 success');
eq(model.vaultUseStateTone('submitted'), 'info', 'submitted 用 info');
eq(model.vaultUseStateTone('whatever'), 'neutral', '未知状态回落 neutral');
ok(model.vaultUseNeedsAttention('uncertain'), 'uncertain 需关注');
ok(model.vaultUseNeedsAttention('blocked'), 'blocked 需关注');
ok(!model.vaultUseNeedsAttention('submitted'), 'submitted 不需关注');

{
  const blocked = model.normalizeVaultUse({ useId: 'u-b', state: 'blocked', uncertainReason: 'pre_audit_failed' });
  eq(model.vaultUseReason(blocked).kind, 'blocked', 'blocked 原因 kind');
  eq(model.vaultUseReason(blocked).detail, 'pre_audit_failed', 'blocked 原因 detail');
  const uncertain = model.normalizeVaultUse({ useId: 'u-u', state: 'uncertain', uncertainReason: 'delivery_failed' });
  eq(model.vaultUseReason(uncertain).kind, 'uncertain', 'uncertain 原因 kind');
  const revoked = model.normalizeVaultUse({ useId: 'u-r', state: 'revoked', revokedReason: 'stop' });
  eq(model.vaultUseReason(revoked).detail, 'stop', 'revoked 取 revokedReason');
  const submitted = model.normalizeVaultUse({ useId: 'u-s', state: 'submitted' });
  eq(model.vaultUseReason(submitted).kind, null, '在途状态无原因');
  eq(model.vaultUseReasonTextKey('uncertain'), 'settings.credentialVault.reason.uncertain', '原因文案键');
  eq(model.vaultUseReasonTextKey(null), null, '无原因不给文案键');
}

eq(model.formatVaultTimestamp(null), '—', 'null 时间显示破折号');
eq(model.formatVaultTimestamp(1700000000000), '2023-11-14 22:13:20Z', 'UTC 时间格式');
eq(model.formatVaultTimestamp(Number.NaN), '—', '非法时间显示破折号');

// ── ④ 文案 zh/en 成对 + 全状态有词条 ───────────────────────────────────────
{
  eq(
    JSON.stringify(texts.credentialVaultTextKeys('zh')),
    JSON.stringify(texts.credentialVaultTextKeys('en')),
    'zh/en 键集逐项一致',
  );
  const tz = texts.createCredentialVaultTexts('zh');
  for (const state of model.VAULT_USE_STATES) {
    const key = model.vaultUseStateTextKey(state);
    ok(tz(key) !== key, `状态 ${state} 有中文词条`);
  }
  ok(tz('settings.credentialVault.state.unknown') !== 'settings.credentialVault.state.unknown', 'unknown 有词条');
  ok(tz('settings.credentialVault.reason.uncertain', 'delivery_failed').includes('delivery_failed'), '原因文案带原因值');
}

// ── ⑤ 只读护栏：源码里不得出现交付/写入面 ──────────────────────────────────
{
  // 注释里可以点名禁止面（说明纪律），判据只看剥掉注释后的代码。
  const stripComments = (src) => src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const sectionSrc = stripComments(read('CredentialVaultDiagnosticsSection.tsx'));
  const modelSrc = stripComments(read('credential-vault-model.ts'));
  const useListSrc = stripComments(read('credential-vault-use-list.tsx'));
  const lookupSrc = stripComments(read('credential-vault-lookup-result.tsx'));
  const all = sectionSrc + '\n' + modelSrc + '\n' + useListSrc + '\n' + lookupSrc;
  for (const forbidden of ['beginUse', 'recordOutcome', '.prepare(', '.submit(', '.settle(', '.cancel(', 'credential-vault:use-']) {
    ok(!all.includes(forbidden), `代码不得调用交付/写入面 ${forbidden}`);
  }
  ok(modelSrc.includes('useStatus'), '只读 useStatus 在调用面内');
  ok(sectionSrc.includes('resolveVaultBridge'), '组件经只读桥解析取桥');
  ok(!/\bsecret\b/i.test(all), '代码不触碰 secret');
  ok(!/acfCredentialVault\s*\.\s*(beginUse|prepare|submit|recordOutcome|settle|cancel)/.test(all), '不直接调写入通道');
}

// ── ⑥ 组件渲染 ─────────────────────────────────────────────────────────────
function makeBridge(overrides = {}) {
  return {
    status: async () => ({ ok: true, data: { credentials: 2, activeUses: 1, epoch: 7, sinks: 1 } }),
    list: async () => ({ ok: true, data: [{ ref: 'api:demo', label: 'Demo', createdAt: 1700000000000, updatedAt: 1700000000000 }] }),
    sinks: async () => ({ ok: true, data: [{ id: 'sink-a', origin: 'https://example.invalid', label: 'Sink A' }] }),
    useStatus: async (useId) => ({
      ok: true,
      data: {
        useId, state: 'uncertain', uncertainReason: 'delivery_failed', credentialRef: 'api:demo',
        sinkId: 'sink-a', actor: 'u1', sessionId: 's1', createdAt: 1700000000000,
        deliveredAt: null, settledAt: null, outcome: null, revokedReason: null,
      },
    }),
    useList: async () => ({ ok: true, data: { uses: [], total: 0, truncated: false } }),
    ...overrides,
  };
}

// ⑪ 桥缺失 → 降级不崩
{
  resetHooks();
  globalThis.window = {};
  const tree = render(section.default, { locale: 'zh' });
  eq(byTestId(tree, 'vault-diagnostics-unavailable').length, 1, '桥缺失渲染不可用降级');
  eq(byTestId(tree, 'settings-credential-vault').length, 1, '仍渲染分组容器');
  ok(textOf(tree).includes('当前客户端未提供凭据保险库只读通道'), '不可用文案上屏');
  eq(byTestId(tree, 'vault-overview').length, 0, '不可用时不伪造概览');
}

// ⑫ 正常桥 → 刷新后概览/凭据/目标壁渲染；未刷新前不显示（不伪造数据）
{
  resetHooks();
  globalThis.window = { acfCredentialVault: makeBridge() };
  let tree = render(section.default, { locale: 'zh' });
  eq(byTestId(tree, 'vault-overview').length, 0, '未加载前不显示概览');
  const refresh = byTestId(tree, 'vault-refresh')[0];
  ok(refresh && typeof refresh.props.onClick === 'function', '有刷新按钮');
  await refresh.props.onClick();
  tree = render(section.default, { locale: 'zh' });
  eq(textOf(byTestId(tree, 'vault-stat-credentials')[0]).trim(), '2', '凭据数渲染');
  eq(textOf(byTestId(tree, 'vault-stat-active-uses')[0]).trim(), '1', '在用使用数渲染');
  eq(textOf(byTestId(tree, 'vault-stat-epoch')[0]).trim(), '7', '本地世代渲染');
  eq(textOf(byTestId(tree, 'vault-stat-sinks')[0]).trim(), '1', '目标壁数渲染');
  eq(byTestId(tree, 'vault-credential-row').length, 1, '凭据引用渲染');
  eq(byTestId(tree, 'vault-credential-row')[0].props['data-ref'], 'api:demo', '凭据 ref 可见');
  eq(byTestId(tree, 'vault-sink-row').length, 1, '目标壁渲染');
  eq(byTestId(tree, 'vault-sink-row')[0].props['data-sink-id'], 'sink-a', '目标壁 id 可见');
}

// ⑬ uncertain 使用查询 → 状态 + 原因 + 需关注徽标
{
  resetHooks();
  globalThis.window = { acfCredentialVault: makeBridge() };
  let tree = render(section.default, { locale: 'zh' });
  byTestId(tree, 'vault-use-id-input')[0].props.onChange({ target: { value: 'u-uncertain-1' } });
  tree = render(section.default, { locale: 'zh' });
  await byTestId(tree, 'vault-use-lookup')[0].props.onClick();
  tree = render(section.default, { locale: 'zh' });
  ok(textOf(byTestId(tree, 'vault-use-state')[0]).includes('不确定'), 'uncertain 状态文案上屏');
  ok(textOf(byTestId(tree, 'vault-use-reason')[0]).includes('delivery_failed'), 'uncertain 原因上屏');
  eq(byTestId(tree, 'vault-use-attention').length, 1, 'uncertain 打需关注徽标');
  eq(byTestId(tree, 'vault-use-details').length, 1, '使用详情渲染');
}

// ⑭ blocked 使用 → 状态 + 阻断原因上屏
{
  resetHooks();
  const b = makeBridge({
    useStatus: async (useId) => ({ ok: true, data: { useId, state: 'blocked', uncertainReason: 'pre_audit_failed' } }),
  });
  globalThis.window = { acfCredentialVault: b };
  let tree = render(section.default, { locale: 'zh' });
  byTestId(tree, 'vault-use-id-input')[0].props.onChange({ target: { value: 'u-blocked-1' } });
  tree = render(section.default, { locale: 'zh' });
  await byTestId(tree, 'vault-use-lookup')[0].props.onClick();
  tree = render(section.default, { locale: 'zh' });
  ok(textOf(byTestId(tree, 'vault-use-state')[0]).includes('已阻断'), 'blocked 状态文案上屏');
  ok(textOf(byTestId(tree, 'vault-use-reason')[0]).includes('pre_audit_failed'), 'blocked 原因上屏');
}

// ⑮ 非法 useId → 不发请求 + 明确提示
{
  let called = 0;
  resetHooks();
  const b = makeBridge({
    useStatus: async (useId) => { called += 1; return { ok: true, data: { useId, state: 'settled_ok' } }; },
  });
  globalThis.window = { acfCredentialVault: b };
  let tree = render(section.default, { locale: 'zh' });
  byTestId(tree, 'vault-use-id-input')[0].props.onChange({ target: { value: '../bad id' } });
  tree = render(section.default, { locale: 'zh' });
  await byTestId(tree, 'vault-use-lookup')[0].props.onClick();
  tree = render(section.default, { locale: 'zh' });
  eq(called, 0, '非法 useId 不发请求');
  ok(textOf(byTestId(tree, 'vault-use-lookup-error')[0]).includes('格式不合法'), '非法 id 有提示');
}

// ⑯ 信封 ok:false → 错误可见 + 可重试 + 不渲染概览
{
  resetHooks();
  const b = makeBridge({
    status: async () => ({ ok: false, code: 'audit_unavailable', error: 'audit log missing' }),
  });
  globalThis.window = { acfCredentialVault: b };
  let tree = render(section.default, { locale: 'zh' });
  await byTestId(tree, 'vault-refresh')[0].props.onClick();
  tree = render(section.default, { locale: 'zh' });
  ok(textOf(byTestId(tree, 'vault-error')[0]).includes('audit_unavailable'), '失败信封的 code 上屏');
  eq(byTestId(tree, 'vault-retry').length, 1, '失败后可重试');
  eq(byTestId(tree, 'vault-overview').length, 0, '失败时不渲染概览');
}

// ⑰ 老 preload 只暴露部分通道 → 降级
{
  resetHooks();
  globalThis.window = { acfCredentialVault: { status: async () => ({}), list: async () => ({}) } };
  const tree = render(section.default, { locale: 'zh' });
  eq(byTestId(tree, 'vault-diagnostics-unavailable').length, 1, '通道不全也走降级');
}

// ⑱ 使用列表枚举 → uncertain / blocked 行 + 原因 + 需关注徽标 + 截断提示
{
  resetHooks();
  const b = makeBridge({
    useList: async () => ({
      ok: true,
      data: {
        total: 9,
        truncated: true,
        uses: [
          { useId: 'u-uncertain-1', state: 'uncertain', uncertainReason: 'delivery_failed', credentialRef: 'api:demo' },
          { useId: 'u-blocked-1', state: 'blocked', uncertainReason: 'pre_audit_failed', credentialRef: 'api:demo' },
          { useId: 'u-ok-1', state: 'settled_ok', credentialRef: 'api:demo' },
        ],
      },
    }),
  });
  globalThis.window = { acfCredentialVault: b };
  let tree = render(section.default, { locale: 'zh' });
  await byTestId(tree, 'vault-refresh')[0].props.onClick();
  tree = render(section.default, { locale: 'zh' });
  const rows = byTestId(tree, 'vault-use-row');
  eq(rows.length, 3, '使用列表渲染 3 行');
  eq(rows[0].props['data-use-id'], 'u-uncertain-1', '第一行 useId');
  eq(rows[0].props['data-state'], 'uncertain', '第一行状态');
  ok(textOf(rows[0]).includes('不确定'), 'uncertain 行状态文案上屏');
  ok(textOf(byTestId(rows[0], 'vault-use-row-reason')[0]).includes('delivery_failed'), 'uncertain 行原因上屏');
  ok(textOf(rows[1]).includes('已阻断'), 'blocked 行状态文案上屏');
  ok(textOf(byTestId(rows[1], 'vault-use-row-reason')[0]).includes('pre_audit_failed'), 'blocked 行原因上屏');
  eq(byTestId(tree, 'vault-use-row-attention').length, 2, '两条需关注行打徽标');
  ok(textOf(byTestId(tree, 'vault-uses-truncated')[0]).includes('9'), '截断提示带总数');
  ok(textOf(byTestId(tree, 'vault-uses-attention-summary')[0]).includes('2'), '需关注汇总上屏');
  ok(textOf(byTestId(tree, 'vault-uses-total')[0]).includes('9'), '总数上屏');
}

// ⑲ 老 preload 没有 useList → 整卡仍可用，仅使用列表降级
{
  resetHooks();
  const b = makeBridge();
  delete b.useList;
  globalThis.window = { acfCredentialVault: b };
  let tree = render(section.default, { locale: 'zh' });
  await byTestId(tree, 'vault-refresh')[0].props.onClick();
  tree = render(section.default, { locale: 'zh' });
  eq(byTestId(tree, 'vault-overview').length, 1, '无 useList 仍渲染概览');
  eq(byTestId(tree, 'vault-uses-unavailable').length, 1, '无 useList → 使用列表降级文案');
  eq(byTestId(tree, 'vault-use-row').length, 0, '无 useList 不渲染行');
}

// ⑳ 使用列表读失败 → 错误可见但不拖垮概览
{
  resetHooks();
  const b = makeBridge({ useList: async () => ({ ok: false, code: 'invalid_request', error: 'bad' }) });
  globalThis.window = { acfCredentialVault: b };
  let tree = render(section.default, { locale: 'zh' });
  await byTestId(tree, 'vault-refresh')[0].props.onClick();
  tree = render(section.default, { locale: 'zh' });
  eq(byTestId(tree, 'vault-overview').length, 1, '使用列表失败不拖垮概览');
  ok(textOf(byTestId(tree, 'vault-uses-error')[0]).includes('invalid_request'), '使用列表错误码上屏');
  eq(byTestId(tree, 'vault-use-row').length, 0, '失败时不渲染行');
}

// ㉑ 空使用列表 → 空态
{
  resetHooks();
  globalThis.window = { acfCredentialVault: makeBridge() };
  let tree = render(section.default, { locale: 'zh' });
  await byTestId(tree, 'vault-refresh')[0].props.onClick();
  tree = render(section.default, { locale: 'zh' });
  eq(byTestId(tree, 'vault-uses-empty').length, 1, '空使用列表空态');
  eq(byTestId(tree, 'vault-uses').length, 0, '空列表不渲染 ul');
}

console.log(`credential-vault.selftest: ${checks} checks passed`);
