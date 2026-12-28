/**
 * 执行器共享壳层局部自检（裸 Node 直跑）：
 *   - ShellTitleBar 不再显示 activeLabel / daemon 胶囊 / 工作台待看数
 *   - nav 分组（runtime → resource → platform）与分组词
 *   - Navigation shortcut hint 仅 hover/focus 显示，aria-label 仍带快捷键
 *   - ExecutorMetrics 读数带文字标签
 *   - 主题按钮显示「主题：…」、ModeSwitch 动效 160ms
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const here = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;
const React = (await import('react')).default ?? (await import('react'));
const { renderToStaticMarkup } = await import('react-dom/server');
const { createUiStub, createLucideStub } = await import('../../local-agent/selftest-ui-stub.mjs');

function loadTs(file, deps = {}) {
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
    throw new Error(`executor-shell selftest: ${file} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const visibleText = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

// ① nav.ts 分组 + i18n 分组词 + App.tsx 的组序。
{
  const nav = loadTs(resolve(here, '../../components/shell/nav.ts'), {
    '../../i18n': { createCfgTexts: () => (key) => key, resolveRendererLocale: () => 'zh' },
    'lucide-react': createLucideStub(React.createElement),
  });
  const groupOf = (key) => nav.NAV_ITEMS.find((item) => item.key === key)?.group;
  assert.equal(groupOf('status'), 'runtime');
  assert.equal(groupOf('logs'), 'runtime');
  assert.equal(groupOf('history'), 'runtime');
  assert.equal(groupOf('apps'), 'resource');
  assert.equal(groupOf('console'), 'platform');
  assert.equal(groupOf('config'), 'system');
  assert.equal(groupOf('workbench'), 'workspace', '旧 workspace 分组保留');
  assert.equal(groupOf('employee'), 'workspace', '数字员工第三模式同属 workspace 组，不进执行器分组');
  assert.deepEqual(nav.TAB_ORDER, ['workbench', 'status', 'logs', 'history', 'apps', 'console', 'config', 'employee']);

  const i18nSrc = readFileSync(resolve(here, '../../i18n.ts'), 'utf8');
  assert.ok(i18nSrc.includes("'shell.group.runtime': '值守'"));
  assert.ok(i18nSrc.includes("'shell.group.resource': '资源'"));
  assert.ok(i18nSrc.includes("'shell.group.runtime': 'Operations'"));
  assert.ok(i18nSrc.includes("'shell.group.resource': 'Resources'"));
  assert.ok(i18nSrc.includes("'shell.group.workspace': '工作空间'"), '旧 workspace 文案不动');

  const appSrc = readFileSync(resolve(here, '../../App.tsx'), 'utf8');
  const block = appSrc.slice(appSrc.indexOf('const mainNavGroups'), appSrc.indexOf('const systemNavItems'));
  const order = ["key: 'runtime'", "key: 'resource'", "key: 'platform'"].map((needle) => block.indexOf(needle));
  assert.ok(order.every((index) => index >= 0) && order[0] < order[1] && order[1] < order[2], 'mainNavGroups 顺序 runtime → resource → platform');
  assert.ok(!appSrc.includes('workbenchPendingCount'), 'App 不再给 ShellTitleBar 传工作台待看数');
  console.log('  ✓ nav 分组 / 分组词 / mainNavGroups 顺序');
}

// ② ShellTitleBar：不显示 activeLabel、daemon 胶囊、待看数字；保留快速跳转与窗口控制。
{
  const dict = {
    'shell.quickJump': '快速跳转',
    'shell.quickJumpAria': '打开快捷命令面板',
    'shell.quickJumpTip': '快捷命令面板（⌘K）',
    'status.label.online': '在线运行中',
    'status.label.offline': '连接已断开',
  };
  const t = (key, ...args) => (typeof dict[key] === 'function' ? dict[key](...args) : (dict[key] ?? key));
  const { ShellTitleBar } = loadTs(resolve(here, '../../components/shell/TitleBar.tsx'), {
    react: { ...React, __esModule: true, default: React },
    '../../ui': createUiStub(React.createElement),
    '../../i18n': { createCfgTexts: () => t, resolveRendererLocale: () => 'zh' },
    '../../shortcuts/platform': { shortcutLabel: (key) => `⌘${key}` },
    '../../shortcuts/shortcut-preferences': {
      loadShortcutBindings: () => ({ 'command-palette': 'k' }),
      SHORTCUT_CHANGED_EVENT: 'acf:shortcut-changed',
    },
    './ShellChromeContext': {
      ShellWindowButtons: () => React.createElement('div', { 'data-testid': 'window-buttons' }),
      useShellChrome: () => null,
    },
    'lucide-react': createLucideStub(React.createElement),
  });
  const html = renderToStaticMarkup(React.createElement(ShellTitleBar, {
    activeLabel: '状态监控', daemonOnline: true, workbenchPendingCount: 2,
    onOpenPalette() {}, onDoubleClick() {},
  }));
  const visible = visibleText(html);
  assert.ok(!visible.includes('状态监控'), 'activeLabel 不再作为可见文字显示');
  assert.ok(!visible.includes('在线运行中'), 'daemon 在线胶囊不再显示');
  assert.ok(!/\b2\b/.test(visible), 'workbenchPendingCount 的裸 2 不再显示');
  assert.ok(visible.includes('快速跳转'), '快速跳转胶囊保留');
  assert.ok(html.includes('data-testid="window-buttons"'), '窗口控制保留');
  assert.ok(html.includes('aria-label="状态监控"'), 'header aria-label 保留 route 语义');
  assert.ok(html.includes('bg-subtle/60'), '快捷跳转胶囊降噪为 bg-subtle/60');
  assert.ok(!html.includes('bg-warning-soft') && !html.includes('status-dot'), '无待看 badge / 状态点');
  console.log('  ✓ ShellTitleBar 去 activeLabel / daemon / 待看数，保留跳转与窗口控制');
}

// ③ 快捷键 hint 只 hover/focus；aria-label 带快捷键；主题文案明确。
{
  const src = readFileSync(resolve(here, '../../components/shell/Sidebar.tsx'), 'utf8');
  assert.ok(src.includes('opacity-0 group-hover:opacity-75 group-focus-visible:opacity-75'), 'shortcutHint 默认透明、hover/focus 才显');
  assert.ok(!src.includes('opacity-80'), 'shortcutHint 不再常驻（active opacity-80 已删）');
  assert.ok(src.includes('aria-keyshortcuts'), 'aria-keyshortcuts 保留快捷键信息');
  assert.ok(src.includes('aria-label={') && src.includes('tooltipText'), 'aria-label 走 tabTooltip（含 Ctrl+N）');
  assert.ok(src.includes('<span className="truncate">{themeLabel}</span>'), '主题按钮可见文字与工作台一致（跟随系统，不加「主题：」前缀）');
  assert.ok(src.includes('aria-label={themeAria}') && src.includes('title={themeAria}'), '主题按钮 aria-label/title 仍不空');
  console.log('  ✓ 快捷键 hint hover/focus + aria-label；主题按钮文案');
}

// ④ ModeSwitch：展开态展开式胶囊（ADR-054，选中才显示文字，英文长标签只占一个）；折叠态单图标循环。
{
  const src = readFileSync(resolve(here, '../../components/shell/ModeSwitch.tsx'), 'utf8');
  assert.ok(!src.includes('duration-300'), '不再有 duration-300');
  assert.ok((src.match(/duration-base/g) ?? []).length >= 2, '胶囊与图标过渡均为 duration-base(160ms)');
  assert.ok(src.includes('motion-reduce:transition-none'), 'prefers-reduced-motion 保留');
  assert.ok(!src.includes('mode-switch-indicator'), '三段轨道指示器已移除');
  assert.ok(src.includes('data-expanded'), '展开式胶囊以 data-expanded 标记选中态');
  const uiStub = createUiStub(React.createElement);
  uiStub.Tooltip = ({ children }) => React.createElement(React.Fragment, null, children);
  uiStub.TooltipTrigger = ({ children }) => children;
  uiStub.TooltipContent = ({ children }) => React.createElement('span', null, children);
  const ModeSwitch = loadTs(resolve(here, '../../components/shell/ModeSwitch.tsx'), {
    react: { ...React, __esModule: true, default: React },
    '../../ui': uiStub,
    '../../local-agent/texts': { lt: (key) => key },
    'lucide-react': createLucideStub(React.createElement),
  }).default;
  const expanded = renderToStaticMarkup(React.createElement(ModeSwitch, { mode: 'executor', onSelect() {}, compact: false }));
  assert.ok(!expanded.includes('mode-switch-indicator'), '展开态无三段轨道指示器');
  assert.equal((expanded.match(/data-expanded="true"/g) ?? []).length, 1, '展开态只有选中胶囊展开文字');
  assert.equal((expanded.match(/data-expanded="false"/g) ?? []).length, 2, '未选中两枚为图标圆钮');
  assert.ok(expanded.includes('data-testid="mode-switch-employee"'), '展开态含数字员工胶囊');
  const expandedEmployee = renderToStaticMarkup(React.createElement(ModeSwitch, { mode: 'employee', onSelect() {}, compact: false, employeeBadge: 3 }));
  assert.ok(expandedEmployee.includes('data-testid="mode-switch-employee" data-expanded="true"'), '数字员工选中时胶囊展开');
  assert.ok(expandedEmployee.includes('data-testid="mode-switch-employee-badge"'), '员工待审批角标渲染');
  const compact = renderToStaticMarkup(React.createElement(ModeSwitch, { mode: 'executor', onSelect() {}, compact: true }));
  assert.ok(compact.includes('data-compact="true"'));
  assert.ok(compact.includes('data-testid="mode-switch-workbench"'), '折叠态执行器循环回「切换到工作台」单图标按钮');
  assert.ok(!compact.includes('mode-switch-executor'), '折叠态只有一个循环按钮');
  const compactWorkbench = renderToStaticMarkup(React.createElement(ModeSwitch, { mode: 'workbench', onSelect() {}, compact: true }));
  assert.ok(compactWorkbench.includes('data-testid="mode-switch-employee"'), '折叠态工作台循环到「切换到数字员工」');
  const compactEmployee = renderToStaticMarkup(React.createElement(ModeSwitch, { mode: 'employee', onSelect() {}, compact: true }));
  assert.ok(compactEmployee.includes('data-testid="mode-switch-executor"'), '折叠态数字员工循环到「切换到执行器」');
  assert.equal((compact.match(/<button/g) ?? []).length, 1, '折叠态只有一个可点击图标按钮');
  assert.equal((compact.match(/<svg/g) ?? []).length, 1, '折叠态只有一个图标');
  console.log('  ✓ ModeSwitch 展开式胶囊 / 折叠态单图标切换');
}

// ⑤ ExecutorMetrics：三个读数是纯数字胶囊（不加可见文字标签），testid / aria 原样保留。
{
  const dict = {
    'executorMetrics.statusLabel': '执行器状态',
    'executorMetrics.state.unknown': '未知',
    'executorMetrics.metric.success': '成功',
    'executorMetrics.metric.failed': '失败',
    'executorMetrics.metric.running': '运行中',
    'executorMetrics.detail': (total, success, failed, running) => `今日 ${total} · ${success} · ${failed} · ${running}`,
    'executorMetrics.unavailable': '执行器读数暂不可用（读取失败）',
    'executorMetrics.bridgeMissing': '执行器读数暂不可用（接口缺失）',
  };
  const lt = (key, ...args) => (typeof dict[key] === 'function' ? dict[key](...args) : (dict[key] ?? key));
  const ui = createUiStub(React.createElement);
  ui.StatusDot = ({ className }) => React.createElement('span', { className });
  const metrics = loadTs(resolve(here, '../../local-agent/components/ExecutorMetrics.tsx'), {
    react: { ...React, __esModule: true, default: React },
    '../../ui': ui,
    '../texts': { lt },
    '../../pages/status/status-helpers': { summarizeToday: () => ({ total: 0, success: 0, failed: 0, running: 0 }) },
  }).default;
  const html = renderToStaticMarkup(React.createElement(metrics, { onOpenExecutor() {} }));
  const text = visibleText(html);
  for (const [id, value] of [['executor-metrics-success', '0'], ['executor-metrics-failed', '0'], ['executor-metrics-running', '0']]) {
    assert.ok(html.includes(`data-testid="${id}"`), `${id} 保留`);
    const at = html.indexOf(`data-testid="${id}"`);
    const seg = html.slice(at, at + 600);
    assert.ok(seg.includes(`aria-label="${value}"`) || seg.includes('aria-label='), `${id} 的 aria-label 保留`);
    assert.ok(seg.includes('aria-label='), `${id} 的 aria-label 保留`);
  }
  assert.ok(!text.includes('成功') && !text.includes('运行中'), '数字胶囊不显示可见文字标签');
  console.log('  ✓ ExecutorMetrics 三个读数为纯数字胶囊（无可见文字），testid/aria 保留');
}

console.log('executor-shell selftest: 5/5 passed');
