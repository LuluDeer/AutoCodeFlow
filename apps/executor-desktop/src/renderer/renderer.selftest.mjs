/**
 * Renderer 结构与核心契约自检（src/renderer/renderer.selftest.mjs）
 *
 * 替代旧版依赖遗留 CSS 类名与裸色字符串的静态匹配测试，验证新统一设计系统下的
 * 渲染层核心不变量：
 *   1. App.tsx 壳层契约：6 个 Tab ID / 面板 ID、Wizard 懒加载、LogViewer inert 订阅、
 *      TAB_SWITCH_EVENT 接线、CLOSE_TIP_STORAGE_KEY 持久化键
 *   2. LogViewer.tsx 契约：导出 subscribeLogViewerCount 并通过 createPortal(..., document.body) 挂载
 *   3. theme/theme-mode.ts 运行时行为：parseThemeMode / resolveTheme / readStoredMode /
 *      readStoredModeOrFallback / writeStoredMode / applyThemeAttribute
 *   4. src/renderer/**\/*.{ts,tsx} 零 antd / @ant-design/x / @ant-design/icons 引用
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

const rendererDir = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;

function walkTsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '__tests__') continue;
      out.push(...walkTsFiles(full));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out.sort();
}

function loadTsModule(filePath, deps = {}) {
  const source = readFileSync(filePath, 'utf8');
  const output = ts.transpileModule(source, {
    fileName: filePath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', output)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`renderer.selftest: uninjected dependency "${spec}" in ${filePath}`);
  });
  return mod.exports;
}

// ── 1. App.tsx 壳层结构与核心契约 ──────────────────────────────────────────
{
  const appPath = resolve(rendererDir, 'App.tsx');
  assert.ok(existsSync(appPath), 'src/renderer/App.tsx 必须存在');
  const appSrc = readFileSync(appPath, 'utf8');

  // 壳层拆分后，Tab ID 定义在 shell/nav.ts、面板 ID 在 shell/ShellContent.tsx，
  // 这里把 App 与 shell 目录源码合并做契约断言。
  const shellDir = resolve(rendererDir, 'components', 'shell');
  const shellFiles = existsSync(shellDir)
    ? readdirSync(shellDir).filter((n) => /\.(ts|tsx)$/.test(n)).map((n) => resolve(shellDir, n))
    : [];
  const shellSrc = shellFiles.map((f) => readFileSync(f, 'utf8')).join('\n');
  const shellContractSrc = `${appSrc}\n${shellSrc}`;

  const tabs = [
    ['workbench-tab', 'workbench-panel'],
    ['status-tab', 'status-panel'],
    ['history-tab', 'history-panel'],
    ['apps-tab', 'apps-panel'],
    ['console-tab', 'console-panel'],
    ['config-tab', 'config-panel'],
  ];

  for (const [tabId, panelId] of tabs) {
    assert.ok(shellContractSrc.includes(`'${tabId}'`) || shellContractSrc.includes(`"${tabId}"`), `壳层缺少 tab id: ${tabId}`);
    assert.ok(shellContractSrc.includes(`'${panelId}'`) || shellContractSrc.includes(`"${panelId}"`), `壳层缺少 panel id: ${panelId}`);
  }

  assert.match(
    appSrc,
    /React\.lazy\(\s*\(\)\s*=>\s*import\(\s*['"]\.\/pages\/Wizard['"]\s*\)\s*\)/,
    'App.tsx 必须通过 React.lazy 懒加载 ./pages/Wizard',
  );
  assert.ok(appSrc.includes('subscribeLogViewerCount'), 'App.tsx 必须订阅 subscribeLogViewerCount 以管理 inert');
  assert.ok(appSrc.includes('TAB_SWITCH_EVENT'), 'App.tsx 必须监听 TAB_SWITCH_EVENT');
  assert.ok(appSrc.includes('CLOSE_TIP_STORAGE_KEY'), 'App.tsx 必须保留 CLOSE_TIP_STORAGE_KEY 持久化键');

  // 校验所有可见页面文件存在（执行器壳层当前实际挂载的页面 + 向导）
  const requiredPages = [
    'LocalWorkbench.tsx',
    'executor/OverviewPage.tsx',
    'executor/LogsPage.tsx',
    'executor/HistoryPageV2.tsx',
    'executor/AppsPageV2.tsx',
    'AcfConsole.tsx',
    'ConfigPage.tsx',
    'Wizard.tsx',
  ];
  for (const page of requiredPages) {
    assert.ok(existsSync(resolve(rendererDir, 'pages', page)), `缺少页面文件: src/renderer/pages/${page}`);
  }
}

// ── 2. LogViewer.tsx 契约：subscribeLogViewerCount + document.body Portal ────
{
  const logViewerPath = resolve(rendererDir, 'components', 'LogViewer.tsx');
  assert.ok(existsSync(logViewerPath), 'src/renderer/components/LogViewer.tsx 必须存在');
  const lvSrc = readFileSync(logViewerPath, 'utf8');

  assert.match(
    lvSrc,
    /export\s+function\s+subscribeLogViewerCount\s*\(/,
    'LogViewer.tsx 必须导出 subscribeLogViewerCount',
  );
  assert.match(
    lvSrc,
    /import\s*\{[^}]*\bcreatePortal\b[^}]*\}\s*from\s*['"]react-dom['"]/,
    'LogViewer.tsx 必须从 react-dom 导入 createPortal',
  );
  assert.match(
    lvSrc,
    /createPortal\([\s\S]*document\.body\s*,?\s*\)/,
    'LogViewer.tsx 必须通过 createPortal 挂载到 document.body',
  );
}

// ── 3. theme/theme-mode.ts 运行时行为（等价 theme-mode.selftest.mjs）─────────
{
  const themeMode = loadTsModule(resolve(rendererDir, 'theme', 'theme-mode.ts'));
  const {
    THEME_STORAGE_KEY,
    applyThemeAttribute,
    parseThemeMode,
    readStoredMode,
    readStoredModeOrFallback,
    resolveTheme,
    writeStoredMode,
  } = themeMode;

  function fakeStorage(initial = {}) {
    const m = new Map(Object.entries(initial));
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      _map: m,
    };
  }

  // parseThemeMode
  assert.equal(parseThemeMode('light'), 'light');
  assert.equal(parseThemeMode('dark'), 'dark');
  assert.equal(parseThemeMode('system'), 'system');
  for (const bad of [undefined, null, 'foo', 42, '', true, {}]) {
    assert.equal(parseThemeMode(bad), 'system', `非法值 ${String(bad)} 应回落 system`);
  }

  // resolveTheme
  assert.equal(resolveTheme('light', true), 'light');
  assert.equal(resolveTheme('light', false), 'light');
  assert.equal(resolveTheme('dark', true), 'dark');
  assert.equal(resolveTheme('dark', false), 'dark');
  assert.equal(resolveTheme('system', true), 'dark');
  assert.equal(resolveTheme('system', false), 'light');

  // readStoredMode & readStoredModeOrFallback
  assert.equal(readStoredMode(fakeStorage({ [THEME_STORAGE_KEY]: 'dark' })), 'dark');
  assert.equal(readStoredMode(fakeStorage({ [THEME_STORAGE_KEY]: 'neon' })), 'system');
  assert.equal(readStoredMode(fakeStorage()), 'system');
  assert.equal(readStoredMode(null), 'system');
  assert.equal(readStoredModeOrFallback(fakeStorage(), 'dark'), 'dark');
  assert.equal(readStoredModeOrFallback(fakeStorage({ [THEME_STORAGE_KEY]: 'light' }), 'dark'), 'light');
  assert.equal(readStoredModeOrFallback(null, 'light'), 'light');

  // writeStoredMode
  const storage = fakeStorage();
  writeStoredMode('dark', storage);
  assert.equal(storage._map.get(THEME_STORAGE_KEY), 'dark');
  assert.doesNotThrow(() => writeStoredMode('system', null));

  // applyThemeAttribute
  const rootEl = { dataset: {}, style: {} };
  applyThemeAttribute(rootEl, 'dark');
  assert.equal(rootEl.dataset.theme, 'dark');
  assert.equal(rootEl.style.colorScheme, 'dark');
  applyThemeAttribute(rootEl, 'light');
  assert.equal(rootEl.dataset.theme, 'light');
  assert.equal(rootEl.style.colorScheme, 'light');
}

// ── 4. 零 antd / @ant-design/x / @ant-design/icons 引用 ──────────────────────
{
  const files = walkTsFiles(rendererDir);
  assert.ok(files.length >= 10, `renderer 源码文件扫描面异常: ${files.length}`);
  const forbiddenRe = /\bfrom\s+['"](?:antd(?:\/[^'"]*)?|@ant-design\/(?:x|icons)(?:\/[^'"]*)?)['"]|\brequire\(\s*['"](?:antd(?:\/[^'"]*)?|@ant-design\/(?:x|icons)(?:\/[^'"]*)?)['"]\s*\)/g;
  const hits = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    const m = text.match(forbiddenRe);
    if (m) {
      hits.push(`${relative(rendererDir, file).split(sep).join('/')}: ${m.join(', ')}`);
    }
  }
  assert.deepEqual(hits, [], `src/renderer/ 中仍存在禁止的 AntD 引用:\n${hits.join('\n')}`);
}

// ── 5. 侧栏拖动性能：rAF 合并 + 去抖持久化（sidebar-resize.selftest.mjs）─────
await import('./sidebar-resize.selftest.mjs');

// R32 收尾：补齐此前未接线的 renderer 自检（独立 runner，逐一直连 import）。
await import('./acf-console/acf-console.selftest.mjs');
await import('./acf-console/console-gate.selftest.mjs');
await import('./acf-console/personal-node-ui.selftest.mjs');
await import('./components/command-center/command-center-r32-perf.selftest.mjs');
await import('./components/feedback/toast.selftest.mjs');
await import('./pages/config/agent-matrix.selftest.mjs');
await import('./pages/config/connection-test-view.selftest.mjs');
await import('./pages/config/io-result.selftest.mjs');
await import('./pages/config/local-model-autodetect.selftest.mjs');
await import('./pages/config/pure-logic.selftest.mjs');
await import('./pages/config/writer-layer.selftest.mjs');
await import('./pages/executor/apps.selftest.mjs');
await import('./pages/executor/executor-shell.selftest.mjs');
await import('./pages/executor/history-v2-load.selftest.mjs');
await import('./pages/executor/logs.selftest.mjs');
await import('./pages/executor/overview-redesign.selftest.mjs');
await import('./pages/executor/overview.selftest.mjs');
await import('./pages/settings/resource-manager.selftest.mjs');
await import('./pages/settings/settings.selftest.mjs');
await import('./pages/settings/credential-vault.selftest.mjs');
await import('./pages/status/status-helpers.selftest.mjs');
await import('./pages/wizard/wizard-bind-host.selftest.mjs');
await import('./time-tick.selftest.mjs');

console.log('renderer.selftest: all structural & contract checks passed (App, LogViewer, theme-mode, zero-antd)');
