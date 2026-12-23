/**
 * 中台操作台「连上后高级操作」四断点的内存替身自检。
 * node 直接运行：逐文件内存转译 + React SSR 替身渲染，不跑全量编译、不碰真实 IPC。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUiStub, createLucideStub } from '../local-agent/selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const acfRoot = here;
const rendererRoot = resolve(here, '..');
const ts = (await import('typescript')).default;
const React = (await import('react')).default ?? (await import('react'));
const { renderToStaticMarkup } = await import('react-dom/server');
const reactStub = { ...React, default: React };

function loadTsModule(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
    },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`console-gate selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
}

Object.defineProperty(globalThis, 'navigator', {
  value: { language: 'zh-CN' }, configurable: true,
});
globalThis.window = {
  addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
  electronAPI: { acfConsole: {} },
};

const textStub = (key, ...args) =>
  key.replace(/\{(\d+)\}/g, (_m, i) => String(args[Number(i)] ?? ''));
const i18nStub = {
  createCfgTexts: () => textStub,
  resolveRendererLocale: () => 'zh',
  formatLocaleDateTime: (value, options = {}) => new Date(value).toLocaleString('zh-CN', { hour12: false, ...options }),
};
const tabSwitchStub = { TAB_SWITCH_EVENT: 'acf:tab-switch', normalizeTabSwitchDetail: () => null };
const connTextStub = { tConn: textStub };
const ipcStub = { ipcErrorMessage: (err) => (err instanceof Error ? err.message : String(err)) };
const uiStub = createUiStub(React.createElement);
const lucideStub = createLucideStub(React.createElement);

const vm = loadTsModule(resolve(acfRoot, 'view-model.ts'));
const gateTexts = loadTsModule(resolve(acfRoot, 'texts-gate.ts'), { '../i18n': i18nStub });
const shared = loadTsModule(resolve(acfRoot, 'components/shared.tsx'), {
  react: reactStub, '../../i18n': i18nStub, '../../ui': uiStub, 'lucide-react': lucideStub,
});
const approvals = loadTsModule(resolve(acfRoot, 'components/ApprovalsPanel.tsx'), {
  react: reactStub, '../view-model': vm, '../texts-gate': gateTexts, './shared': shared, '../../ui': uiStub, 'lucide-react': lucideStub, '../../i18n': i18nStub,
});
const sop = loadTsModule(resolve(acfRoot, 'components/SopPanel.tsx'), {
  react: reactStub, '../view-model': vm, '../texts-gate': gateTexts, './shared': shared, '../../ui': uiStub, 'lucide-react': lucideStub,
});
const readOnly = loadTsModule(resolve(acfRoot, 'components/ReadOnlyPanel.tsx'), {
  react: reactStub, '../view-model': vm, '../../tab-switch': tabSwitchStub,
  '../../local-agent/texts-connect': connTextStub, '../texts-gate': gateTexts, './shared': shared, '../../ui': uiStub, 'lucide-react': lucideStub,
});
const api = loadTsModule(resolve(acfRoot, 'api.ts'), {
  '../ipc-error': ipcStub, '../i18n': { createCfgTexts: () => (key) => key, resolveRendererLocale: () => 'zh' }, './view-model': vm,
});

const render = (component, props) => renderToStaticMarkup(React.createElement(component, props));
const noop = () => {};
const sectionNull = { approvals: null, sops: null, executors: null, projects: null };
const sectionFalse = { approvals: false, sops: false, executors: false, projects: false };
const approval = {
  sessionId: 'session-1', key: 'tool:x', reason: 'need', toolName: 'shell',
  createdAt: '2026-11-29', status: 'pending', identity: 'session-1/tool:x',
};
const sopItem = {
  id: 'sop-1', slug: 'demo', title: 'Demo SOP', currentVersion: '1.2.3',
  status: 'draft', updatedAt: '', createdBy: 'user:1',
};
const executor = { id: 'exec-1', name: 'Box A', address: '10.0.0.1:9000', status: 'online' };
const project = {
  id: 'prj-1', name: 'P', description: 'd', createdAt: '', updatedAt: '',
};
const approvalProps = (admin) => ({
  admin, items: [approval], loading: false, error: null, rowBusy: null,
  rowErrors: {}, denyReasons: {}, onRefresh: noop, onDecide: noop,
  onDenyReasonChange: noop, onRetryRow: noop,
});
const sopProps = (admin, over = {}) => ({
  admin, items: [sopItem], loading: false, error: null, rowBusy: null, rowErrors: {},
  assignInputs: { 'sop-1': { version: '1.2.3', executorId: 'exec-1', executorAddress: '10.0.0.1:9000' } },
  publishInputs: { 'sop-1': { bump: 'patch', changelog: 'fixed retry' } },
  prefillExecutor: null, onRefresh: noop, onPublish: noop, onAssign: noop,
  onAssignInputChange: noop, onPublishInputChange: noop, onRetryRow: noop,
  ...over,
});
const readOnlyProps = (admin, over = {}) => ({
  admin, executors: [executor], projects: [project],
  sectionLoading: sectionFalse, sectionErrors: sectionNull,
  configKey: '', configValue: null, configBusy: false, configError: null,
  onRefreshExecutors: noop, onAssignExecutor: noop, onRefreshProjects: noop,
  onConfigKeyChange: noop, onSubmitConfig: noop,
  ...over,
});

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

test('① USER 看不到任何会 403 的 ADMIN 按钮，ADMIN 保持原样', () => {
  assert.equal(vm.isAdminSession({ role: 'user' }), false);
  assert.equal(vm.isAdminSession({ role: 'ADMIN' }), true);
  assert.equal(vm.isAdminSession({ role: 'admin' }), true);

  const userApproval = render(approvals.default, approvalProps(false));
  assert.ok(userApproval.includes('data-testid="acfc-gate-approvals"'), '审批缺门禁说明');
  assert.ok(!userApproval.includes('acfc-approval-grant-'), 'USER 仍见授权按钮');
  assert.ok(!userApproval.includes('acfc-approval-deny-'), 'USER 仍见拒绝按钮');
  assert.ok(!userApproval.includes('acfConsole.action.refresh'), 'USER 仍见注定 403 的刷新');

  const userSop = render(sop.default, sopProps(false));
  assert.ok(userSop.includes('data-testid="acfc-gate-sop"'));
  assert.ok(!userSop.includes('acfc-sop-publish-'), 'USER 仍见发布按钮');
  assert.ok(!userSop.includes('acfc-sop-assign-'), 'USER 仍见指派按钮');

  const userConfig = render(readOnly.default, readOnlyProps(false));
  assert.ok(userConfig.includes('data-testid="acfc-gate-config"'));
  assert.ok(!userConfig.includes('data-testid="acfc-config-query"'));
  assert.ok(!userConfig.includes('acfc-executor-assign-'), 'USER 仍见指派预填入口');

  const adminApproval = render(approvals.default, approvalProps(true));
  assert.ok(adminApproval.includes('acfc-approval-grant-session-1/tool:x'));
  const adminSop = render(sop.default, sopProps(true));
  assert.ok(adminSop.includes('acfc-sop-publish-sop-1'));
  assert.ok(adminSop.includes('acfc-sop-assign-sop-1'));
});

test('② 指派预填：版本取草稿当前版本，id/address 来自选中执行器，地址不再手填', () => {
  const filled = vm.prefillAssignInputs(
    { 'sop-1': { version: '1.2.3', executorId: '', executorAddress: '' } },
    'exec-1', '10.0.0.1:9000',
  );
  assert.deepEqual(filled['sop-1'], {
    version: '1.2.3', executorId: 'exec-1', executorAddress: '10.0.0.1:9000',
  });
  const html = render(sop.default, sopProps(true));
  assert.ok(html.includes('data-testid="acfc-sop-version-sop-1"'));
  assert.ok(html.includes('value="1.2.3"'), '版本未预填草稿当前版本');
  assert.ok(html.includes('value="exec-1"'), 'executorId 未预填');
  assert.ok(html.includes('data-testid="acfc-sop-assignee-sop-1"'));
  assert.ok(html.includes('10.0.0.1:9000'), '地址未展示');
  assert.ok(!html.includes('acfc-sop-executor-address-'), '手填地址输入框未移除');
});

test('③ 发布按选中档位传 bump，changelog 必填且空时禁用发布', async () => {
  const calls = [];
  window.electronAPI.acfConsole.publishSop = async (payload) => {
    calls.push(payload);
    return { ok: true };
  };
  await api.publishSop({ id: 'sop-1', bump: 'minor', changelog: '  add retry  ' });
  assert.deepEqual(calls[0], { id: 'sop-1', bump: 'minor', changelog: 'add retry' });
  await api.publishSop({ id: 'sop-1', bump: 'major', changelog: 'breaking change' });
  assert.equal(calls[1].bump, 'major');
  await api.publishSop({ id: 'sop-1', bump: true });
  assert.equal(calls[2].bump, true, '旧 boolean 契约被破坏');

  const empty = render(sop.default, sopProps(true, {
    publishInputs: { 'sop-1': { bump: 'patch', changelog: '' } },
  }));
  assert.ok(empty.includes('data-testid="acfc-sop-changelog-required-sop-1"'));
  assert.match(empty, /data-testid="acfc-sop-publish-sop-1"[^>]*\sdisabled=""/);
  const ready = render(sop.default, sopProps(true));
  assert.ok(ready.includes('data-testid="acfc-sop-bump-sop-1"'));
  assert.doesNotMatch(ready, /data-testid="acfc-sop-publish-sop-1"[^>]*\sdisabled=""/);
});

test('④ 配置下拉常用 key 可填充查询框', () => {
  const html = render(readOnly.default, readOnlyProps(true, { configKey: 'telemetry.ttfv.enabled' }));
  assert.ok(html.includes('data-testid="acfc-config-key-preset"'));
  assert.ok(html.includes('data-testid="acfc-config-key-input"'));
  for (const key of vm.COMMON_CONFIG_KEYS) assert.ok(html.includes(`value="${key}"`), `下拉缺 ${key}`);
  assert.ok(html.includes('value="telemetry.ttfv.enabled"'), '查询框未填入选中的 key');
  assert.equal(vm.applyConfigKeyPreset('', 'telemetry.ttfv.enabled'), 'telemetry.ttfv.enabled');
  assert.equal(vm.applyConfigKeyPreset('agent.budget.maxSteps', ''), 'agent.budget.maxSteps');
});

test('⑤ 审批理由 / SOP 执行器 ID 输入框具备 aria-label（不靠 placeholder 当无障碍名）', () => {
  const adminApproval = render(approvals.default, approvalProps(true));
  const reasonInput = adminApproval.match(/<input[^>]*placeholder="acfConsole\.approval\.reasonPlaceholder"[^>]*>/)?.[0] ?? '';
  assert.ok(reasonInput, '审批理由输入框未渲染');
  assert.match(reasonInput, /aria-label="acfConsole\.approval\.reasonPlaceholder"/, '审批理由输入框缺 aria-label');

  const adminSop = render(sop.default, sopProps(true));
  const executorInput = adminSop.match(/<input[^>]*data-testid="acfc-sop-executor-id-sop-1"[^>]*>/)?.[0] ?? '';
  assert.ok(executorInput, 'SOP 执行器 ID 输入框未渲染');
  assert.match(executorInput, /aria-label="acfConsole\.sop\.executorId"/, 'SOP 执行器 ID 输入框缺 aria-label');
});

console.log(`console-gate selftest ok (${passed} cases)`);
