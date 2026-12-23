/**
 * 连接分区状态自检（node 直接运行，不做全量编译）。
 *
 * 覆盖：① 主进程/渲染层程序列表失败显式抛错且无占位设备；② 空态诚实渲染；
 * ③ 本机部署程序数据来自 listApps 白名单投影；④ running 未知/executor 未运行时
 * 启停禁用；⑤ 行内定位真实展开详情卡，同时保留 console 入口。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLucideStub, createUiStub } from './selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const rendererRoot = resolve(here, '..');
const srcRoot = resolve(rendererRoot, '..');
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
    throw new Error(`connection-state selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
}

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
  electronAPI: { writeClipboardText: async () => ({ ok: true }) },
};

const connection = loadTsModule(resolve(srcRoot, 'main/local-agent/connection.ts'));
let followupLocaleStub = 'zh';
const followupTexts = loadTsModule(resolve(here, 'followup-texts.ts'), { '../i18n': { getRendererLocale: () => followupLocaleStub } });
const connApi = loadTsModule(resolve(here, 'connection-api.ts'), {
  './followup-texts': followupTexts,
});
const connText = loadTsModule(resolve(here, 'texts-connect.ts'));
const tabSwitch = loadTsModule(resolve(rendererRoot, 'tab-switch.ts'));
const vm = loadTsModule(resolve(rendererRoot, 'acf-console/view-model.ts'));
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

const CONNECTED = {
  state: 'connected', reason: 'ok', message: '中台连接正常',
  checkedAt: '2026-11-29T11:00:00.000Z', baseUrlMasked: 'http://127.0.0.1:3105', version: '2.1.0',
};
const UNREACHABLE = {
  state: 'unreachable', reason: 'network', message: '网络不可达',
  checkedAt: '', baseUrlMasked: 'http://127.0.0.1:3105', version: '',
};
const PROGRAM = { id: 'e-1', name: 'Office-PC', status: 'ONLINE', address: '10.0.0.5:8002' };
const DEPLOYED = [{
  appId: 'app-1', appName: 'Demo App', deploymentId: 'dep-1', version: '1.2.3',
  releaseKey: '1.2.3/dep-1', isCurrent: true, hasLog: true, runMode: null,
  logPath: '/secret/work/apps/app-1/releases/app.log', deployDir: '/secret/work/apps/app-1',
}];

function makeApi(overrides = {}) {
  return {
    getConnectionStatus: async () => CONNECTED,
    probeConnection: async () => CONNECTED,
    listLocalPrograms: async () => [],
    localAgentListDeployedApps: async () => ({ ok: true, data: [] }),
    localAgentGetRunningApps: async () => ({ ok: true, data: {} }),
    localAgentReadAppLog: async () => ({ ok: true, data: { lines: [] } }),
    localAgentStartApp: async () => ({ ok: true, data: { ok: true } }),
    localAgentStopApp: async () => ({ ok: true, data: { ok: true } }),
    localAgentGetExecutorStatus: async () => ({ ok: true, data: { running: true } }),
    ...overrides,
  };
}

function renderPanel(overrides = {}) {
  const { status = CONNECTED, ...rest } = overrides;
  return renderToStaticMarkup(React.createElement(panel.default, {
    api: makeApi(),
    initialStatus: status,
    autoLoad: false,
    autoLoadLocalApps: false,
    ...rest,
  }));
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

await test('P0-1 主进程：程序列表失败/非法形状显式抛错，空数组仍为空态', async () => {
  const base = {
    readConfig: () => ({ adminApiUrl: 'http://platform.local' }),
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => '{}' }),
    now: () => '',
  };
  const failures = [
    async () => { throw new Error('boom'); },
    async () => ({ ok: false, error: 'denied' }),
    async () => ({ data: { nope: true } }),
    async () => 'not-a-list',
  ];
  for (const listPlatformPrograms of failures) {
    const svc = connection.createConnectionService({ ...base, listPlatformPrograms });
    await assert.rejects(() => svc.listPrograms(), /中台程序列表读取失败/);
  }
  const empty = connection.createConnectionService({ ...base, listPlatformPrograms: async () => [] });
  assert.deepEqual(await empty.listPrograms(), []);
  const src = readFileSync(resolve(srcRoot, 'main/local-agent/connection.ts'), 'utf8');
  assert.ok(!src.includes('localFallbackProgram'), 'fallback 占位函数必须消失');
});

await test('P0-2 渲染层：非数组响应抛错，不把 [] 当失败', async () => {
  await assert.rejects(
    () => connApi.listLocalPrograms(makeApi({ listLocalPrograms: async () => ({ ok: true, data: { items: [] } }) })),
    /不是数组/,
  );
  assert.deepEqual(
    await connApi.listLocalPrograms(makeApi({ listLocalPrograms: async () => [] })),
    [],
  );
});

await test('P0-3 失败态渲染：原因 + 重试 + 无假设备；空态诚实显示', async () => {
  connText.setConnLocale('zh');
  const failed = renderPanel({
    status: UNREACHABLE,
    initialProgramsError: '网络不可达',
    initialPrograms: [],
  });
  assert.match(failed, /data-testid="connection-programs-error"/);
  assert.match(failed, /data-testid="connection-programs-retry"/);
  assert.ok(failed.includes('中台设备列表读取失败：网络不可达'), '缺读取失败原因');
  assert.ok(!failed.includes('local-executor'), '不得渲染占位设备 id');
  assert.ok(!failed.includes('本机执行器'), '不得渲染占位设备名');
  assert.ok(!failed.includes('connection-program-'), '失败态不得渲染设备行');

  const empty = renderPanel({ initialPrograms: [], initialProgramsError: undefined });
  assert.match(empty, /data-testid="connection-programs-empty"/);
  assert.ok(empty.includes('暂无中台设备'), '空态文案必须诚实');
  assert.ok(!empty.includes('local-executor'));
});

await test('P1 本机程序数据来自 listApps，且投影不含绝对路径', async () => {
  let listCalls = 0;
  const api = makeApi({
    localAgentListDeployedApps: async () => {
      listCalls += 1;
      return { ok: true, data: DEPLOYED };
    },
  });
  const apps = await connApi.listDeployedApps(api);
  assert.equal(listCalls, 1, '必须调用一次 listApps 桥');
  assert.equal(apps[0].appId, 'app-1');
  assert.equal(apps[0].appName, 'Demo App');
  assert.equal(apps[0].version, '1.2.3');
  assert.ok(!('logPath' in apps[0]), 'logPath 不得进入 renderer');
  assert.ok(!('deployDir' in apps[0]), 'deployDir 不得进入 renderer');

  const html = renderPanel({
    initialDeployedApps: apps,
    initialRunningApps: { 'dep-1': { running: true, pid: 12 } },
    initialExecutorRunning: true,
    api,
  });
  assert.ok(html.includes('本机部署程序'), '缺本机程序分区');
  assert.ok(html.includes('Demo App'), '分区未使用 listApps 数据');
  assert.ok(html.includes('v1.2.3'), '缺版本');
  assert.ok(html.includes('运行中'), '缺真实 running 态');
  assert.match(html, /data-testid="local-app-log-app-1-0"/);
  assert.ok(!html.includes('/secret'), '绝对路径不得 leaking 到 UI');
});

await test('P1 running 未知/executor 未响应时禁用启停并给指引', async () => {
  assert.equal(connApi.runningStateOf({ 'dep-1': { running: true } }, 'dep-1', true), 'running');
  assert.equal(connApi.runningStateOf({}, 'dep-1', false), 'unknown');
  assert.equal(connApi.runningStateOf({}, 'dep-1', null), 'unknown');
  assert.equal(connApi.canControlDeployedApp({ executorRunning: false, hasControl: true, busy: false }), false);
  assert.equal(connApi.canControlDeployedApp({ executorRunning: true, hasControl: true, busy: false }), true);

  const down = renderPanel({
    initialDeployedApps: DEPLOYED,
    initialExecutorRunning: false,
  });
  assert.ok(down.includes('本机 executor 未运行'), '缺 executor 未运行指引');
  const start = down.match(/<button[^>]*data-testid="local-app-start-app-1-0"[^>]*>/);
  const stop = down.match(/<button[^>]*data-testid="local-app-stop-app-1-0"[^>]*>/);
  assert.ok(start && /disabled/.test(start[0]), '启动按钮必须禁用');
  assert.ok(stop && /disabled/.test(stop[0]), '停止按钮必须禁用');

  const noBridge = renderPanel({
    initialDeployedApps: DEPLOYED,
    initialExecutorRunning: true,
    api: makeApi({
      localAgentStartApp: undefined,
      localAgentStopApp: undefined,
    }),
  });
  assert.match(noBridge, /data-testid="connection-local-apps-control-missing"/);
  const disabled = noBridge.match(/<button[^>]*data-testid="local-app-start-app-1-0"[^>]*>/);
  assert.ok(disabled && /disabled/.test(disabled[0]), '缺桥时按钮不得可点');
});

await test('P1 定位到此设备：行内展开详情卡且保留 console 入口', async () => {
  const html = renderPanel({
    initialPrograms: [PROGRAM],
    initialFocusedProgramId: 'e-1',
  });
  assert.match(html, /data-testid="connection-locate-e-1"/);
  assert.match(html, /data-testid="connection-detail-e-1"/);
  assert.ok(html.includes('设备详情'), '定位后未展开详情卡');
  assert.ok(html.includes('Office-PC') && html.includes('10.0.0.5:8002'), '详情卡缺名称/地址');
  assert.match(html, /data-testid="connection-copy-id-e-1"/);
  assert.match(html, /data-testid="connection-console-locate-e-1"/);
  assert.match(html, /data-testid="connection-open-console"/);

  dispatched.length = 0;
  panel.locateExecutor('e-1', PROGRAM.address);
  assert.equal(dispatched.length, 1);
  assert.deepEqual(dispatched[0].detail, { tab: 'console', executorId: 'e-1' });
});

await test('R30 i18n：connection-api 错误兜底随 locale 切换', async () => {
  followupLocaleStub = 'zh';
  await assert.rejects(
    () => connApi.listLocalPrograms(makeApi({ listLocalPrograms: async () => ({ ok: true, data: { items: [] } }) })),
    /中台程序列表响应不是数组/,
    'zh 错误兜底逐字不变',
  );
  await assert.rejects(
    () => connApi.getConnectionStatus(makeApi({ getConnectionStatus: async () => ({ ok: false, error: '' }) })),
    /连接状态读取失败/,
    'zh 连接状态读取失败兜底',
  );
  followupLocaleStub = 'en';
  await assert.rejects(
    () => connApi.listLocalPrograms(makeApi({ listLocalPrograms: async () => ({ ok: true, data: { items: [] } }) })),
    /not an array/,
    'en 错误兜底为英文',
  );
  await assert.rejects(
    () => connApi.getConnectionStatus(makeApi({ getConnectionStatus: async () => ({ ok: false, error: '' }) })),
    /Failed to read connection status/,
    'en 连接状态读取失败兜底',
  );
  assert.equal(followupTexts.tFollowForLocale('zh', 'followup.conn.unknownState'), '未知');
  assert.equal(followupTexts.tFollowForLocale('en', 'followup.conn.unknownState'), 'Unknown');
  connApi.setConnStatusLocale('en');
  assert.equal(connApi.connectionUnknownLabel(), 'Unknown', '未知态 en 覆盖仍生效');
  connApi.setConnStatusLocale('zh');
  assert.equal(connApi.connectionUnknownLabel(), '未知', '未知态 zh');
  connApi.setConnStatusLocale(null);
  assert.equal(connApi.connectionUnknownLabel(), 'Unknown', '无覆盖时跟随真实 locale（en）');
  followupLocaleStub = 'zh';
  assert.equal(connApi.connectionUnknownLabel(), '未知', '无覆盖时跟随真实 locale（zh）');
  const zhKeys = Object.keys(followupTexts.FOLLOWUP_TEXTS_ZH).sort();
  const enKeys = Object.keys(followupTexts.FOLLOWUP_TEXTS_EN).sort();
  assert.deepEqual(zhKeys, enKeys, 'followup-texts zh/en 键集成对');
  for (const key of zhKeys) {
    assert.ok(typeof followupTexts.FOLLOWUP_TEXTS_ZH[key] === 'string' && followupTexts.FOLLOWUP_TEXTS_ZH[key].length > 0, `zh ${key} 非空`);
    assert.ok(typeof followupTexts.FOLLOWUP_TEXTS_EN[key] === 'string' && followupTexts.FOLLOWUP_TEXTS_EN[key].length > 0, `en ${key} 非空`);
  }
});

await test('文案 zh/en 键位成对', () => {
  const src = readFileSync(resolve(here, 'texts-connect.ts'), 'utf8');
  const keys = (block) => [...block.matchAll(/^\s+'([A-Za-z0-9.]+)':/gm)].map((m) => m[1]);
  const zh = keys(src.slice(src.indexOf('const ZH'), src.indexOf('const EN')));
  const en = keys(src.slice(src.indexOf('const EN')));
  assert.deepEqual(zh, en, 'zh/en 文案键位必须逐字成对');
});

globalThis.CustomEvent = NativeCustomEvent;
console.log(`connection-state selftest ok (${passed} cases)`);
