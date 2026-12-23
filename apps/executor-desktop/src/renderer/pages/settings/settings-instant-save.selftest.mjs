#!/usr/bin/env node
/**
 * R30 设置页即时保存失败路径自检（纯逻辑 + 组件接线，不跑 vite / e2e）。
 *
 * 覆盖：
 *  ① 成功路径：saveConfig 收到合并后的完整配置，savedForm/form 同步推进，显示「已自动保存」。
 *  ② 缺桥（electronAPI.saveConfig 不存在）：不显示成功提示，form 回滚到已落盘基线，
 *     给出错误；「重试」真的再次调用 saveConfig，成功后清错误并正常提示。
 *  ③ {ok:false}（主进程 resolve 拒绝）：同上，错误文案透传主进程原因。
 *  ④ reject（IPC 抛错）：同上，错误经 ipcErrorMessage 剥除包装前缀。
 *  ⑤ 失败会清掉上一次成功的自动保存提示；重试仍失败时保留错误。
 *  ⑥ SettingsFooter 渲染 role=alert 的错误行 + 重试按钮，点击真的调用 retryInstantSave；
 *     只有即时保存错误（isDirty=false）时也浮现保存栏；无错误时保持既有不渲染行为。
 *  ⑦ 新增 zh/en 文案成对且非键名，失败文案含「保存失败…重试」语义。
 *
 * 由 settings-density.selftest.mjs 尾部 import 驱动（npm run test:renderer 覆盖）。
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
    throw new Error(`settings-instant-save selftest: ${rel} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

// ── 最小 hook 调度器：useState 槽位 + useRef 持久对象；effect 不执行（非本测试面）──
let slots = [];
let refs = [];
let stateCursor = 0;
let refCursor = 0;
function resetReact() { slots = []; refs = []; stateCursor = 0; refCursor = 0; }
const react = {
  __esModule: true,
  createElement(type, props, ...children) {
    return {
      type: typeof type === 'function' ? (type.name || 'component') : String(type),
      props: props || {},
      children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
    };
  },
  useState(init) {
    const i = stateCursor++;
    if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init;
    const set = (value) => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; };
    return [slots[i], set];
  },
  useRef(init) {
    const i = refCursor++;
    if (!(i in refs)) refs[i] = { current: init };
    return refs[i];
  },
  useCallback(fn) { return fn; },
  useMemo(factory) { return factory(); },
  useEffect() {},
};

// ── 假 window / 桥 ───────────────────────────────────────────────────────────
const timers = [];
const clearedTimers = [];
const reloads = [];
const fakeWindow = {
  electronAPI: {},
  location: { reload: () => { reloads.push(true); } },
  setTimeout: (fn, ms) => { timers.push(ms); return timers.length; },
  clearTimeout: (id) => { clearedTimers.push(id); },
};
const realWindow = globalThis.window;
globalThis.window = fakeWindow;

// ── 依赖替身：只注入 use-config-state 真的会碰到的面 ────────────────────────
const ipcError = loadTs('../../ipc-error.ts');
const i18n = loadTs('../../i18n.ts', {
  '../main/ui-language': loadTs('../../../main/ui-language.ts'),
  './workbench-texts': loadTs('../../workbench-texts.ts'),
  './texts-wizard': loadTs('../../texts-wizard.ts'),
});
const settingsTexts = loadTs('texts.ts', { '../../i18n': i18n });

let seedSaved = {};
let seedForm = {};
let seedPending = false;
function useConfigSource(deps) {
  if (seedPending) {
    seedPending = false;
    deps.setForm(seedForm);
    deps.setSavedForm(seedSaved);
  }
  return { loaded: true, loadError: null, localIPs: [], externalSyncMsg: null, loadConfig: () => {} };
}

const stubs = {
  react,
  '../../number-input': {
    EXECUTOR_PORT: { fallback: 8000 },
    displayNumber: (value, fallback) => (value === undefined || value === null ? fallback : value),
  },
  '../../i18n': { resolveRendererLocale: () => 'zh' },
  '../../ipc-error': ipcError,
  '../../../main/config-restart': { restartRequiredFieldsDiffer: () => false },
  '../../utils/scroll-reduced': { prefersReducedMotion: () => true },
  '../../local-agent/api': { getProviders: async () => [] },
  '../../theme/theme-mode': { subscribeThemeModeChanged: () => () => {} },
  '../../theme/ui-font-size': {
    applyUiFontSizeDom: (px) => px,
    readStoredUiFontSize: () => 14,
  },
  '../config/dirty': {
    changedEntriesOf: () => [],
    dirtySectionsOf: () => new Set(),
  },
  '../config/connection-test-view': {
    classifyConnectionTest: () => ({ needsSave: false }),
    shouldPromptRetestAfterSave: () => false,
  },
  '../config/num-draft': {
    commitFromDraft: () => null,
    draftOrDisplay: (_drafts, _key, value, fallback) => String(value ?? fallback),
    settleDraft: (_rule, raw) => ({ parsed: Number(raw) || 0, clamped: false }),
    withoutKey: (obj, key) => {
      const next = { ...obj };
      delete next[key];
      return next;
    },
  },
  '../config/search-index': {
    normalizeSearchTerm: (query) => String(query).trim(),
    searchResultsOf: () => [],
  },
  '../config/search-config': { FIELD_SEARCH_KEYWORDS: {} },
  '../config/use-config-source': { useConfigSource },
  '../config/use-config-writer': {
    useConfigWriter: () => ({
      saving: false,
      checkingSaveImpact: false,
      saveImpact: null,
      saveError: null,
      setSaveImpact: () => {},
      setSaveError: () => {},
      save: async () => {},
      requestSave: async () => {},
    }),
  },
  '../config/use-local-model-deeplink': {
    useLocalModelDeepLink: () => undefined,
    useConnectionDeepLink: () => undefined,
    useConfigSectionDeepLink: () => undefined,
  },
  './texts': settingsTexts,
  './model': {
    DIRTY_VIEW_FIELD_KEYS: {},
    EXPLICIT_SAVE_FIELD_KEYS: new Set(),
    FIELD_LABEL_KEYS: [],
    VIEWS: [{ id: 'general', labelKey: 'settings.view.general', descKey: 'settings.view.generalDesc' }],
    VIEW_FIELD_KEYS: { general: [] },
  },
  './view-state': {
    initialView: 'general',
    languageChangeReloadsUi: () => false,
    languageReloadScrollTop: () => 0,
    setActiveViewForReload: () => {},
  },
  './utils': {
    applyThemeMode: () => {},
    initialThemeMode: 'system',
    agentValueLabel: (_t, _value, fallback = '') => fallback,
    parseListText: () => [],
  },
  './use-config-io-state': { useConfigIoState: () => ({}) },
  './use-clamp-notice': { useClampNotice: () => ({ notice: null, report: () => {}, clear: () => {} }) },
  './use-config-state-parts': {
    createConnectionTester: () => ({}),
    createDiscardChanges: () => () => {},
    createFieldValidators: () => ({
      validateAdminApiUrl: () => {},
      validateRequired: () => {},
      validatePortRange: () => {},
      validateDomains: () => {},
    }),
  },
};

const { useConfigState } = loadTs('use-config-state.ts', stubs);

function renderHook() {
  stateCursor = 0;
  refCursor = 0;
  return useConfigState();
}

/** 以给定已落盘基线启动一个全新 hook 实例，返回可直接读取 state 的函数。 */
function freshHook(seed) {
  resetReact();
  seedSaved = { ...seed };
  seedForm = { ...seed };
  seedPending = true;
  renderHook();
  const state = renderHook();
  return {
    state,
    read: () => renderHook(),
  };
}

try {
  // ① 成功路径：合并基线写盘、savedForm 推进、正常提示。
  {
    const calls = [];
    fakeWindow.electronAPI = { saveConfig: async (cfg) => { calls.push(cfg); return { ok: true }; } };
    const h = freshHook({ notifyEnabled: true, logLevel: 'info', uiLanguage: 'zh' });
    eq(h.state.form.notifyEnabled, true, 'R30 成功：初始 form 基线来自磁盘');
    await h.state.instantSave({ notifyEnabled: false });
    const s = h.read();
    eq(calls.length, 1, 'R30 成功：saveConfig 调用一次');
    eq(calls[0].notifyEnabled, false, 'R30 成功：写盘载荷含本次 patch');
    eq(calls[0].logLevel, 'info', 'R30 成功：写盘载荷保留已落盘基线其它字段');
    eq(s.form.notifyEnabled, false, 'R30 成功：form 为新值');
    eq(s.savedForm.notifyEnabled, false, 'R30 成功：savedForm 推进到新基线');
    eq(s.autoSaveToast, true, 'R30 成功：显示已自动保存提示');
    eq(s.instantSaveError, null, 'R30 成功：无错误');
    eq(s.instantSaveRetrying, false, 'R30 成功：非重试态');
  }

  // ② 缺桥：不显示成功，回滚 form，留下错误；补桥后重试真的再次调用 saveConfig。
  {
    fakeWindow.electronAPI = {};
    const h = freshHook({ notifyEnabled: true, notifyQuietHoursEnabled: false });
    await h.state.instantSave({ notifyEnabled: false });
    let s = h.read();
    eq(s.autoSaveToast, false, 'R30 缺桥：不得显示已自动保存');
    ok(typeof s.instantSaveError === 'string' && s.instantSaveError.length > 0,
      'R30 缺桥：给出错误文案');
    ok(s.instantSaveError.includes('缺少配置桥接'), 'R30 缺桥：错误说明缺桥原因');
    eq(s.form.notifyEnabled, true, 'R30 缺桥：form 回滚到已落盘基线');
    eq(s.savedForm.notifyEnabled, true, 'R30 缺桥：savedForm 不推进');
    eq(s.form, s.savedForm, 'R30 缺桥：form 与 savedForm 语义一致');

    const calls = [];
    fakeWindow.electronAPI = { saveConfig: async (cfg) => { calls.push(cfg); return { ok: true }; } };
    await s.retryInstantSave();
    s = h.read();
    eq(calls.length, 1, 'R30 缺桥：重试真的再次调用 saveConfig');
    eq(calls[0].notifyEnabled, false, 'R30 缺桥：重试沿用原 patch');
    eq(s.instantSaveError, null, 'R30 缺桥：重试成功后清错误');
    eq(s.autoSaveToast, true, 'R30 缺桥：重试成功后正常提示已自动保存');
    eq(s.form.notifyEnabled, false, 'R30 缺桥：重试成功后 form 为新值');
    eq(s.savedForm.notifyEnabled, false, 'R30 缺桥：重试成功后 savedForm 推进');
  }

  // ③ {ok:false}：主进程 resolve 的拒绝不是成功；原因透传；重试成功。
  {
    let calls = 0;
    fakeWindow.electronAPI = {
      saveConfig: async () => { calls += 1; return { ok: false, error: 'config:save rejected: invalid origin' }; },
    };
    const h = freshHook({ logLevel: 'info', notifyEnabled: true });
    await h.state.instantSave({ logLevel: 'debug' });
    let s = h.read();
    eq(calls, 1, 'R30 ok:false：saveConfig 调用一次');
    eq(s.autoSaveToast, false, 'R30 ok:false：不得显示已自动保存');
    ok(s.instantSaveError.includes('invalid origin'), 'R30 ok:false：主进程错误原因透传');
    eq(s.form.logLevel, 'info', 'R30 ok:false：form 回滚到已落盘基线');
    eq(s.savedForm.logLevel, 'info', 'R30 ok:false：savedForm 不推进');
    eq(s.form, s.savedForm, 'R30 ok:false：form 与 savedForm 语义一致');

    const retryCalls = [];
    fakeWindow.electronAPI = { saveConfig: async (cfg) => { retryCalls.push(cfg); return { ok: true }; } };
    await s.retryInstantSave();
    s = h.read();
    eq(retryCalls.length, 1, 'R30 ok:false：重试真的再次调用 saveConfig');
    eq(retryCalls[0].logLevel, 'debug', 'R30 ok:false：重试沿用原 patch');
    eq(s.instantSaveError, null, 'R30 ok:false：重试成功后清错误');
    eq(s.autoSaveToast, true, 'R30 ok:false：重试成功后正常提示');
    eq(s.form.logLevel, 'debug', 'R30 ok:false：重试成功后 form 为新值');
    eq(s.savedForm.logLevel, 'debug', 'R30 ok:false：重试成功后 savedForm 推进');
  }

  // ④ reject：IPC 抛错走 catch，不显示成功，回滚，错误可读；重试成功。
  {
    fakeWindow.electronAPI = {
      saveConfig: async () => {
        throw new Error("Error invoking remote method 'config:save': Error: disk is full");
      },
    };
    const h = freshHook({ notifyEnabled: true, agentEnabled: false });
    await h.state.instantSave({ notifyEnabled: false });
    let s = h.read();
    eq(s.autoSaveToast, false, 'R30 reject：不得显示已自动保存');
    eq(s.instantSaveError, 'disk is full', 'R30 reject：错误经 ipcErrorMessage 剥除包装前缀');
    eq(s.form.notifyEnabled, true, 'R30 reject：form 回滚到已落盘基线');
    eq(s.savedForm.notifyEnabled, true, 'R30 reject：savedForm 不推进');
    eq(s.form, s.savedForm, 'R30 reject：form 与 savedForm 语义一致');

    const calls = [];
    fakeWindow.electronAPI = { saveConfig: async (cfg) => { calls.push(cfg); return { ok: true }; } };
    await s.retryInstantSave();
    s = h.read();
    eq(calls.length, 1, 'R30 reject：重试真的再次调用 saveConfig');
    eq(calls[0].notifyEnabled, false, 'R30 reject：重试沿用原 patch');
    eq(s.instantSaveError, null, 'R30 reject：重试成功后清错误');
    eq(s.autoSaveToast, true, 'R30 reject：重试成功后正常提示');
    eq(s.form.notifyEnabled, false, 'R30 reject：重试成功后 form 为新值');
    eq(s.savedForm.notifyEnabled, false, 'R30 reject：重试成功后 savedForm 推进');
  }

  // ⑤ 先成功后失败：旧的成功提示必须消失；重试仍失败保留错误与可重试 patch。
  {
    fakeWindow.electronAPI = { saveConfig: async () => ({ ok: true }) };
    const h = freshHook({ notifyEnabled: true, logLevel: 'info' });
    await h.state.instantSave({ notifyEnabled: false });
    eq(h.read().autoSaveToast, true, 'R30 先成功后失败：成功提示已出现');
    fakeWindow.electronAPI = {
      saveConfig: async () => ({ ok: false, error: 'still rejected' }),
    };
    await h.read().instantSave({ logLevel: 'debug' });
    let s = h.read();
    eq(s.autoSaveToast, false, 'R30 先成功后失败：失败时清掉旧成功提示');
    ok(s.instantSaveError.includes('still rejected'), 'R30 先成功后失败：新错误可见');
    eq(s.form.notifyEnabled, false, 'R30 先成功后失败：上一次成功值保留为基线');
    eq(s.form.logLevel, 'info', 'R30 先成功后失败：本次失败字段回滚');
    eq(s.savedForm, s.form, 'R30 先成功后失败：form 与 savedForm 一致');

    await s.retryInstantSave();
    s = h.read();
    eq(s.instantSaveError, 'still rejected', 'R30 重试仍失败：错误保留');
    eq(s.autoSaveToast, false, 'R30 重试仍失败：不显示成功提示');
    eq(s.form.logLevel, 'info', 'R30 重试仍失败：form 仍为已落盘基线');
    eq(s.instantSaveRetrying, false, 'R30 重试仍失败：重试态复位');

    const calls = [];
    fakeWindow.electronAPI = { saveConfig: async (cfg) => { calls.push(cfg); return { ok: true }; } };
    await s.retryInstantSave();
    s = h.read();
    eq(calls.length, 1, 'R30 重试仍失败后再重试：再次调用 saveConfig');
    eq(calls[0].logLevel, 'debug', 'R30 重试仍失败后再重试：仍用原 patch');
    eq(s.instantSaveError, null, 'R30 重试仍失败后再重试：成功清错误');
    eq(s.autoSaveToast, true, 'R30 重试仍失败后再重试：成功正常提示');
  }

  // ⑥ 旧桥返回 undefined 仍按成功处理（兼容既有 preload 契约）。
  {
    fakeWindow.electronAPI = { saveConfig: async () => undefined };
    const h = freshHook({ notifyEnabled: true });
    await h.state.instantSave({ notifyEnabled: false });
    const s = h.read();
    eq(s.autoSaveToast, true, 'R30 兼容：undefined 返回值按成功处理');
    eq(s.instantSaveError, null, 'R30 兼容：undefined 返回值不产生错误');
    eq(s.savedForm.notifyEnabled, false, 'R30 兼容：undefined 返回值推进基线');
  }

  // ⑦ SettingsFooter：仅即时保存错误（isDirty=false）也显示 role=alert 与重试按钮。
  {
    let retried = 0;
    const iconStub = new Proxy({}, { get: () => function Icon() { return null; } });
    const uiStub = {
      Badge: function Badge() { return null; },
      Button: function Button() { return null; },
    };
    const footer = loadTs('SettingsFooter.tsx', {
      react,
      'lucide-react': iconStub,
      '../../ui': uiStub,
      '../../components/ConfirmBar': { __esModule: true, default: function ConfirmBar() { return null; } },
      './utils': { formatDiffValue: () => '' },
    });
    const prevReact = globalThis.React;
    globalThis.React = stubs.react;
    const zh = settingsTexts.createSettingsTexts('zh');
    const baseState = {
      t: zh,
      writer: { saving: false, checkingSaveImpact: false, saveError: null, saveImpact: null },
      isDirty: false,
      changedEntries: [],
      saved: false,
      showDiff: false,
      setShowDiff: () => {},
      instantSaveError: '磁盘已满',
      instantSaveRetrying: false,
      retryInstantSave: async () => { retried += 1; },
      saveButtonRef: { current: null },
      viewChangesRef: { current: null },
      discardChanges: () => {},
      savedForm: {},
      form: {},
    };
    const walk = (node, out = []) => {
      if (!node || typeof node !== 'object') return out;
      out.push(node);
      for (const child of node.children || []) walk(child, out);
      return out;
    };
    try {
      const quiet = footer.default({ state: { ...baseState, instantSaveError: null } });
      eq(quiet, null, 'R30 Footer：无错误且不脏时保持既有不渲染行为');

      const tree = footer.default({ state: baseState });
      const nodes = walk(tree);
      const alert = nodes.find((node) => node.props?.role === 'alert'
        && node.props?.['data-testid'] === 'cfg-instant-save-error');
      ok(alert, 'R30 Footer：isDirty=false 时仅即时保存错误也浮现 role=alert');
      const alertText = walk(alert).flatMap((node) => node.children).filter((c) => typeof c === 'string').join('');
      ok(alertText.includes('保存失败') && alertText.includes('磁盘已满') && alertText.includes('重试'),
        'R30 Footer：错误文案含「保存失败…重试」与原因');
      const retryButton = walk(alert).find((node) => node.type === 'Button'
        && (node.children || []).some((c) => c === '重试'));
      ok(retryButton, 'R30 Footer：错误行带「重试」按钮');
      eq(retryButton.props.disabled, false, 'R30 Footer：非重试态按钮可点');
      retryButton.props.onClick();
      eq(retried, 1, 'R30 Footer：点击重试真的调用 retryInstantSave');

      const retrying = walk(footer.default({
        state: { ...baseState, instantSaveRetrying: true },
      })).find((node) => node.type === 'Button'
        && (node.children || []).some((c) => c === '正在重试…'));
      ok(retrying, 'R30 Footer：重试中按钮文案为「正在重试…」');
      eq(retrying.props.disabled, true, 'R30 Footer：重试中按钮禁用');
    } finally {
      if (prevReact === undefined) delete globalThis.React;
      else globalThis.React = prevReact;
    }
  }

  // ⑧ 文案：新增键 zh/en 成对、非键名；失败文案包含「保存失败」与「重试」。
  {
    const zh = settingsTexts.createSettingsTexts('zh');
    const en = settingsTexts.createSettingsTexts('en');
    const keys = [
      'settings.general.autoSaveFailed',
      'settings.general.autoSaveUnknownError',
      'settings.general.autoSaveRetry',
      'settings.general.autoSaveRetrying',
      'settings.general.autoSaveBridgeMissing',
      'settings.general.autoSaveRejected',
    ];
    for (const key of keys) {
      ok(zh(key) !== key, `R30 文案：zh ${key} 已登记`);
      ok(en(key) !== key, `R30 文案：en ${key} 已登记`);
      ok(zh(key) !== en(key), `R30 文案：${key} 中英不同`);
    }
    const zhFailed = zh('settings.general.autoSaveFailed', '磁盘已满');
    ok(zhFailed.includes('保存失败') && zhFailed.includes('磁盘已满') && zhFailed.includes('重试'),
      'R30 文案：zh 失败文案含保存失败、原因与重试引导');
    const enFailed = en('settings.general.autoSaveFailed', 'disk full');
    ok(/save failed/i.test(enFailed) && enFailed.includes('disk full') && /try again/i.test(enFailed),
      'R30 文案：en 失败文案含 Save failed、原因与 Try again');
    eq(zh('settings.general.autoSaveRetry'), '重试', 'R30 文案：zh 重试按钮');
    eq(en('settings.general.autoSaveRetry'), 'Retry', 'R30 文案：en 重试按钮');
  }

  // ⑨ 源码接线：Footer 使用新状态；hook 的 saveConfig 检查 ok:false 且有重试实现。
  {
    const footerSrc = read('SettingsFooter.tsx');
    const hookSrc = read('use-config-state.ts');
    ok(footerSrc.includes('role="alert"'), 'R30 接线：Footer 有 role=alert 错误行');
    ok(footerSrc.includes('state.retryInstantSave()'), 'R30 接线：Footer 重试按钮调用 retryInstantSave');
    ok(footerSrc.includes('instantSaveError !== null'), 'R30 接线：Footer 错误参与 showBar 判据');
    ok(/ok\s*===\s*false/.test(hookSrc), 'R30 接线：hook 显式检查 saveConfig 返回 ok:false');
    ok(hookSrc.includes('retryInstantSave'), 'R30 接线：hook 导出重试函数');
    ok(hookSrc.includes("typeof bridge?.saveConfig !== 'function'"), 'R30 接线：hook 检查缺桥');
  }

  console.log(`✔ settings-instant-save selftest：${checks} 条断言通过`);
} finally {
  if (realWindow === undefined) delete globalThis.window;
  else globalThis.window = realWindow;
}
