/**
 * 工作台 ↔ 中台操作台桥接自检（node 直接运行，不跑全量编译）。
 *
 * 覆盖：①切 tab / 定位深链的 CustomEvent 真发出；②连接态三判据（设备离线 /
 * 已连设备未登录 / console 就绪）；③指派预填值不丢版本、不改入参。
 * 用 typescript.transpileModule 逐文件在内存求值，React 部分走 SSR 静态标记。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const rendererRoot = resolve(here, '..');
const acfRoot = resolve(rendererRoot, 'acf-console');
const ts = (await import('typescript')).default;
const React = (await import('react')).default ?? (await import('react'));
const { renderToStaticMarkup } = await import('react-dom/server');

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
    throw new Error(`bridge-console selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
}

// 捕获渲染层 CustomEvent（真实切 tab 就是这条事件流）。
const dispatched = [];
const NativeCustomEvent = globalThis.CustomEvent;
globalThis.CustomEvent = class {
  constructor(type, init) {
    this.type = type;
    this.detail = init?.detail;
  }
};
globalThis.window = {
  dispatchEvent(event) { dispatched.push(event); return true; },
  addEventListener() {},
  removeEventListener() {},
};

const tabSwitch = loadTsModule(resolve(rendererRoot, 'tab-switch.ts'));
const vm = loadTsModule(resolve(acfRoot, 'view-model.ts'));
const connText = loadTsModule(resolve(here, 'texts-connect.ts'));
const connApi = loadTsModule(resolve(here, 'connection-api.ts'), {
  './followup-texts': loadTsModule(resolve(here, 'followup-texts.ts'), { '../i18n': { getRendererLocale: () => 'zh' } }),
});
const acfApiStub = {
  isAcfConsoleBridgeAvailable: () => true,
  getSession: async () => null,
  listPendingApprovals: async () => [],
};
const panel = loadTsModule(resolve(here, 'components/ConnectionPanel.tsx'), {
  react: { ...React, default: React },
  '../../ui': createUiStub(React.createElement),
  'lucide-react': createLucideStub(React.createElement),
  '../connection-api': connApi,
  '../texts-connect': connText,
  '../../tab-switch': tabSwitch,
  '../../acf-console/api': acfApiStub,
  '../../acf-console/view-model': vm,
  '../../i18n': { createCfgTexts: (locale) => (key) => ({ zh: { 'acfConsole.guide.action': '去配置平台地址' }, en: { 'acfConsole.guide.action': 'Open platform settings' } })[locale]?.[key] ?? key, resolveRendererLocale: () => 'zh' },
  '../../pages/config/local-model-form': { connectionConfigEvent: () => ({ type: 'acf:open-connection-config' }), markConnectionConfigRequested: () => {} },
});
const sharedStub = {
  t: (key) => key,
  shortId: (value) => value,
  ErrorBar: () => null,
  StatusBadge: ({ label }) => React.createElement('span', null, label),
  SectionCard: ({ children }) => React.createElement('section', null, children),
};
const sopPanel = loadTsModule(resolve(acfRoot, 'components/SopPanel.tsx'), {
  react: { ...React, default: React },
  '../view-model': vm,
  './shared': sharedStub,
  '../texts-gate': { tGate: (key) => key, setGateLocale: () => {} },
  '../../ui': createUiStub(React.createElement),
  'lucide-react': createLucideStub(React.createElement),
});

let passed = 0;
function check(cond, msg) {
  if (!cond) throw new Error(msg);
}
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

// ① 状态判据三态：exec 令牌与用户 session 是两种凭据。
test('三态判据：设备离线 / 已连设备未登录 / console 就绪', () => {
  const now = 1_700_000_000_000;
  const valid = { username: 'alice', role: 'user', expiresAt: now + 60_000, authenticated: true };
  check(vm.consoleLinkStageOf({ connected: false, session: valid, now }) === 'device-offline', '未连设备应离线');
  check(vm.consoleLinkStageOf({ connected: true, session: null, now }) === 'device-only', '已连设备无 session 应 device-only');
  check(vm.consoleLinkStageOf({ connected: true, session: valid, now }) === 'console-ready', '有效 session 应就绪');
  check(vm.consoleLinkStageOf({ connected: true, session: valid, now: now + 60_001 }) === 'device-only', '过期 session 回落未登录');
});

// ② 切 tab 调用真的发生，且深链字段过白名单。
test('跳转调用：打开操作台 / 定位设备都发出 console tab 事件', () => {
  dispatched.length = 0;
  panel.openConsoleTab();
  panel.locateExecutor('e-1', '10.0.0.5:8002');
  panel.locateExecutor('local-executor', '10.0.0.6:8002');
  check(dispatched.length === 3, `应发出 3 次事件，实得 ${dispatched.length}`);
  check(dispatched[0].type === 'acf:switch-tab', '事件类型错');
  assert.deepEqual(dispatched[0].detail, { tab: 'console' });
  assert.deepEqual(dispatched[1].detail, { tab: 'console', executorId: 'e-1' });
  assert.deepEqual(dispatched[2].detail, { tab: 'console', executorId: '10.0.0.6:8002' });
});

test('深链白名单：非法 tab / 超长 executorId / 未知键被剥掉', () => {
  check(tabSwitch.normalizeTabSwitchDetail({ tab: 'evil' }) === null, '非法 tab 应拒绝');
  const detail = tabSwitch.normalizeTabSwitchDetail({
    tab: 'console', executorId: 'e-1', __proto__: { polluted: true }, errorMessage: 'SECRET',
  });
  assert.deepEqual(detail, { tab: 'console', executorId: 'e-1' });
  check(tabSwitch.normalizeTabSwitchDetail({ tab: 'console', executorId: 'x'.repeat(257) })?.executorId === undefined, '超长 id 应剥掉');
});

// ③ 预填值正确，原对象不被改写。
test('指派预填：id/address 覆盖、版本保留、原入参不变', () => {
  const before = {
    s1: { version: '1.0.0', executorId: '', executorAddress: '' },
    s2: { version: '2.1.0', executorId: 'old', executorAddress: 'old-addr' },
  };
  const after = vm.prefillAssignInputs(before, 'exec-9', '10.0.0.9:8002');
  assert.deepEqual(after, {
    s1: { version: '1.0.0', executorId: 'exec-9', executorAddress: '10.0.0.9:8002' },
    s2: { version: '2.1.0', executorId: 'exec-9', executorAddress: '10.0.0.9:8002' },
  });
  assert.deepEqual(before.s2, { version: '2.1.0', executorId: 'old', executorAddress: 'old-addr' });
  check(vm.isExecutorFocused({ id: 'exec-9', address: '10.0.0.9:8002' }, '10.0.0.9:8002'), '地址也应能定位行');
  check(vm.isExecutorFocused({ id: 'exec-9' }, null) === false, '空 focus 不应命中');
});

test('审批徽标计数：裸数组 / 信封 data / 总数，脏值归零', () => {
  check(vm.pendingApprovalCountOf([{}, {}, {}]) === 3, '裸数组应计数');
  check(vm.pendingApprovalCountOf({ ok: true, data: [{}] }) === 1, '信封 data 应计数');
  check(vm.pendingApprovalCountOf({ total: 7 }) === 7, 'total 应计数');
  check(vm.pendingApprovalCountOf({ ok: false, error: 'x' }) === 0, '错误信封应归零');
});

// ④ 组件渲染：已连接态给出操作台入口和逐行定位按钮（SSR 不触发副作用）。
test('组件渲染：连接态入口 + 未登录提示 + 每行定位按钮', () => {
  connText.setConnLocale('zh');
  const status = {
    state: 'connected', reason: 'ok', message: '中台连接正常',
    checkedAt: '2026-11-29T11:00:00.000Z', baseUrlMasked: 'http://127.0.0.1:3105', version: '2.1.0',
  };
  const programs = [
    { id: 'e-1', name: 'Office-PC', status: 'ONLINE', address: '10.0.0.5:8002' },
  ];
  const html = renderToStaticMarkup(React.createElement(panel.default, {
    api: {
      getConnectionStatus: async () => status,
      probeConnection: async () => status,
      listLocalPrograms: async () => programs,
    },
    initialStatus: status,
    initialPrograms: programs,
    autoLoad: false,
  }));
  check(html.includes('data-testid="connection-open-console"'), '缺打开操作台按钮');
  check(html.includes('已连设备 / 未登录中台'), '缺双凭据明示文案');
  check(html.includes('data-testid="connection-login-console"'), '缺登录入口');
  check(html.includes('data-testid="connection-locate-e-1"'), '缺定位到此设备按钮');
  check(html.includes('定位到此设备'), '缺定位文案');
  check(!html.includes('secret-token'), '不应泄漏凭据');
});

// ⑤ 组件渲染：预填值真的落到 SOP 指派输入框（含列表尚未加载时的 fallback）。
test('组件渲染：执行器 id/address 进入 SOP 指派输入', () => {
  const items = [{
    id: 's1', slug: 's', title: 'My SOP', currentVersion: '1.0.0',
    status: 'published', updatedAt: '', createdBy: '',
  }];
  const baseProps = {
    items, loading: false, error: null, rowBusy: null, rowErrors: {}, admin: true,
    onRefresh() {}, onPublish() {}, onAssign() {}, onAssignInputChange() {}, onRetryRow() {}, publishInputs: {},
  };
  const html = renderToStaticMarkup(React.createElement(sopPanel.default, {
    ...baseProps,
    assignInputs: { s1: { version: '1.0.0', executorId: 'exec-9', executorAddress: '10.0.0.9:8002' } },
    prefillExecutor: null,
  }));
  // 新门禁切片：executorId 仍可回显，address 不再是可编辑输入，改由选中执行器提供。
  check(html.includes('data-testid="acfc-sop-executor-id-s1"'), '缺 executorId 输入锚点');
  check(html.includes('value="exec-9"'), 'executorId 未预填');
  check(html.includes('data-testid="acfc-sop-assignee-s1"'), '缺指派目标显示锚点');
  const fallback = renderToStaticMarkup(React.createElement(sopPanel.default, {
    ...baseProps,
    assignInputs: {},
    prefillExecutor: { id: 'exec-9', address: '10.0.0.9:8002' },
  }));
  check(fallback.includes('value="exec-9"'), 'SOP 列表后加载时也应预填');
});

globalThis.CustomEvent = NativeCustomEvent;
console.log(`bridge-console selftest ok (${passed} cases)`);
