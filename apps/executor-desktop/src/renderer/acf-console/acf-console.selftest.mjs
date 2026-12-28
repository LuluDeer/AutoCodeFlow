/**
 * AcfConsole renderer 纯函数自检（单文件，node 直接运行）。
 *
 * 覆盖：状态机分支、脱敏 session 视图、列表排序/状态标签、信封归一、api 守卫。
 * 不跑 tsc/vite/jest，不做全量编译；只用 TypeScript  transpileModule 逐文件求值。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { createUiStub, createLucideStub } from '../local-agent/selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const rendererRoot = resolve(here, '..');

function loadTsModule(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`acf-console selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
}

const ipcError = loadTsModule(resolve(rendererRoot, 'ipc-error.ts'));
const vm = loadTsModule(resolve(here, 'view-model.ts'));
const i18nStub = { createCfgTexts: () => (key) => key, resolveRendererLocale: () => 'zh' };
const api = loadTsModule(resolve(here, 'api.ts'), {
  '../ipc-error': ipcError,
  '../i18n': i18nStub,
  './view-model': vm,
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
async function asyncTest(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}
async function rejects(promise, pattern) {
  try {
    await promise;
  } catch (err) {
    check(pattern.test(err instanceof Error ? err.message : String(err)), `错误信息不匹配：${err}`);
    return;
  }
  throw new Error('期望 Promise reject，实际 resolved');
}

// ── 1. 状态机三分支 + 过期回落 ─────────────────────────────────────
test('状态机：未配置 → 登录 → 就绪，过期会话回落登录', () => {
  const now = 1_700_000_000_000;
  const session = { username: 'alice', role: 'admin', expiresAt: now + 60_000, authenticated: true };
  check(vm.consoleStageOf({ adminApiUrl: '', session, now }) === 'unconfigured', '未配置应引导设置');
  check(vm.consoleStageOf({ adminApiUrl: '   ', session, now }) === 'unconfigured', '空白地址视为未配置');
  check(vm.consoleStageOf({ adminApiUrl: 'http://localhost:3000', session: null, now }) === 'login', '无会话应登录');
  check(vm.consoleStageOf({ adminApiUrl: 'http://localhost:3000', session, now }) === 'ready', '有效会话应就绪');
  check(vm.consoleStageOf({ adminApiUrl: 'http://localhost:3000', session, now: now + 60_001 }) === 'login', '过期会话应重新登录');
});

// ── 2. 脱敏 session 视图判据 ────────────────────────────────────────
test('脱敏视图：仅四字段，token/refresh/password 不进渲染层', () => {
  const raw = {
    username: ' alice ',
    role: 'admin',
    expiresAt: 1_700_000_060_000,
    authenticated: true,
    accessToken: 'SECRET_ACCESS',
    refreshToken: 'SECRET_REFRESH',
    password: 'SECRET_PW',
  };
  const view = vm.sanitizeSessionView(raw);
  check(view !== null, '已登录视图不应为 null');
  check(JSON.stringify(Object.keys(view).sort()) === JSON.stringify(['authenticated', 'expiresAt', 'role', 'username']), '视图字段白名单被破坏');
  check(!JSON.stringify(view).includes('SECRET'), '视图泄漏了 token/密码');
  check(vm.sanitizeSessionView(null) === null, '未登录 data:null 应归一为 null');
  check(vm.sanitizeSessionView({ ...raw, authenticated: false }) === null, 'authenticated:false 应归一为 null');
  check(vm.isSessionExpired(view, 1_700_000_060_001), '过期判据错误');
});

// ── 3. 审批排序 + 状态标签 ──────────────────────────────────────────
test('审批：按创建时间升序，非法时间落底；状态标签收敛', () => {
  const items = [
    { sessionId: 's2', key: 'b', createdAt: '2026-01-02T00:00:00Z', status: 'denied' },
    { sessionId: 's1', key: 'a', createdAt: 'bad-date', status: 'pending' },
    { sessionId: 's0', key: 'a', createdAt: '2026-01-01T00:00:00Z', status: 'granted' },
  ];
  const views = vm.toApprovalViews({ items }, 'bad list');
  check(views.map((v) => v.sessionId).join(',') === 's0,s2,s1', '审批排序错误');
  check(vm.approvalStatusToken('consumed') === 'granted', 'consumed 应投影为已允许');
  check(vm.approvalStatusToken('rejected') === 'denied', 'rejected 应投影为已拒绝');
  check(vm.approvalStatusToken('??') === 'unknown', '未知状态不得伪造');
  check(views[0].identity.includes('s0'), '审批 identity 应含会话 ID');
});

// ── 4. SOP / 执行器 / 项目排序与状态标签 ────────────────────────────
test('列表：SOP 倒序、执行器在线优先、项目倒序；草稿状态可识别', () => {
  const sops = vm.toSopDraftViews([
    { id: 'sop-1', title: 'Old', currentVersion: '1.2.0', updatedAt: '2026-01-01T00:00:00Z', status: 'published' },
    { id: 'sop-2', title: 'New', currentVersion: null, updatedAt: '2026-02-01T00:00:00Z', status: 'draft' },
  ], 'bad sops');
  check(sops.map((s) => s.id).join(',') === 'sop-2,sop-1', 'SOP 应按更新时间倒序');
  check(vm.sopStatusToken('draft') === 'draft' && vm.sopStatusToken('archived') === 'deprecated', 'SOP 状态标签错误');

  const executors = vm.toExecutorViews([
    { id: 'e1', name: 'Zeta', status: 'offline' },
    { id: 'e2', name: 'Alpha', status: 'online' },
  ], 'bad executors');
  check(executors.map((e) => e.id).join(',') === 'e2,e1', '在线执行器应排前');
  check(vm.executorStatusToken('running') === 'online' && vm.executorStatusToken('disconnected') === 'offline', '执行器状态标签错误');

  const projects = vm.toProjectViews({ items: [
    { id: 'p1', name: 'A', updatedAt: '2026-01-01T00:00:00Z' },
    { id: 'p2', name: 'B', updatedAt: '2026-03-01T00:00:00Z' },
  ] }, 'bad projects');
  check(projects.map((p) => p.id).join(',') === 'p2,p1', '项目应按更新时间倒序');
});

// ── 5. 信封/列表守卫与配置值格式化 ──────────────────────────────────
test('信封：ok:false 抛主进程消息；裸数组/{items} 均归一；配置值只读格式化', () => {
  let threw = false;
  try { vm.expectOk({ ok: false, error: '权限不足' }, 'fallback'); } catch (err) {
    threw = err instanceof Error && err.message.includes('权限不足');
  }
  check(threw, 'ok:false 不得吞掉主进程错误');
  check(vm.readList([1, 2], 'bad').length === 2, '裸数组应归一');
  check(vm.readList({ items: [1, 2] }, 'bad').length === 2, '{items} 应归一');
  threw = false;
  try { vm.readList({ data: [] }, 'bad list'); } catch { threw = true; }
  check(threw, '非法列表形态应抛错');
  check(vm.formatConfigValue({ a: 1 }).includes('"a"'), '对象应 pretty JSON');
  check(vm.formatConfigValue(null) === '—', 'null 应显式占位');
});

// ── 6. api 守卫：缺方法只 reject，不同步抛；错误不吞 ────────────────
await asyncTest('api：桥缺失/信封错误均可读，getSession 脱敏且不保留 token', async () => {
  globalThis.window = {};
  let syncThrew = false;
  let pending;
  try { pending = api.login({ username: 'u', password: 'p' }); } catch { syncThrew = true; }
  check(!syncThrew, '桥方法缺失时不得同步抛（StatusWindow.tsx:261 事故）');
  await rejects(pending, /acfConsole\.error\.bridgeMissing/);

  const base = { ok: true, data: null };
  globalThis.window = { electronAPI: { acfConsole: {
    login: async () => ({ ok: true, data: { accessToken: 'LEAK' } }),
    logout: async () => base,
    getSession: async () => ({ ok: true, data: {
      username: 'alice', role: 'admin', expiresAt: Date.now() + 1000,
      authenticated: true, accessToken: 'LEAK', refreshToken: 'LEAK',
    } }),
    listPendingApprovals: async () => ({ ok: false, error: 'no permission' }),
    decideApproval: async () => base,
    listSopDrafts: async () => base,
    publishSop: async () => base,
    assignSop: async () => base,
    listExecutors: async () => base,
    listProjects: async () => base,
    getSystemConfig: async () => base,
  } } };

  check(api.isAcfConsoleBridgeAvailable(), '全方法齐备时桥应可用');
  check((await api.login({ username: 'u', password: 'p' })) === undefined, 'login 不应把返回 data 暴露给渲染层');
  const session = await api.getSession();
  check(session && session.username === 'alice', 'getSession 应返回脱敏视图');
  check(!JSON.stringify(session).includes('LEAK'), 'getSession 不得泄漏 token');
  await rejects(api.listPendingApprovals(), /no permission/);

  globalThis.window = {};
  check(!api.isAcfConsoleBridgeAvailable(), '无桥时应显式不可用');
  delete globalThis.window;
});

// ── 6b. EN-04：内部错误码不直出，四分区兜底文案走双语键 ─────────────────
test('EN-04：acf_console_failed 映射为可读兜底，api.ts 无中文硬编码', () => {
  check(api.acfErrorMessage(new Error('acf_console_failed'), 'acfConsole.load.approvals.error') === 'acfConsole.load.approvals.error',
    'acf_console_failed 必须映射到 i18n 兜底键');
  check(api.acfErrorMessage(new Error('permission denied'), 'acfConsole.load.approvals.error') === 'permission denied',
    '业务错误必须原样保留');
  const apiCode = readFileSync(resolve(here, 'api.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  check(!/[\u4e00-\u9fff]/.test(apiCode), 'api.ts 非注释代码不得含中文硬编码');
  const consolePage = [
    ['pages', 'AcfConsole.tsx'],
    ['acf-console', 'use-console-actions.ts'],
    ['acf-console', 'use-console-sections.ts'],
    ['acf-console', 'console-helpers.ts'],
  ].map((p) => readFileSync(resolve(rendererRoot, ...p), 'utf8')).join('\n');
  for (const section of ['approvals', 'sops', 'executors', 'projects']) {
    check(consolePage.includes(`acfConsole.load.${section}.error`), `AcfConsole 四分区缺少 ${section} 可读兜底键`);
  }
  check(consolePage.includes('api.acfErrorMessage'), 'AcfConsole 未接线内部错误码映射');
});

// ── 7. 双语文案成对（静态源码判据） ─────────────────────────────────
test('i18n：workbench-texts zh/en 键位与顺序一致', () => {
  const src = readFileSync(resolve(rendererRoot, 'workbench-texts.ts'), 'utf8');
  const zhStart = src.indexOf('  zh: {');
  const enStart = src.indexOf('  en: {');
  check(zhStart !== -1 && enStart !== -1, '缺少 zh/en 表');
  const keys = (block) => [...block.matchAll(/^    '([A-Za-z0-9.]+)':/gm)].map((m) => m[1]);
  const zh = keys(src.slice(zhStart, enStart));
  const en = keys(src.slice(enStart));
  check(zh.length > 0 && zh.join('\n') === en.join('\n'), 'zh/en 键位不对齐');
  check(zh.includes('shell.tab.console') && zh.includes('acfConsole.approval.title'), '缺少新增文案键');
  check(zh.includes('acfConsole.intro.title') && en.includes('acfConsole.intro.title'), 'Console 价值区文案必须 zh/en 成对');
  check(zh.includes('acfConsole.intro.note') && en.includes('acfConsole.intro.note'), 'Console 价值区说明必须 zh/en 成对');
});

// ── 8. D3 设备：排序 + source 标签映射 ───────────────────────────────
test('D3 设备：toMyDeviceViews 排序（在线优先→login 优先→名称）且 source 归一', () => {
  const rows = [
    { id: 'd-off', name: 'A-off', address: 'a1', status: 'offline', source: 'login' },
    { id: 'd-dir', name: 'B-dir', address: 'b1', status: 'online', source: 'direct' },
    { id: 'd-log', name: 'C-log', address: 'c1', status: 'online', source: 'login' },
    { id: 'd-dirty', name: 'D', source: 'ROOT' },
    { id: '', name: 'no-id' },
  ];
  const views = vm.toMyDeviceViews(rows, 'bad devices');
  check(views.map((v) => v.id).join(',') === 'd-log,d-dir,d-dirty,d-off', '设备排序错误');
  check(vm.deviceSourceToken('LOGIN') === 'login' && vm.deviceSourceToken('DIRECT') === 'direct', 'source 归一错误');
  check(vm.deviceSourceToken('ROOT') === 'unknown', '脏 source 不得伪造');
  check(views.find((v) => v.id === 'd-dir').source === 'direct', 'direct 来源丢失');
  check(views.length === 4, '缺 id 的脏行应剔除');
});

// ── 9. D3 设备：source/binding 文案 zh/en 成对 ────────────────────────
test('D3 文案：DEVICE_TEXTS zh/en 键位逐字一致', () => {
  const zh = Object.keys(vm.DEVICE_TEXTS.zh);
  const en = Object.keys(vm.DEVICE_TEXTS.en);
  check(zh.length >= 20 && zh.join('\n') === en.join('\n'), '设备文案 zh/en 键位不对齐');
  const dtZh = vm.createDeviceTexts('zh');
  const dtEn = vm.createDeviceTexts('en');
  check(dtZh('device.source.login') === '登录注册' && dtEn('device.source.login') === 'Login', 'source 文案错误');
  check(dtZh('not.a.key') === 'not.a.key', '缺键应回退键名');
});

// ── 10. D3 设备：绑定申请状态判据（repeat 只表示已存在，阶段看 status）─
test('D3 绑定状态：裸 data 与 {ok,data} 信封同判据，repeat 不等于 pending', () => {
  check(vm.bindingRequestToken(null) === 'none', '空值应为 none');
  check(vm.bindingRequestToken({ status: 'pending', repeat: true }) === 'pending', 'pending 应识别');
  check(vm.bindingRequestToken({ status: 'granted', repeat: true }) === 'granted', 'granted 优先于 repeat');
  check(vm.bindingRequestToken({ status: 'denied' }) === 'denied', 'denied 应识别');
  check(vm.bindingRequestToken({ status: 'expired' }) === 'expired', 'expired 应识别');
  check(vm.bindingRequestToken({ repeat: true }) === 'pending', '无 status 但 repeat=true 按待审');
  check(vm.bindingRequestToken({ ok: true, data: { status: 'approved' } }) === 'granted', '信封 granted 应识别');
  check(vm.bindingRequestToken({ ok: false, error: 'x' }) === 'none', '失败信封不应伪造状态');
});

// ── 11. D3 api 守卫：三方法缺桥时只 reject 不崩树 ──────────────────────
await asyncTest('D3 api：registerForUser/listMyExecutors/requestBinding 缺方法与信封错误可读', async () => {
  globalThis.window = { electronAPI: { acfConsole: {} } };
  check(!api.isAcfConsoleBridgeAvailable(), '缺老方法时整桥应不可用');
  for (const call of [
    () => api.registerForUser({ appName: 'a', address: 'b' }),
    () => api.listMyExecutors(),
    () => api.requestBinding({ executorId: 'd-1' }),
  ]) {
    let syncThrew = false;
    let pending;
    try { pending = call(); } catch { syncThrew = true; }
    check(!syncThrew, '桥方法缺失不得同步抛');
    await rejects(pending, /acfConsole\.error\.bridgeMissing/);
  }
  const ok = { ok: true, data: [] };
  globalThis.window = { electronAPI: { acfConsole: {
    login: async () => ok, logout: async () => ok, getSession: async () => ({ ok: true, data: null }),
    listPendingApprovals: async () => ok, decideApproval: async () => ok, listSopDrafts: async () => ok,
    publishSop: async () => ok, assignSop: async () => ok, listExecutors: async () => ok,
    listProjects: async () => ok, getSystemConfig: async () => ok,
    registerForUser: async () => ({ ok: true, data: { executor: { id: 'd-1' } } }),
    listMyExecutors: async () => ok,
    requestBinding: async () => ({ ok: false, error: 'conflict' }),
  } } };
  check(api.isAcfConsoleBridgeAvailable(), '老方法齐备即桥可用（新三方法不进 REQUIRED）');
  const reg = await api.registerForUser({ appName: 'a', address: 'b' });
  check(reg.executor.id === 'd-1', '注册应透传 data');
  await rejects(api.requestBinding({ executorId: 'd-1' }), /conflict/);
  await rejects(api.registerForUser({ appName: '', address: 'b' }), /acfConsole\.error\.requiredField/);
  delete globalThis.window;
});

// ── FR-10：网络错误归类与面向用户的改写（正例/反例/双语/端到端接线）──────
test('FR-10 判据：网络类失败命中，业务错误不误判', () => {
  for (const sample of [
    '网络请求失败：fetch failed',
    '网络请求失败：fetch failed',
    '网络请求失败：connect ECONNREFUSED 127.0.0.1:3001',
    '网络请求失败：read ECONNRESET',
    '请求超时 (15000ms)',
    'getaddrinfo ENOTFOUND admin.example.com',
  ]) {
    check(vm.isConsoleNetworkError(sample), `网络类失败未命中：${sample}`);
  }
  // 业务错误（含会话失效）绝不能归成网络问题——否则「密码错误」会被说成「连不上」
  for (const sample of [
    '用户名或密码错误', 'HTTP 401', 'HTTP 403', 'HTTP 500',
    '管理面返回 code=40001', '权限不足', '登录态已失效，请重新登录',
    '登录已失效，请重新登录', '用户名/密码缺失', '管理面地址未配置',
    '登录响应缺少 accessToken/refreshToken', 'invalid login payload',
    'acf_console_failed', '未登录或会话已失效', 'conflict', 'no permission',
  ]) {
    check(!vm.isConsoleNetworkError(sample), `业务错误被误判成网络类：${sample}`);
  }
});

test('FR-10 改写：网络错误只换文案，业务错误/空值原样', () => {
  const zh = vm.CONSOLE_NETWORK_ERROR_TEXTS.zh;
  const en = vm.CONSOLE_NETWORK_ERROR_TEXTS.en;
  check(zh.includes('平台地址') && zh.includes('中台服务'), 'zh 文案必须指向平台地址与服务');
  check(/platform URL/i.test(en) && /service/i.test(en), 'en 文案必须指向平台地址与服务');
  check(vm.consoleErrorText('网络请求失败：fetch failed', 'fb', 'zh') === zh, 'zh 改写不正确');
  check(vm.consoleErrorText('网络请求失败：fetch failed', 'fb', 'en') === en, 'en 改写不正确');
  check(vm.consoleErrorText('用户名或密码错误', 'fb', 'zh') === '用户名或密码错误', '业务错误不得改写');
  check(vm.consoleErrorText('   ', 'fb', 'zh') === 'fb', '空文案应回退 fallback');
});

test('FR-10 双语：DEVICE_TEXTS 与 texts-connect 文案逐字成对', () => {
  const tc = readFileSync(resolve(rendererRoot, 'local-agent', 'texts-connect.ts'), 'utf8');
  check(tc.includes(`'connection.error.network': '${vm.CONSOLE_NETWORK_ERROR_TEXTS.zh}'`),
    'texts-connect zh 与 view-model 内联文案不一致');
  check(tc.includes(`'connection.error.network': '${vm.CONSOLE_NETWORK_ERROR_TEXTS.en}'`),
    'texts-connect en 与 view-model 内联文案不一致');
  // 按钮提示要讲用途并与工位划界
  check(vm.DEVICE_TEXTS.zh['device.register.hint'].includes('接收中台') &&
    vm.DEVICE_TEXTS.zh['device.register.hint'].includes('无关'), '注册按钮缺用途/划界说明');
  check(/tasks/i.test(vm.DEVICE_TEXTS.en['device.register.hint']), 'en 注册按钮缺用途说明');
});

await asyncTest('FR-10 端到端：登录信封的网络错误改写成用户文案，业务错误原样', async () => {
  globalThis.window = { electronAPI: { acfConsole: {
    login: async () => ({ ok: false, error: '网络请求失败：fetch failed' }),
  } } };
  await rejects(api.login({ username: 'u', password: 'p' }),
    /无法连接到中台.*平台地址.*中台服务.*本机网络/);
  globalThis.window = { electronAPI: { acfConsole: {
    login: async () => ({ ok: false, error: '用户名或密码错误' }),
  } } };
  await rejects(api.login({ username: 'u', password: 'p' }), /用户名或密码错误/);
  delete globalThis.window;
});

// ── 12. D3 envelope 归一：合法 data 读取 / 缺 data 抛 / ok:false 透传错误 ─
test('D3 envelope：readEnvelopeData 归一三分支', () => {
  check(Array.isArray(vm.readEnvelopeData({ ok: true, data: [] }, 'fallback')), 'data 应透传');
  let threw = false;
  try { vm.readEnvelopeData({ ok: true }, 'fallback'); } catch (e) {
    threw = e instanceof Error && e.message.includes('缺少 data');
  }
  check(threw, '缺 data 应抛');
  threw = false;
  try { vm.normalizeEnvelope({ ok: false, error: 'no permission' }, 'fallback'); } catch (e) {
    threw = e instanceof Error && e.message.includes('no permission');
  }
  check(threw, 'ok:false 应透传主进程错误');
});

// ── R3-UX：Round3 三处体验修复的四条纯判据 ─────────────────────────────
{
  const rd = (...p) => readFileSync(resolve(rendererRoot, ...p), 'utf8');
  const lt = rd('local-agent', 'texts.ts');
  const ins = rd('local-agent', 'components', 'InspectorShell.tsx');
  const wt = rd('workbench-texts.ts');
  const cs = rd('pages', 'AcfConsole.tsx');
  const pi = rd('acf-console', 'components', 'PlatformIntro.tsx');
  const { concurrencyGauge } = await import('../concurrency-gauge.ts');
  check(concurrencyGauge(3, undefined).known === false && concurrencyGauge(3, undefined).state === 'unknown', 'P1：config 缺失时并发表上限未知');
  check(lt.includes("'localWb2.capability.connected': '已连接中台 · 可用中台模型、自动领取任务、自动留存执行证据'") && lt.includes("'localWb2.capability.offline': '离线模式 · 连接中台后可解锁这些能力'") && !/relay LLM|SOP 指派|产物上报|relay 选项/.test(lt) && ins.includes("lt('localWb2.capability.connected')"), 'P2：能力区必须是业务价值句且无技术术语');
  const login = cs.slice(cs.indexOf("{stage === 'login' ?"), cs.indexOf("{stage === 'ready' ?"));
  check(login.includes('<PlatformIntro />') && pi.includes('data-platform-intro="visible"'), 'P2：Console 登录态必须渲染右侧价值区');
  const z = wt.indexOf('  zh: {'), e = wt.indexOf('  en: {'), keys = (b) => [...b.matchAll(/^    '([A-Za-z0-9.]+)':/gm)].map((m) => m[1]);
  const zk = keys(wt.slice(z, e)), ek = keys(wt.slice(e));
  check(zk.length > 0 && zk.join('\n') === ek.join('\n') && ['acfConsole.intro.title', 'acfConsole.intro.desc', 'acfConsole.intro.note'].every((k) => zk.includes(k) && ek.includes(k)), 'P2：价值区 zh/en 键位必须成对');
}

// ── R19：会话失效判据 + 两处 catch 接线（消除 renderer「假已登录」）────
{
  const catchBody = (src, fnStart) => {
    const start = src.indexOf(fnStart);
    check(start !== -1, `缺少函数 ${fnStart}`);
    const at = src.indexOf('catch (err) {', start);
    check(at !== -1, `${fnStart} 缺少 catch 分支`);
    const end = src.indexOf('} finally {', at);
    check(end !== -1, `${fnStart} 的 catch 未接到 finally`);
    return src.slice(at, end);
  };

  test('R19 判据：中文失效文案（登录态已失效 / 请重新登录）命中', () => {
    check(vm.isAuthInvalidationError(new Error('登录态已失效，请重新登录')), '中文失效 Error 应命中');
    check(vm.isAuthInvalidationError('登录态已失效'), '纯字符串失效文案应命中');
    check(vm.isAuthInvalidationError('会话过期，请重新登录'), '请重新登录应命中');
  });

  test('R19 判据：英文 unauthorized / 401 大小写不敏感', () => {
    check(vm.isAuthInvalidationError(new Error('UNAUTHORIZED')), '大写 UNAUTHORIZED 应命中');
    check(vm.isAuthInvalidationError('Unauthorized: token expired'), '混合大小写应命中');
    check(vm.isAuthInvalidationError(new Error('HTTP 401')), '401 状态码应命中');
    check(vm.isAuthInvalidationError('401 Unauthorized'), '401 + 英文应命中');
  });

  test('R19 判据：Error / 字符串 / 带 message 对象同判据', () => {
    check(vm.isAuthInvalidationError({ message: '登录态已失效' }), '带 message 的对象应命中');
    check(vm.isAuthInvalidationError({ message: 'unauthorized' }), '对象 message 应大小写不敏感');
    check(vm.isAuthInvalidationError(new Error(
      "Error invoking remote method 'acfConsole:decideApproval': Error: Unauthorized",
    )), 'IPC 包装后的失效错误应命中');
  });

  test('R19 反例：普通网络/业务错误不触发登出，且改写文案固定', () => {
    for (const sample of [
      new Error('网络超时，请稍后重试'), '权限不足', new Error('审批提交失败'),
      '500 Internal Server Error', null, undefined, {}, 401,
    ]) {
      check(!vm.isAuthInvalidationError(sample), `普通错误不得误判：${String(sample)}`);
    }
    check(vm.AUTH_INVALIDATION_MESSAGE === '登录已失效，请重新登录', '失效改写文案不对');
  });

  test('R19 接线：runRowAction catch 识别失效并原位改写行错误', () => {
    const src = [
      ['pages', 'AcfConsole.tsx'],
      ['acf-console', 'use-console-sections.ts'],
    ].map((p) => readFileSync(resolve(rendererRoot, ...p), 'utf8')).join('\n');
    const body = catchBody(src, 'async function runRowAction');
    check(body.includes('isAuthInvalidationError(err)'), 'runRowAction catch 未调用失效判据');
    check(body.includes('refreshInvalidatedSession(setSession)'), 'runRowAction catch 未回读会话');
    check(body.includes('authMessage ?? message') && body.includes('setRowErrors'), 'runRowAction 未原位改写错误');
  });

  test('R19 接线：loadSection catch 识别失效并原位改写分区错误', () => {
    const src = [
      ['pages', 'AcfConsole.tsx'],
      ['acf-console', 'use-console-sections.ts'],
    ].map((p) => readFileSync(resolve(rendererRoot, ...p), 'utf8')).join('\n');
    const body = catchBody(src, 'async function loadSection');
    check(body.includes('isAuthInvalidationError(err)'), 'loadSection catch 未调用失效判据');
    check(body.includes('refreshInvalidatedSession(setSession)'), 'loadSection catch 未回读会话');
    check(body.includes('authMessage ?? message') && body.includes('setSectionErrors'), 'loadSection 未原位改写错误');
  });

  test('R19 回退：仅 getSession 明确 null 才 setSession(null)，主函数同步刷新', () => {
    const src = [
      ['pages', 'AcfConsole.tsx'],
      ['acf-console', 'use-console-actions.ts'],
      ['acf-console', 'console-helpers.ts'],
    ].map((p) => readFileSync(resolve(rendererRoot, ...p), 'utf8')).join('\n');
    const vmSrc = readFileSync(resolve(here, 'view-model.ts'), 'utf8');
    check(src.includes('setSession(null)'), '缺少 setSession(null)：状态机不会回退登录分区');
    check(src.includes('AUTH_INVALIDATION_MESSAGE') && src.includes('isAuthInvalidationError'), '主函数未接纯函数/改写文案');
    check(/await api\.getSession\(\)/.test(src) && !/await api\.getSession\(\)/.test(vmSrc), '会话回读应在页面 helper，纯函数层保持无副作用');
    check(vm.consoleStageOf({ adminApiUrl: 'http://x', session: null }) === 'login', 'null session 必须回退登录分区');
  });
}

  // ── CN-01：记住用户名——白名单字段、默认关、宽松输入拒绝、密码不落盘 ──────
  const loadTsxModule = (file, deps = {}) => {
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
      throw new Error(`CN-01 selftest: ${file} 出现未注入依赖 ${spec}`);
    });
    return mod.exports;
  };
  const loginPanel = loadTsxModule(resolve(here, 'components', 'LoginPanel.tsx'), {
    react: {},
    '../../i18n': { getRendererLocale: () => 'zh' },
    './shared': { ErrorBar: () => null, t: (key) => key },
    '../../ui': createUiStub(() => undefined),
    'lucide-react': createLucideStub(() => undefined),
  });
  const {
    REMEMBERED_USERNAME_KEY: REMEMBER_KEY,
    sanitizeRememberedUsername: sanitizeUser,
    readRememberedUsername: readUser,
    writeRememberedUsername: writeUser,
  } = loginPanel;
  const fakeStore = (initial = {}) => {
    const map = new Map(Object.entries(initial));
    return {
      map,
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => { map.set(k, String(v)); },
      removeItem: (k) => { map.delete(k); },
    };
  };

  test('CN-01：白名单键固定，默认关（无存储/无桥不带入用户名）', () => {
    check(REMEMBER_KEY === 'acfConsole.rememberedUsername', '记住用户名键必须是白名单字段');
    check(readUser(fakeStore()) === '', '空存储不得带入用户名');
    check(readUser(null) === '', 'localStorage 不可用不得带入用户名');
  });

  test('CN-01：非字符串 / 超长 / 控制字符拒绝带入，合法值 trim', () => {
    for (const bad of [123, null, undefined, {}, [], '   ']) {
      check(sanitizeUser(bad) === '', `非法值不得带入：${String(bad)}`);
    }
    check(sanitizeUser('a'.repeat(129)) === '', '超过 128 字符不得带入');
    check(sanitizeUser('ok'.repeat(64)) === 'ok'.repeat(64), '128 字符边界内保留');
    check(sanitizeUser('bad\u0001name') === '', '控制字符不得带入');
    check(sanitizeUser('  alice  ') === 'alice', '合法值 trim 后保留');
  });

  test('CN-01：勾选写入、取消移除，密码不落盘', () => {
    const store = fakeStore();
    writeUser('alice', true, store);
    check(store.getItem(REMEMBER_KEY) === 'alice', '勾选后写入用户名');
    check([...store.map.keys()].every((k) => k === REMEMBER_KEY), '只写白名单键');
    writeUser('p@ssw0rd', false, store);
    check(store.getItem(REMEMBER_KEY) === null, '取消勾选移除白名单键');
    check(![...store.map.values()].some((v) => /p@ssw0rd/.test(v)), '密码绝不落盘');
  });

  test('CN-01：存储超长值不带入；读写抛错静默降级', () => {
    check(readUser(fakeStore({ [REMEMBER_KEY]: 'x'.repeat(200) })) === '', '超长存储值不得带入');
    const denied = {
      getItem() { throw new Error('denied'); },
      setItem() { throw new Error('quota'); },
      removeItem() { throw new Error('denied'); },
    };
    check(readUser(denied) === '', '读取失败不得带入');
    let threw = false;
    try { writeUser('alice', true, denied); } catch { threw = true; }
    check(!threw, '写入失败应静默降级');
  });

  test('CN-01 接线：登录成功后写白名单键；退出密码始终清空，仅未勾选清用户名', () => {
    const src = [
      ['pages', 'AcfConsole.tsx'],
      ['acf-console', 'use-console-actions.ts'],
      ['acf-console', 'use-console-sections.ts'],
    ].map((p) => readFileSync(resolve(rendererRoot, ...p), 'utf8')).join('\n');
    const login = src.slice(src.indexOf('async function submitLogin()'), src.indexOf('async function logout()'));
    const logout = src.slice(src.indexOf('async function logout()'), src.indexOf('async function runRowAction'));
    check(/writeRememberedUsername\(name, rememberUsername\)/.test(login), '登录成功后才写白名单键');
    check(/setPassword\(''\)/.test(logout), '退出必须清空密码');
    check(/if \(!rememberUsername\) \{[\s\S]*?setUsername\(''\)/.test(logout), '未勾选退出必须清空用户名');
  });

// ── R388 DK-04：SectionCard error 阻断 children（不叠空态）+ API 内部码收敛 ──
{
  const createElement = (type, props, ...children) => ({
    type: typeof type === 'function' ? (type.name || 'component') : String(type),
    props: props || {},
    children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
  });
  const react = { __esModule: true, createElement, Fragment: Symbol.for('dk.N4.Fragment') };
  react.default = react;
  const sharedUi = loadTsxModule(resolve(here, 'components', 'shared.tsx'), {
    react,
    '../../i18n': { createCfgTexts: () => (key) => key, resolveRendererLocale: () => 'zh' },
    '../../ui': createUiStub(createElement),
    'lucide-react': createLucideStub(createElement),
  });
  const emptyChild = createElement('p', { className: 'acfc-empty', role: 'status' }, '当前没有待处理审批');
  const errorCard = sharedUi.SectionCard({
    title: '待审批', loading: false, error: '无法加载审批记录，请重试。', onRefresh: () => {}, children: emptyChild,
  });
  const errorTree = JSON.stringify(errorCard);
  check(errorTree.includes('"type":"ErrorBar"') && errorTree.includes('无法加载审批记录，请重试。'),
    'DK-04：SectionCard 错误态必须渲染错误条');
  check(!errorTree.includes('acfc-empty'), 'DK-04：SectionCard error != null 时不得渲染空态 children');
  const okCard = sharedUi.SectionCard({
    title: '待审批', loading: false, error: null, onRefresh: () => {}, children: emptyChild,
  });
  check(JSON.stringify(okCard).includes('acfc-empty'), 'DK-04：无错误时 children（正常/空态）必须照常渲染');

  test('DK-04：acfErrorMessage 把内部码映射为业务兜底文案', () => {
    for (const code of ['acf_console_failed', 'local_agent_failed']) {
      check(api.acfErrorMessage(new Error(code), 'acfConsole.device.listFailed') === 'acfConsole.device.listFailed',
        `DK-04：${code} 必须收敛为业务键`);
    }
    check(api.acfErrorMessage(new Error('用户名或密码错误'), 'acfConsole.login.error') === '用户名或密码错误',
      'DK-04：真实业务错误必须原样保留');
  });
}

await asyncTest('DK-04：listMyExecutors 信封内部码不穿透到「我的设备」', async () => {
  const prevWindow = globalThis.window;
  globalThis.window = { electronAPI: { acfConsole: {
    listMyExecutors: async () => ({ ok: false, error: 'acf_console_failed' }),
  } } };
  try {
    await rejects(api.listMyExecutors(), /^acfConsole\.device\.listFailed$/);
  } finally {
    if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
  }
});

// ── 桌面入口接线：员工会话走薄封装 / 旧 preload 回落 / 403-429 终态 ──────────
await asyncTest('node 层配额：渲染层 startEmployeeSession 只传三字段，不传 nodeId/token/设备信息', async () => {
  const prevWindow = globalThis.window;
  let seen;
  globalThis.window = { electronAPI: { acfConsole: {
    startEmployeeSession: async (payload) => { seen = payload; return { ok: true, data: { sessionId: 's-1' } }; },
  } } };
  try {
    const result = await api.startEmployeeSession({ employeeId: 'emp-1', prompt: '  继续  ', title: '  Q4  ' });
    check(result.sessionId === 's-1', '成功回执必须原样透传');
    check(seen.employeeId === 'emp-1' && seen.prompt === '继续' && seen.title === 'Q4',
      'prompt/title 必须去空格后透传');
    check(JSON.stringify(Object.keys(seen).sort()) === JSON.stringify(['employeeId', 'prompt', 'title']),
      '请求体有且仅有 employeeId/prompt/title 三字段');
    for (const banned of ['nodeId', 'token', 'accessToken', 'refreshToken', 'deviceFingerprint', 'fingerprint']) {
      check(!(banned in seen), `渲染层不得携带 ${banned}——全量 nodeId/令牌只由主进程注入`);
    }
  } finally {
    if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
  }
});

await asyncTest('旧 preload 缺薄封装：记 warn + 可读 bridgeMissing，不 fetch / 不造扁平 API', async () => {
  const prevWindow = globalThis.window;
  const prevWarn = console.warn;
  const warnings = [];
  globalThis.window = { electronAPI: {
    acfConsole: {},
    // 即便旧版残留扁平同名方法也不得调用（lead 裁决 C：不开新路径）。
    startEmployeeSession: async () => { throw new Error('legacy flat bridge must not be used'); },
  } };
  console.warn = (...args) => { warnings.push(args.join(' ')); };
  try {
    await rejects(
      api.startEmployeeSession({ employeeId: 'emp-1', prompt: '继续' }),
      /^acfConsole\.error\.bridgeMissing$/,
    );
    check(warnings.length === 1 && /startEmployeeSession.*missing/.test(warnings[0]),
      '旧 preload 缺方法必须留一条可读 warn');
  } finally {
    console.warn = prevWarn;
    if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
  }
});

await asyncTest('403/429 终态：收敛到既有 acf-console 文案且只调用一次，不去掉 nodeId 重试', async () => {
  const prevWindow = globalThis.window;
  try {
    const UUID = '3f2a1b0c-4d5e-6f70-8a91-0b2c3d4e5f60';
    for (const raw of [
      'HTTP 403', 'HTTP 429', '403', '429', 'quota exceeded',
      `员工 ${UUID} 的配额已用尽（dailyRuns：3/3）`,
      `当前用户没有员工 ${UUID} 的有效授权`,
      '请求过于频繁，请稍后再试',
    ]) {
      let calls = 0;
      globalThis.window = { electronAPI: { acfConsole: {
        startEmployeeSession: async () => { calls += 1; return { ok: false, error: raw }; },
      } } };
      await rejects(
        api.startEmployeeSession({ employeeId: 'emp-1', prompt: '继续' }),
        /^acfConsole\.error\.employeeSessionFailed$/,
      );
      check(calls === 1, `403/429（${raw}）只允许调用一次，不得自动重试`);
      check(!api.employeeSessionErrorMessage(new Error(raw)).includes(UUID),
        `403/429（${raw}）不得把员工 UUID 渲染到错误条`);
    }
    // 直接 reject 同样收敛（preload 抛错路径）。
    let rejectCalls = 0;
    globalThis.window = { electronAPI: { acfConsole: {
      startEmployeeSession: async () => { rejectCalls += 1; throw new Error('HTTP 429'); },
    } } };
    await rejects(
      api.startEmployeeSession({ employeeId: 'emp-1', prompt: '继续' }),
      /^acfConsole\.error\.employeeSessionFailed$/,
    );
    check(rejectCalls === 1, 'reject 路径同样不得重试');
  } finally {
    if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
  }
});

await asyncTest('员工会话非限流错误：业务文案原样透出，登录失效走既有 auth 路径', async () => {
  const prevWindow = globalThis.window;
  try {
    for (const [raw, expected] of [
      ['无权限访问该员工', '无权限访问该员工'],
      ['acf_console_failed', 'acfConsole.error.employeeSessionFailed'],
      ['登录态已失效，请重新登录', '登录态已失效，请重新登录'],
    ]) {
      globalThis.window = { electronAPI: { acfConsole: {
        startEmployeeSession: async () => ({ ok: false, error: raw }),
      } } };
      await rejects(
        api.startEmployeeSession({ employeeId: 'emp-1', prompt: '继续' }),
        new RegExp(`^${expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`),
      );
    }
    check(vm.isAuthInvalidationError(new Error('登录态已失效，请重新登录')),
      '登录失效文案必须仍被既有 isAuthInvalidationError 识别，走页面原路径');
    check(!api.isEmployeeSessionLimitError(new Error('该设备已绑定其他账号')),
      '节点绑定失效是终态业务错误，不得误判为限流');
  } finally {
    if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
  }
});

// ── W13：员工会话入口——按钮/三字段/终态不重试/bridgeMissing/成功可见 ──────────
{
  /** 仅够用的 hooks 替身：state 存槽位，重渲染只重置游标（与 rewind-ui 同款）。 */
  const makeHooksReact = () => {
    const slots = [];
    let cursor = 0;
    const createElement = (type, props, ...children) => ({
      type: typeof type === 'function' ? (type.name || 'component') : String(type),
      props: props || {},
      children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
    });
    const react = {
      __esModule: true,
      createElement,
      useState(init) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init;
        return [slots[i], (next) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
      },
      useRef(init) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = { current: init };
        return slots[i];
      },
      useEffect() {},
      useCallback(fn) { return fn; },
      useMemo(fn) { return fn(); },
    };
    react.default = react;
    return { react, reset: () => { cursor = 0; }, slots };
  };

  const loadTsx = (file, deps) => {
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
      throw new Error(`W13 selftest: ${file} 出现未注入依赖 ${spec}`);
    });
    return mod.exports;
  };

  const byTestId = (node, id, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) {
      for (const child of node) byTestId(child, id, out);
      return out;
    }
    if (node.props && node.props['data-testid'] === id) out.push(node);
    for (const child of node.children || []) byTestId(child, id, out);
    return out;
  };
  const byType = (node, type, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) {
      for (const child of node) byType(child, type, out);
      return out;
    }
    if (node.type === type) out.push(node);
    for (const child of node.children || []) byType(child, type, out);
    return out;
  };

  // 把桥换成受控实现后，组件仍走真实 api.startEmployeeSession（校验的是跨 IPC 载荷）。
  const mount = () => {
    const hooks = makeHooksReact();
    const sharedStub = {
      t: (key) => key,
      shortId: (value) => value,
      ErrorBar: function ErrorBar() { return null; },
      SectionCard: function SectionCard() { return null; },
    };
    const mod = loadTsx(resolve(here, 'components', 'EmployeeSessionPanel.tsx'), {
      react: hooks.react,
      '../api': api,
      './shared': sharedStub,
      '../../ui': createUiStub(hooks.react.createElement),
      'lucide-react': createLucideStub(hooks.react.createElement),
    });
    const render = () => { hooks.reset(); return mod.default({}); };
    const fill = (tree, field, value) => {
      const input = byTestId(tree, `employee-session-${field}`)[0];
      check(!!input, `缺少字段 ${field}`);
      input.props.onChange({ target: { value } });
    };
    return { render, fill };
  };

  const tick = () => new Promise((done) => setTimeout(done, 0));

  await asyncTest('W13：入口按钮常驻可点，提交载荷恰好三字段，成功展示会话 ID', async () => {
    const prevWindow = globalThis.window;
    const seen = [];
    globalThis.window = { electronAPI: { acfConsole: {
      startEmployeeSession: async (payload) => { seen.push(payload); return { ok: true, data: { sessionId: 'sess-42' } }; },
    } } };
    try {
      const { render, fill } = mount();
      let tree = render();
      const submit = byTestId(tree, 'employee-session-submit');
      check(submit.length === 1, '与员工对话入口必须有提交按钮');
      check(submit[0].props.disabled === false, '未绑定 personal node 时按钮仍可用');
      check(byType(tree, 'form').length === 1, '入口需是表单（回车可提交）');
      fill(tree, 'employee-id', ' emp-1 ');
      tree = render();
      fill(tree, 'prompt', ' 继续 ');
      tree = render();
      fill(tree, 'title', ' Q4 ');
      tree = render();
      byTestId(tree, 'employee-session-form')[0].props.onSubmit({ preventDefault() {} });
      await tick();
      tree = render();
      check(seen.length === 1, '提交只调用一次桥');
      check(JSON.stringify(Object.keys(seen[0]).sort()) === JSON.stringify(['employeeId', 'prompt', 'title']),
        'bridge 载荷有且仅有 employeeId/prompt/title 三字段');
      check(seen[0].employeeId === 'emp-1' && seen[0].prompt === '继续' && seen[0].title === 'Q4',
        '字段 trim 后原样透传');
      check(!('nodeId' in seen[0]), '渲染层不得向主进程传 nodeId');
      check(byTestId(tree, 'employee-session-success').length === 1, '成功后必须展示成功状态');
      check(byTestId(tree, 'employee-session-id')[0].children.join('') === 'sess-42', '成功状态展示会话 ID');
      check(byType(tree, 'ErrorBar').every((bar) => bar.props.message === null),
        '成功时不得同时出错误条');
    } finally {
      if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
    }
  });

  await asyncTest('W13：403/429 终态——错误条只出一次且不挂重试入口', async () => {
    const prevWindow = globalThis.window;
    try {
      for (const raw of ['HTTP 403', 'HTTP 429']) {
        let calls = 0;
        globalThis.window = { electronAPI: { acfConsole: {
          startEmployeeSession: async () => { calls += 1; return { ok: false, error: raw }; },
        } } };
        const { render, fill } = mount();
        let tree = render();
        fill(tree, 'employee-id', 'emp-1');
        tree = render();
        fill(tree, 'prompt', '继续');
        tree = render();
        byTestId(tree, 'employee-session-form')[0].props.onSubmit({ preventDefault() {} });
        await tick();
        tree = render();
        check(calls === 1, `${raw} 不得自动重试（实际调用 ${calls} 次）`);
        const bars = byType(tree, 'ErrorBar');
        check(bars.length === 1, `${raw} 必须在原位呈现错误条`);
        check(bars[0].props.message === 'acfConsole.error.employeeSessionFailed',
          `${raw} 必须收敛到既有业务文案`);
        check(bars[0].props.onRetry === undefined, `${raw} 错误条不得挂重试按钮`);
        check(byTestId(tree, 'employee-session-success').length === 0, `${raw} 不得伪造成功态`);
      }
    } finally {
      if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
    }
  });

  await asyncTest('W13：旧 preload 缺薄封装——bridgeMissing 错误条可见，不重试', async () => {
    const prevWindow = globalThis.window;
    const prevWarn = console.warn;
    globalThis.window = { electronAPI: { acfConsole: {} } };
    console.warn = () => {};
    try {
      const { render, fill } = mount();
      let tree = render();
      fill(tree, 'employee-id', 'emp-1');
      tree = render();
      fill(tree, 'prompt', '继续');
      tree = render();
      byTestId(tree, 'employee-session-form')[0].props.onSubmit({ preventDefault() {} });
      await tick();
      tree = render();
      const bars = byType(tree, 'ErrorBar');
      check(bars.length === 1, 'bridgeMissing 必须原位呈现错误条');
      check(bars[0].props.message === 'acfConsole.error.bridgeMissing', '缺方法必须收敛为 bridgeMissing 文案');
      check(bars[0].props.onRetry === undefined, 'bridgeMissing 错误条不得挂重试按钮');
    } finally {
      console.warn = prevWarn;
      if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
    }
  });

  test('W13：入口必须挂在 AcfConsole 的 ready 分区，且面板不出现 nodeId', () => {
    const page = [
      ['pages', 'AcfConsole.tsx'],
      ['acf-console', 'components', 'ConsoleReadyPanel.tsx'],
    ].map((p) => readFileSync(resolve(rendererRoot, ...p), 'utf8')).join('\n');
    check(page.includes("import EmployeeSessionPanel from './EmployeeSessionPanel'"),
      '页面必须导入员工会话入口');
    // 现行结构：ready 主区是 Tabs（不再有 `{stage === 'ready' ?` 条件分支字面），
    // 入口挂在 sessions 分区的 TabsContent 内；顺序由 TabsList 定义，不再按源码线性顺序断言。
    const main = page.slice(page.indexOf('<Tabs'));
    check(main.includes('<EmployeeSessionPanel />'), '入口必须渲染在 ready 主区（Tabs 内）');
    const sessStart = main.indexOf('<TabsContent value="sessions"');
    const sessEnd = main.indexOf('</TabsContent>', sessStart);
    const sessBlock = sessStart !== -1 ? main.slice(sessStart, sessEnd) : '';
    check(sessBlock.includes('<EmployeeSessionPanel />'), '入口必须挂在 sessions 分区');
    const panelSrc = readFileSync(resolve(here, 'components', 'EmployeeSessionPanel.tsx'), 'utf8');
    // 剥注释后判：注释里解释「nodeId 由主进程注入」是允许的，代码里出现才是缺陷。
    const panel = panelSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    check(!/nodeId/.test(panel), '面板源码不得出现 nodeId（由主进程注入）');
    const body = panel.slice(panel.indexOf('await api.startEmployeeSession('), panel.indexOf('} catch (err'));
    check(['employeeId', 'prompt', 'title'].every((key) => body.includes(key)), '提交只组装三字段');
  });
}

test('执行器模式改版：中台操作台 PageHeader 去卡片化 + 1120 页框 + 审批摘要主次', () => {
  const header = readFileSync(resolve(here, 'components', 'ConsoleHeader.tsx'), 'utf8');
  check(header.includes('text-ui-xl font-semibold tracking-tight text-fg-primary'), '页 h1 必须是 20px text-ui-xl');
  const headerBlock = header.slice(header.indexOf('<header'), header.indexOf('</header>'));
  check(!headerBlock.includes('rounded-xl') && !headerBlock.includes('bg-card/80'), 'PageHeader 不得再套整块卡');
  const ready = readFileSync(resolve(here, 'components', 'ConsoleReadyPanel.tsx'), 'utf8');
  check(ready.includes('max-w-[1120px] px-6 py-5'), '中台操作台内容容器必须是 1120 页框');
  const approvals = readFileSync(resolve(here, 'components', 'ApprovalsPanel.tsx'), 'utf8');
  check(approvals.includes('text-ui-base font-semibold'), '审批摘要标题必须与同页 section 标题同级（text-ui-base）');
  check(approvals.includes('formatLocaleDateTime'), '审批时间必须走本地化格式化');
  check(approvals.includes('aria-expanded={denyOpen}'), '拒绝理由必须点「拒绝」后才展开');
  const node = readFileSync(resolve(here, 'components', 'PersonalNodeCard.tsx'), 'utf8');
  check(node.includes('<details'), '节点次要字段必须可折叠');
});

console.log(`acf-console selftest: ${passed} cases passed`);
