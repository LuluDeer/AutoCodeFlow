/**
 * B-BRIDGE retryable 贯通 · **第 2/3/4 跳（preload → renderer → UI）** 回归自测。
 *
 * 背景见 `src/main/local-app-control.ts` 头注。四跳里字段各自丢一次，本文件逐跳钉：
 *   ② preload  `projectLocalAppControl`（`preload/local-app-control-view.ts`）
 *   ③ renderer `normalizeControlResult` / `startLocalApp`（`local-agent/connection-api.ts`）
 *   ④ UI       `ConnectionPanel.handleControl` 的文案分支（`texts-connect.ts` 词条）
 *
 * 全部驱动**真实现**（ts.transpileModule 在内存里求值），不是源码文本锚点。
 * 把任一跳的投影删掉，对应用例立刻红。
 *
 * Run via: npm run test:renderer
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const rendererRoot = resolve(here, '..');
const srcRoot = resolve(rendererRoot, '..');
const ts = (await import('typescript')).default;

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
    throw new Error(`retryable-chain selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
}

const preloadView = loadTsModule(resolve(srcRoot, 'preload/local-app-control-view.ts'));
const connApi = loadTsModule(resolve(here, 'connection-api.ts'), {
  './followup-texts': loadTsModule(resolve(here, 'followup-texts.ts'), { '../i18n': { getRendererLocale: () => 'zh' } }),
});
const connText = loadTsModule(resolve(here, 'texts-connect.ts'));

/** 与 preload 的 safeLocalText 同口径的最小消毒替身（只验「截断 + 脱敏仍生效」）。 */
const sanitize = (value, max) => (typeof value === 'string' && value.length <= max
  ? value.replace(/(sk-)[A-Za-z0-9]{8,}/g, '[redacted]').replace(/\/(?:Users|home)\/\S+/g, '[path]')
  : '');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

// ── ② preload 投影 ──────────────────────────────────────────────────────
test('第2跳 preload：503+retryable 透出；500 不带', () => {
  const stopping = preloadView.projectLocalAppControl(
    { ok: false, error: '执行器正在停机，应用未启动，请稍后重试', retryable: true }, sanitize,
  );
  assert.equal(stopping.ok, false);
  assert.equal(stopping.retryable, true, 'preload 必须透出 retryable（第 2 跳）');

  const failed = preloadView.projectLocalAppControl({ ok: false, error: '启动应用失败：x' }, sanitize);
  assert.ok(!('retryable' in failed), '500 不得带 retryable');
});

test('第2跳 preload 信封失败支：ok:false 也要带 retryable（此处曾整包丢弃 raw）', () => {
  const env = preloadView.localAppFailureEnvelope(
    { ok: false, error: '执行器正在停机，应用未启动，请稍后重试', retryable: true }, sanitize,
  );
  assert.equal(env.ok, false);
  assert.equal(env.retryable, true, 'preload 信封失败支必须保留 retryable（此前整包丢弃）');
  assert.match(env.error, /稍后重试/);

  const plain = preloadView.localAppFailureEnvelope({ ok: false, error: '启动失败' }, sanitize);
  assert.ok(!('retryable' in plain), '普通失败信封不带 retryable');

  const bogus = preloadView.localAppFailureEnvelope({ ok: false, error: 'x', retryable: 'false' }, sanitize);
  assert.ok(!('retryable' in bogus), '字符串 "false" 不得变 true');

  // 缺 error 时回落到稳定哨兵（既有语义），且不因缺字段而漏 retryable。
  const noErr = preloadView.localAppFailureEnvelope({ ok: false, retryable: true }, sanitize);
  assert.equal(noErr.error, 'local_app_failed');
  assert.equal(noErr.retryable, true);
});

test('第2跳 preload：字符串 "false" 不得真值化；error 仍经消毒', () => {
  for (const bogus of ['false', 'true', 1, {}]) {
    const out = preloadView.projectLocalAppControl({ ok: false, retryable: bogus }, sanitize);
    assert.ok(!('retryable' in out), `retryable=${JSON.stringify(bogus)} 不得透出`);
  }
  const leaked = preloadView.projectLocalAppControl(
    { ok: false, error: 'token sk-abcdefgh12345678 at /Users/zou/secret/app.log' }, sanitize,
  );
  assert.ok(!leaked.error.includes('sk-abcdefgh'), '令牌必须脱敏');
  assert.ok(!leaked.error.includes('/Users/zou'), '绝对路径必须脱敏');
  // 超长文本被消毒函数拒绝（截断语义在 safeLocalText 里）
  const tooLong = preloadView.projectLocalAppControl({ ok: false, error: 'x'.repeat(500) }, sanitize);
  assert.equal(tooLong.error, '', '超长 error 被消毒函数截成空串');
});

// ── ③ renderer 归一 ─────────────────────────────────────────────────────
function apiWith(impl) {
  return {
    getConnectionStatus: async () => ({}),
    probeConnection: async () => ({}),
    listLocalPrograms: async () => [],
    localAgentStartApp: impl,
    localAgentStopApp: impl,
  };
}

await test('第3跳 renderer：preload 信封失败支带 retryable ⇒ 归一后仍带', async () => {
  const api = apiWith(async () => ({
    ok: false, error: '执行器正在停机，应用未启动，请稍后重试', retryable: true,
  }));
  const started = await connApi.startLocalApp(api, 'app-1', '1.2.3/dep-1');
  assert.equal(started.ok, false);
  assert.equal(started.retryable, true, 'renderer 归一必须保留 retryable（第 3 跳）');
  assert.match(started.error, /稍后重试/);

  const stopped = await connApi.stopLocalApp(api, 'app-1', '1.2.3/dep-1');
  assert.equal(stopped.retryable, true, 'stop 走同一归一');
});

await test('第3跳 renderer：500 失败不带；字符串 "false" 不真值化', async () => {
  const plain = await connApi.startLocalApp(apiWith(async () => ({ ok: false, error: '启动失败' })), 'a', 'k');
  assert.equal(plain.ok, false);
  assert.ok(!('retryable' in plain), '500 不得带 retryable');

  const bogus = await connApi.startLocalApp(
    apiWith(async () => ({ ok: false, error: 'x', retryable: 'false' })), 'a', 'k',
  );
  assert.ok(!('retryable' in bogus), '字符串 "false" 不得变 true');
});

await test('第3跳 renderer：成功支不受影响，形状非法仍抛错', async () => {
  const ok = await connApi.startLocalApp(apiWith(async () => ({ ok: true, data: { ok: true } })), 'a', 'k');
  assert.deepEqual(ok, { ok: true });
  await assert.rejects(
    () => connApi.startLocalApp(apiWith(async () => 'not-an-object'), 'a', 'k'),
    /启动失败|非法/,
  );
});

// ── ④ UI 文案分支 ───────────────────────────────────────────────────────
test('第4跳 UI：retryable 走「稍后重试」，普通失败仍走「失败」', () => {
  connText.setConnLocale('zh');
  const retry = connText.tConn('connection.localApps.controlRetryLater');
  const failed = connText.tConn('connection.localApps.controlFailed', '启动应用失败：x');
  assert.match(retry, /稍后重试/, 'retryable 文案必须说"稍后重试"');
  assert.doesNotMatch(retry, /^操作失败/, 'retryable 不得落进"失败"文案');
  assert.match(failed, /^操作失败/, '普通失败保持原文案');

  connText.setConnLocale('en');
  assert.match(connText.tConn('connection.localApps.controlRetryLater'), /shutting down|try again/i);
  connText.setConnLocale('zh');
});

test('第4跳 UI：controlNoticeKey 纯函数裁决（真行为，非文本锚点）', () => {
  assert.equal(connApi.controlNoticeKey('start', { ok: true }), 'connection.localApps.started');
  assert.equal(connApi.controlNoticeKey('stop', { ok: true }), 'connection.localApps.stoppedDone');
  assert.equal(
    connApi.controlNoticeKey('start', { ok: false, error: 'x', retryable: true }),
    'connection.localApps.controlRetryLater',
    'retryable ⇒ 走「稍后重试」键（不是 controlFailed）',
  );
  assert.equal(
    connApi.controlNoticeKey('stop', { ok: false, error: 'x', retryable: true }),
    'connection.localApps.controlRetryLater',
    'stop 同源裁决',
  );
  assert.equal(
    connApi.controlNoticeKey('start', { ok: false, error: '启动失败' }),
    'connection.localApps.controlFailed',
    '普通失败仍走「失败」键',
  );
});

test('第4跳 UI：ConnectionPanel 接线到 controlNoticeKey（源码锚点）', () => {
  const panel = readFileSync(resolve(here, 'components/ConnectionPanel.tsx'), 'utf8');
  const code = panel.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.match(code, /controlNoticeKey\(action, result\)/, 'UI 必须委托纯函数裁决');
  // catch 支（抛错、没有 result 对象）仍用 controlFailed —— 那里本来就无从判断 retryable。
  // 断言的是「成功/失败结果分支不再自己挑键」，只有 catch 那处允许直接写 controlFailed。
  const directFailed = [...code.matchAll(/tConn\('connection\.localApps\.controlFailed'/g)].length;
  assert.equal(directFailed, 1, '只有 catch 支可硬编码 controlFailed（结果分支必须走 controlNoticeKey）');
  assert.doesNotMatch(code, /Boolean\(\s*result\.retryable\s*\)/, '不得用 Boolean() 真值化');
});

// ── i18n：zh/en 键位成对 ────────────────────────────────────────────────
test('i18n：controlRetryLater zh/en 成对', () => {
  const src = readFileSync(resolve(here, 'texts-connect.ts'), 'utf8');
  const keys = (block) => [...block.matchAll(/^\s+'([A-Za-z0-9.]+)':/gm)].map((m) => m[1]);
  const zh = keys(src.slice(src.indexOf('const ZH'), src.indexOf('const EN')));
  const en = keys(src.slice(src.indexOf('const EN')));
  assert.deepEqual(zh, en, 'zh/en 文案键位必须逐字成对');
  assert.ok(zh.includes('connection.localApps.controlRetryLater'), '新词条必须在 zh 里');
});

console.log(`retryable-chain selftest ok (${passed} cases)`);
