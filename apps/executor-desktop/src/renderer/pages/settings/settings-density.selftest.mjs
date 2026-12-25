#!/usr/bin/env node
/**
 * 设置页密度填充自检（纯逻辑 + 源码接线，不跑 vite / e2e）。
 *
 * 覆盖：
 *  ① zh/en 文案键集逐项一致，且 density.tsx 里 `d('…')` 引用的键全部登记；
 *  ② 外观摘要：三态主题 + 实际明暗、字号、语言（跟随系统 / 手动）取自真实 state；
 *  ③ 运行时摘要：日志级别、开机启动（含缺桥降级）、诊断导出口；
 *  ④ 扩展摘要：作用域 / 来源 / 已有入口；空态不重复空态里的类型说明；
 *  ⑤ 组件接线：统一 data-testid + 分区标识、footer 变体不套卡；
 *  ⑥ 三个分区各只挂一块摘要，且都在最后一块 SettingsGroup / 列表之后。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

const here = resolve(import.meta.dirname);
const read = (rel) => readFileSync(resolve(here, rel), 'utf8');

let checks = 0;
const ok = (cond, msg) => { checks += 1; assert.ok(cond, msg); };
const eq = (got, want, msg) => { checks += 1; assert.deepEqual(got, want, msg); };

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
    throw new Error(`settings-density selftest: ${rel} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

// ── 最小 React 替身：createElement 建树，够断言属性与 dt 数量 ────────────────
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
  useState(init) {
    const i = cursor++;
    if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init;
    return [slots[i], () => {}];
  },
  useEffect() {},
  useMemo(factory) { return factory(); },
  useCallback(fn) { return fn; },
  useRef(init) { return { current: init }; },
  useId() { return 'r29-id'; },
};
react.default = react;

const texts = loadTs('settings-density-texts.ts');
const density = loadTs('settings-density.tsx', {
  react,
  './settings-density-texts': texts,
});

const T = {
  'cfg.gen.themeLight': '浅色',
  'cfg.gen.themeDark': '深色',
  'cfg.gen.themeSystem': '跟随系统',
  'cfg.gen.logDebug': '调试',
  'cfg.gen.logInfo': '信息',
  'cfg.gen.logError': '错误',
  'cfg.gen.logHint': '保存后重启执行器生效',
  'cfg.gen.uiLanguageZh': '中文',
  'cfg.gen.uiLanguageEn': 'English',
  'cfg.gen.unsupported': '当前版本不支持',
  'settings.scope.hint': '切换作用域后列表按所选范围刷新',
  'settings.scope.readonly': '只读：远程配置由服务端管理',
  'settings.ext.source.user': '本地用户',
  'settings.ext.source.workspace': '工作区',
  'settings.ext.source.remote': '远程',
};
const t = (key, ...args) => {
  const value = T[key];
  if (typeof value !== 'string') return key;
  return args.length ? value.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? '')) : value;
};
const zh = texts.createSettingsDensityTexts('zh');
const en = texts.createSettingsDensityTexts('en');

// ① 文案表
{
  const zhKeys = texts.settingsDensityKeys('zh');
  const enKeys = texts.settingsDensityKeys('en');
  eq(zhKeys, enKeys, 'zh/en 键集逐项一致');
  ok(zhKeys.length >= 28, `摘要文案已入表（当前 ${zhKeys.length} 键）`);
  eq(zh('settings.density.appearance.title'), '当前生效', 'zh 标题');
  eq(en('settings.density.appearance.title'), 'Currently in effect', 'en 标题');
  eq(zh('settings.density.appearance.themeHint', '深色'), '实际渲染为深色；跟随系统时随系统外观切换', '{0} 插值');
  eq(en('settings.density.appearance.themeHint', 'dark'), 'Rendered as dark; follows the system appearance when set to system', 'en {0} 插值');
  eq(zh('settings.density.missing.key'), 'settings.density.missing.key', '未登记键原样返回（不耦合全局表）');

  const usedKeys = [...read('settings-density.tsx').matchAll(/d\('([^']+)'/g)].map((m) => m[1]);
  const unique = [...new Set(usedKeys)];
  ok(unique.length >= 18, `组件引用的 density 键已覆盖（${unique.length} 个）`);
  for (const key of unique) {
    ok(texts.hasSettingsDensityKey('zh', key), `zh 缺键：${key}`);
    ok(texts.hasSettingsDensityKey('en', key), `en 缺键：${key}`);
  }
}

// ② 外观摘要
{
  const rows = density.buildAppearanceSummaryRows({
    t, d: zh, themeMode: 'system', resolvedTheme: 'dark', uiFontSize: 16,
    uiLanguage: 'auto', locale: 'zh',
  });
  eq(rows.map((row) => row.key), ['theme', 'fontSize', 'language', 'applyMode'], '外观摘要四段');
  eq(rows[0].value, '跟随系统', '主题值取当前三态模式');
  ok(rows[0].hint.includes('深色'), '主题提示带实际解析出的明暗');
  eq(rows[1].value, '16px', '字号显示真实像素');
  eq(rows[2].value, '中文', '语言值为当前解析 locale');
  ok(rows[2].hint.includes('跟随系统语言'), 'auto 模式提示跟随系统');
  eq(rows[3].value, '即时生效', '生效方式取自即时应用行为');
  ok(rows[3].hint.includes('不需要底部保存'), '即时生效说明不误导显式保存');

  const manual = density.buildAppearanceSummaryRows({
    t, d: en, themeMode: 'light', resolvedTheme: 'light', uiFontSize: 13,
    uiLanguage: 'en', locale: 'en',
  });
  eq(manual[2].value, 'English', 'en 语言值');
  eq(manual[2].hint, 'Chosen manually; the interface reloads after switching', '手动语言提示');
  eq(manual[1].value, '13px', 'en 字号值');
  eq(density.resolveUiLanguageSetting('fr'), 'auto', '非法语言设置回落 auto');
  eq(density.resolveUiLanguageSetting(undefined), 'auto', '缺省语言设置回落 auto');
  eq(density.resolveUiLanguageSetting('zh'), 'zh', '显式语言设置保留');
}

// ③ 运行时摘要
{
  const rows = density.buildSystemSummaryRows({
    t, d: zh, logLevel: 'debug', autoLaunch: true, autoLaunchSupported: true, diagSupported: true,
  });
  eq(rows.map((row) => row.key), ['logLevel', 'autoLaunch', 'diagnostics'], '运行时摘要三段');
  eq(rows[0].value, '调试', '日志级别取已保存值');
  eq(rows[0].hint, '保存后重启执行器生效', '日志级别沿用既有生效说明');
  eq(rows[1].value, '已开启', '开机启动已开启');
  eq(rows[1].hint, '登录系统后自动启动桌面端', '开机启动提示');
  eq(rows[2].value, '可导出诊断包', '诊断导出口可用');

  const fallback = density.buildSystemSummaryRows({
    t, d: zh, logLevel: 'silly', autoLaunch: false, autoLaunchSupported: false, diagSupported: false,
  });
  eq(fallback[0].value, '信息', '非法日志级别回落 info');
  eq(fallback[1].value, '当前版本不支持', '缺开机启动桥时如实降级');
  ok(fallback[1].hint.includes('未提供开机启动接口'), '降级原因上屏');
  eq(fallback[2].value, '当前版本不支持', '缺诊断桥时如实降级');
}

// ④ 扩展摘要（空态不重复类型说明）
{
  const kindDesc = '模型上下文协议工具与外部数据源';
  const emptyRows = density.buildExtensionSummaryRows({
    t, d: zh, scopeLabel: '本地用户', scopeKind: 'user', kindDesc, itemCount: 0,
  });
  eq(emptyRows.map((row) => row.key), ['scope', 'source', 'entries'], '空态摘要只含作用域/来源/入口');
  ok(emptyRows.every((row) => row.value !== kindDesc), '空态摘要不与空态类型说明重复');
  eq(emptyRows[0].value, '本地用户', '作用域标签来自真实 target');
  eq(emptyRows[0].hint, '切换作用域后列表按所选范围刷新', '作用域说明复用既有 key');
  eq(emptyRows[1].value, '本地用户', '来源随作用域 kind');

  const listRows = density.buildExtensionSummaryRows({
    t, d: zh, scopeLabel: 'Project X', scopeKind: 'workspace', kindDesc, itemCount: 3,
  });
  eq(listRows.length, 4, '列表非空时补类型说明');
  eq(listRows[3].value, kindDesc, '类型说明与列表同源');

  const remoteRows = density.buildExtensionSummaryRows({
    t, d: zh, scopeLabel: '', scopeKind: 'remote', kindDesc, itemCount: 0,
  });
  eq(remoteRows[0].value, '远程', '空标签回落来源文案');
  eq(remoteRows[1].hint, '只读：远程配置由服务端管理', '远程作用域标注只读');
}

// ⑤ 组件接线与渲染
{
  const rows = density.buildAppearanceSummaryRows({
    t, d: zh, themeMode: 'system', resolvedTheme: 'light', uiFontSize: 14,
    uiLanguage: 'auto', locale: 'zh',
  });
  cursor = 0; slots = [];
  const card = density.SettingsContextSummary({
    section: 'appearance', title: '当前生效', description: '说明', rows, columns: 2,
  });
  eq(card.props['data-testid'], 'settings-context-summary', '统一 data-testid');
  eq(card.props['data-settings-section'], 'appearance', '分区标识可在 DOM 区分');
  eq(card.props['data-variant'], 'card', '默认卡片变体');
  eq(card.props['aria-label'], '当前生效', '摘要块有可读名称');
  eq(walk(card).filter((node) => node.type === 'dt').length, 4, '每条事实一个 dt');
  ok(/sm:grid-cols-2/.test(walk(card).filter((node) => node.type === 'dl')[0].props.className),
    '外观摘要按两列排布（压住 1440×900 的空白）');

  cursor = 0; slots = [];
  const footer = density.SettingsContextSummary({
    section: 'ext-mcp', title: '当前作用域与入口', rows,
  });
  eq(footer.props['data-variant'], 'card', '未指定变体时仍是 card');
  cursor = 0; slots = [];
  const ext = density.SettingsContextSummary({
    section: 'ext-mcp', title: '当前作用域与入口', rows, variant: 'footer',
  });
  eq(ext.props['data-variant'], 'footer', '扩展页使用 footer 变体');
  ok(!/rounded-xl|bg-surface|shadow-2xs/.test(ext.props.className), 'footer 变体不再套一层卡片');
}

function walk(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  out.push(node);
  for (const child of node.children || []) walk(child, out);
  return out;
}

// ⑥ 源码接线：三区各一块，位置在真实内容之后
{
  const appearanceSrc = read('AppearanceSection.tsx');
  const systemSrc = read('SystemSection.tsx');
  const resourceSrc = read('ResourceSection.tsx');
  const pageSrc = read('SettingsPage.tsx');
  const densitySrc = read('settings-density.tsx');

  const mounted = [appearanceSrc, systemSrc, resourceSrc]
    .map((src) => (src.match(/<SettingsContextSummary/g) || []).length);
  eq(mounted, [1, 1, 1], '三个分区各挂且只挂一块摘要');

  for (const [name, src] of [['AppearanceSection', appearanceSrc], ['SystemSection', systemSrc]]) {
    ok(src.includes("from './settings-density'"), `${name} 从本切片组件导入`);
    ok(src.includes("from './settings-density-texts'"), `${name} 从本切片文案模块导入`);
    ok(src.includes("section=\"appearance\"") || src.includes('section="system"'), `${name} 写入分区标识`);
    ok(src.lastIndexOf('</SettingsGroup>') < src.indexOf('<SettingsContextSummary'),
      `${name} 摘要在最后一块 SettingsGroup 之后（填在空白处而不是插进表单）`);
  }

  ok(resourceSrc.includes('variant="footer"'), '资源页摘要走 footer 变体');
  ok(resourceSrc.indexOf('<SettingsContextSummary') > resourceSrc.indexOf('RESOURCE_METHODS[kind].list'),
    '资源页摘要在列表/空态与只读提示之后');
  ok(/locale=\{state\.locale\}/.test(pageSrc), 'SettingsPage 把 locale 传给资源页');
  ok(densitySrc.includes('data-testid="settings-context-summary"'), '统一 testid 只定义在摘要组件');
  ok(densitySrc.includes('data-settings-section={section}'), '分区属性只定义在摘要组件');
  ok(!/data-testid="settings-context-summary"/.test(appearanceSrc)
    && !/data-testid="settings-context-summary"/.test(systemSrc)
    && !/data-testid="settings-context-summary"/.test(resourceSrc),
  '分区文件不重复定义 testid（避免与组件内属性漂移）');
}

// ⑦ R29 a11y：i18n 成对、字号增减 aria 名区分、radiogroup 方向键、清空/关闭 label。
{
  const i18n = loadTs('../../i18n.ts', {
    '../main/ui-language': loadTs('../../../main/ui-language.ts'),
    './workbench-texts': loadTs('../../workbench-texts.ts'),
    './texts-wizard': loadTs('../../texts-wizard.ts'),
  });
  eq(Object.keys(i18n.CFG_TEXTS.zh).sort(), Object.keys(i18n.CFG_TEXTS.en).sort(),
    'R29：i18n CFG_TEXTS zh/en 键集成对');
  const tZh = i18n.createCfgTexts('zh');
  const tEn = i18n.createCfgTexts('en');
  const newKeys = [
    'cfgx.search.clear',
    'settings.appearance.fontSizeDecrease',
    'settings.appearance.fontSizeIncrease',
    'settings.appearance.terminalFontDecrease',
    'settings.appearance.terminalFontIncrease',
    'settings.models.outTokens',
    'settings.models.connAdvancedSummary',
    'cfg.localWb.terminalResizeAria',
  ];
  for (const key of newKeys) {
    ok(tZh(key) !== key && tEn(key) !== key, `R29：${key} zh/en 都有真值`);
    ok(tZh(key) !== tEn(key), `R29：${key} 中英不同`);
  }
  eq(tZh('cfgx.search.clear'), '清空搜索', 'R29：清空搜索 zh');
  eq(tEn('cfgx.search.clear'), 'Clear search', 'R29：清空搜索 en');
  const zhNames = ['fontSizeDecrease', 'fontSizeIncrease', 'terminalFontDecrease', 'terminalFontIncrease']
    .map((suffix) => tZh(`settings.appearance.${suffix}`));
  const enNames = ['fontSizeDecrease', 'fontSizeIncrease', 'terminalFontDecrease', 'terminalFontIncrease']
    .map((suffix) => tEn(`settings.appearance.${suffix}`));
  eq(new Set(zhNames).size, 4, 'R29：zh 四个字号增减无障碍名互不相同');
  eq(new Set(enNames).size, 4, 'R29：en 四个字号增减无障碍名互不相同');
  ok(/decrease/i.test(tEn('settings.appearance.fontSizeDecrease'))
    && /increase/i.test(tEn('settings.appearance.fontSizeIncrease')), 'R29：界面字号 en 名区分 decrease/increase');
  ok(/decrease/i.test(tEn('settings.appearance.terminalFontDecrease'))
    && /increase/i.test(tEn('settings.appearance.terminalFontIncrease')), 'R29：终端字号 en 名区分 decrease/increase');
  // R30 i18n：模型列表/连接高级项/终端拖拽 aria 的中英真实文案（不再是硬编码残片）。
  eq(tZh('settings.models.outTokens'), '输出', 'R30：输出 token 徽标 zh');
  eq(tEn('settings.models.outTokens'), 'out', 'R30：输出 token 徽标 en');
  eq(tZh('settings.models.connAdvancedSummary'), '· 超时 / 自定义请求头', 'R30：连接高级摘要 zh');
  eq(tEn('settings.models.connAdvancedSummary'), '· Timeout / Custom Headers', 'R30：连接高级摘要 en');
  eq(tZh('cfg.localWb.terminalResizeAria'), '调整终端面板高度', 'R30：终端高度拖拽 aria zh');
  eq(tEn('cfg.localWb.terminalResizeAria'), 'Resize terminal panel height', 'R30：终端高度拖拽 aria en');
  eq(tZh('settings.models.customEffortLabel', 'auto'), '自定义：auto', 'R30：自定义档位标签 zh');
  eq(tEn('settings.models.customEffortLabel', 'auto'), 'Custom: auto', 'R30：自定义档位标签 en');
  eq(tZh('settings.models.customEffortAria', 'm1'), 'm1 自定义推理强度', 'R30：自定义档位 aria zh');
  eq(tEn('settings.models.customEffortAria', 'm1'), 'm1 custom reasoning effort', 'R30：自定义档位 aria en');
  const modelListSrc = read('models-section-model-list.tsx');
  const panelsSrc = read('models-section-panels.tsx');
  ok(modelListSrc.includes("t('settings.models.outTokens')") && !modelListSrc.includes('out {formatTokenCount'),
    'R30：模型列表 out 徽标走 i18n');
  ok(modelListSrc.includes("t('settings.models.customEffortLabel'") && !modelListSrc.includes('`Custom: ${'),
    'R30：Custom 标签走 i18n');
  ok(modelListSrc.includes("t('settings.models.customEffortAria'") && !modelListSrc.includes('custom reasoning effort`'),
    'R30：custom effort aria 走 i18n');
  ok(panelsSrc.includes("t('settings.models.connAdvancedSummary')") && !panelsSrc.includes('· Timeout / Custom Headers'),
    'R30：连接高级摘要走 i18n');
  const workbenchSrc = read('../LocalWorkbenchRender.tsx');
  ok(workbenchSrc.includes("t('cfg.localWb.terminalResizeAria')") && !workbenchSrc.includes('ariaLabel="调整终端面板高度"'),
    'R30：终端拖拽 aria 走 i18n');

  const iconStub = new Proxy({}, { get: () => function Icon() { return null; } });
  const uiStub = {
    Button: function Button() { return null; },
    cn: (...parts) => parts.filter(Boolean).join(' '),
  };
  const settingsPrimitives = loadTs('SettingsPrimitives.tsx', {
    react,
    'lucide-react': iconStub,
    '../../ui': uiStub,
  });

  // 语言 / 分段控件 radiogroup：方向键移动选中并聚焦，Tab 不吞。
  {
    const options = [
      { value: 'zh', label: '中文' },
      { value: 'en', label: 'English' },
      { value: 'auto', label: '跟随系统' },
    ];
    let changed = null;
    cursor = 0; slots = [];
    const tree = settingsPrimitives.SegmentedControl({
      value: 'zh', options, label: '界面语言', onChange: (next) => { changed = next; },
    });
    const radios = walk(tree).filter((node) => node.props?.role === 'radio');
    eq(radios.length, 3, 'R29：语言 radiogroup 三个 radio');
    eq(radios.map((node) => node.props.tabIndex), [0, -1, -1], 'R29：语言 radiogroup roving tabindex 落在选中项');
    let focused = -1;
    radios.forEach((node, index) => { node.focus = () => { focused = index; }; });
    const keyEvent = (key) => ({
      key, defaultPrevented: false, propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; },
      currentTarget: { parentElement: { querySelectorAll: () => radios } },
    });
    const right = keyEvent('ArrowRight');
    radios[0].props.onKeyDown(right);
    eq(changed, 'en', 'R29：语言 radiogroup ArrowRight 更新选中');
    eq(focused, 1, 'R29：语言 radiogroup ArrowRight 聚焦下一 radio');
    eq(right.defaultPrevented, true, 'R29：语言方向键 preventDefault');
    changed = null; focused = -1;
    const left = keyEvent('ArrowLeft');
    radios[0].props.onKeyDown(left);
    eq(changed, 'auto', 'R29：语言 radiogroup ArrowLeft 从首项回环到末项');
    eq(focused, 2, 'R29：语言 radiogroup 回环后聚焦末项');
    changed = null;
    const tab = keyEvent('Tab');
    radios[0].props.onKeyDown(tab);
    eq(tab.defaultPrevented, false, 'R29：radiogroup Tab 放行');
    eq(changed, null, 'R29：radiogroup Tab 不改变选中');
    eq(settingsPrimitives.nextRadioIndex('ArrowRight', 0, 3), 1, 'R29：nextRadioIndex → 下一项');
    eq(settingsPrimitives.nextRadioIndex('ArrowLeft', 0, 3), 2, 'R29：nextRadioIndex 首项 ← 回环');
    eq(settingsPrimitives.nextRadioIndex('ArrowDown', 2, 3), 0, 'R29：nextRadioIndex ↓ 回环');
    eq(settingsPrimitives.nextRadioIndex('ArrowUp', 0, 3), 2, 'R29：nextRadioIndex ↑ 回环');
    eq(settingsPrimitives.nextRadioIndex('Home', 1, 3), 0, 'R29：nextRadioIndex Home');
    eq(settingsPrimitives.nextRadioIndex('End', 0, 3), 2, 'R29：nextRadioIndex End');
    eq(settingsPrimitives.nextRadioIndex('Tab', 0, 3), null, 'R29：nextRadioIndex 非导航键返回 null');
    eq(settingsPrimitives.nextRadioIndex('ArrowRight', 0, 0), null, 'R29：nextRadioIndex 空组返回 null');
  }

  // 外观页：字号增减 aria/title 走 i18n 且语义区分；主题 radiogroup 方向键 roving。
  const settingsTexts = loadTs('texts.ts', { '../../i18n': i18n });
  const t = settingsTexts.createSettingsTexts('zh');
  const appearance = loadTs('AppearanceSection.tsx', {
    react,
    'lucide-react': iconStub,
    '../../ui': uiStub,
    '../../theme/theme-mode': loadTs('../../theme/theme-mode.ts'),
    './SettingsPrimitives': settingsPrimitives,
    './settings-density': density,
    './settings-density-texts': texts,
    '../../local-agent/terminal-preferences': {
      loadTerminalFontSize: () => 14,
      saveTerminalFontSize: (value) => value,
    },
  });
  const prevWindow = globalThis.window;
  const prevReact = globalThis.React;
  globalThis.window = {
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  globalThis.React = react;
  try {
    let appliedTheme = null;
    const state = {
      t,
      themeMode: 'light',
      applyThemeMode: (mode) => { appliedTheme = mode; },
      uiFontSize: 14,
      applyUiFontSize: () => {},
      savedForm: { uiLanguage: 'auto' },
      locale: 'zh',
    };
    cursor = 0; slots = [];
    const tree = appearance.default({ state });
    const nodes = walk(tree);
    const radios = nodes.filter((node) => node.props?.role === 'radio');
    eq(radios.length, 3, 'R29：主题 radiogroup 三个 radio');
    eq(radios.map((node) => node.props.tabIndex), [0, -1, -1],
      'R29：主题 radiogroup roving tabindex 落在选中项');
    for (const suffix of ['fontSizeDecrease', 'fontSizeIncrease', 'terminalFontDecrease', 'terminalFontIncrease']) {
      const label = t(`settings.appearance.${suffix}`);
      const node = nodes.find((candidate) => candidate.props?.['aria-label'] === label);
      ok(node, `R29：渲染出 ${suffix} 的无障碍名`);
      eq(node?.props.title, label, `R29：${suffix} 的 title 与 aria-label 同走 i18n`);
    }
    ok(!nodes.some((node) => node.props?.['aria-label'] === 'Decrease font size'
      || node.props?.['aria-label'] === 'Increase font size'), 'R29：硬编码英文 aria 名已移除');
    let focused = -1;
    radios.forEach((node, index) => { node.focus = () => { focused = index; }; });
    const keyEvent = (key) => ({
      key, defaultPrevented: false, propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; },
      currentTarget: { parentElement: { querySelectorAll: () => radios } },
    });
    const right = keyEvent('ArrowRight');
    radios[0].props.onKeyDown(right);
    eq(appliedTheme, 'dark', 'R29：主题 radiogroup ArrowRight 更新选中');
    eq(focused, 1, 'R29：主题 radiogroup ArrowRight 聚焦下一 radio');
    eq(right.defaultPrevented, true, 'R29：主题方向键 preventDefault');

    state.themeMode = 'dark';
    cursor = 0; slots = [];
    const tree2 = appearance.default({ state });
    const radios2 = walk(tree2).filter((node) => node.props?.role === 'radio');
    eq(radios2.map((node) => node.props.tabIndex), [-1, 0, -1],
      'R29：主题切换后 roving tabindex 跟随选中项');
    radios2.forEach((node, index) => { node.focus = () => { focused = index; }; });
    focused = -1; appliedTheme = null;
    const left = keyEvent('ArrowLeft');
    left.currentTarget = { parentElement: { querySelectorAll: () => radios2 } };
    radios2[0].props.onKeyDown(left);
    eq(appliedTheme, 'system', 'R29：主题 radiogroup ArrowLeft 从首项回环到末项');
    eq(focused, 2, 'R29：主题回环后聚焦末项');
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevReact === undefined) delete globalThis.React;
    else globalThis.React = prevReact;
  }

  // 配置搜索清空按钮：无障碍名走 i18n，点击行为不变。
  const searchBox = loadTs('../config/ConfigSearchBox.tsx', {
    react,
    'lucide-react': iconStub,
    '../../ui': uiStub,
    './search-index': loadTs('../config/search-index.ts'),
  });
  let query = 'abc';
  cursor = 0; slots = [];
  const boxTree = searchBox.default({
    query, term: 'abc', results: [], sectionLabelOf: (section) => section,
    onQueryChange: (value) => { query = value; },
    onPick: () => {},
    t,
  });
  const clearButton = walk(boxTree).find((node) => node.props?.['aria-label'] === tZh('cfgx.search.clear'));
  ok(clearButton, 'R29：搜索清空按钮的无障碍名走 i18n');
  ok(!walk(boxTree).some((node) => node.props?.['aria-label'] === 'Clear search'),
    'R29：硬编码 Clear search 已移除');
  clearButton?.props.onClick();
  eq(query, '', 'R29：清空按钮仍调用 onQueryChange(空串)');

  // 浮层关闭按钮：可传 closeLabel，缺省保持旧行为 Close；ui 层不 import i18n。
  const radixStub = {
    Dialog: {
      Root: 'Dialog.Root', Trigger: 'Dialog.Trigger', Close: 'Dialog.Close', Portal: 'Dialog.Portal',
      Overlay: 'Dialog.Overlay', Content: 'Dialog.Content', Title: 'Dialog.Title', Description: 'Dialog.Description',
    },
    Popover: {
      Root: 'Popover.Root', Trigger: 'Popover.Trigger', Close: 'Popover.Close',
      Portal: 'Popover.Portal', Content: 'Popover.Content',
    },
    Tooltip: {
      Provider: 'Tooltip.Provider', Root: 'Tooltip.Root', Trigger: 'Tooltip.Trigger',
      Portal: 'Tooltip.Portal', Content: 'Tooltip.Content',
    },
    DropdownMenu: {
      Root: 'DropdownMenu.Root', Trigger: 'DropdownMenu.Trigger', Portal: 'DropdownMenu.Portal',
      Content: 'DropdownMenu.Content', Item: 'DropdownMenu.Item', Separator: 'DropdownMenu.Separator',
    },
    Tabs: { Root: 'Tabs.Root', List: 'Tabs.List', Trigger: 'Tabs.Trigger', Content: 'Tabs.Content' },
  };
  // C6（Wave30）：overlays.tsx 的 aria/Esc 判据移到了 ui/overlay-a11y.ts（同目录单源），
  // 这里按同一份真实实现注入，别打桩，免得自检和实现各说一套。
  const overlayA11y = loadTs('../../ui/overlay-a11y.ts');
  const overlays = loadTs('../../ui/overlays.tsx', {
    react,
    'radix-ui': radixStub,
    'lucide-react': iconStub,
    './cn': { cn: (...parts) => parts.filter(Boolean).join(' ') },
    './overlay-a11y': overlayA11y,
  });
  const defaultDialog = overlays.DialogContent({ children: 'body' });
  eq(walk(defaultDialog).find((node) => node.type === 'Dialog.Close')?.props['aria-label'], 'Close',
    'R29：DialogContent 缺省 closeLabel 兼容旧调用（Close）');
  const localizedDialog = overlays.DialogContent({ children: 'body', closeLabel: '关闭' });
  eq(walk(localizedDialog).find((node) => node.type === 'Dialog.Close')?.props['aria-label'], '关闭',
    'R29：DialogContent closeLabel 可传本地化文案');
  const hiddenClose = overlays.DialogContent({ children: 'body', showClose: false });
  ok(!walk(hiddenClose).some((node) => node.type === 'Dialog.Close'),
    'R29：showClose=false 仍不渲染关闭按钮');
  ok(!/from ['"]\.\.\/i18n['"]/.test(read('../../ui/overlays.tsx')),
    'R29：ui/overlays 不 import ../i18n（保持 ui 分层边界）');
  ok(!/aria-label="Close"/.test(read('../../ui/overlays.tsx')), 'R29：overlays 不再硬编码 Close');
  ok(read('../config/ConfigSearchBox.tsx').includes("aria-label={t('cfgx.search.clear')}"),
    'R29：ConfigSearchBox 清空按钮接线 i18n key');
  ok(!/aria-label="(Decrease|Increase) font size"/.test(read('AppearanceSection.tsx')),
    'R29：AppearanceSection 不再硬编码英文 aria-label');
}

console.log(`✔ settings-density selftest：${checks} 条断言通过`);

// R30：即时保存失败/重试路径（本文件既有断言不改，新增切片由独立文件承载）。
await import('./settings-instant-save.selftest.mjs');
