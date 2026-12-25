/**
 * 可配置快捷键纯模块自检：默认表、归一坏值、localStorage 容错、冲突、
 * resolver 新旧兼容、App/设置源码接线。直接 Node ESM import，无需 React/DOM。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as shortcutPreferences from './workbench-shortcuts.ts';
import {
  DEFAULT_SHORTCUT_BINDINGS,
  SHORTCUT_ACTIONS,
  SHORTCUT_CHANGED_EVENT,
  SHORTCUT_STORAGE_KEY,
  findShortcutConflicts,
  loadShortcutBindings,
  normalizeShortcutBinding,
  resetShortcutBindings,
  resolveGlobalShortcut,
  sanitizeShortcutBindings,
  saveShortcutBindings,
} from './workbench-shortcuts.ts';

const here = dirname(fileURLToPath(import.meta.url));
let checked = 0;
const eq = (got, want, msg) => {
  checked += 1;
  assert.deepEqual(got, want, `${msg}（得到 ${JSON.stringify(got)}，期望 ${JSON.stringify(want)}）`);
};
const ok = (cond, msg) => {
  checked += 1;
  assert.ok(cond, msg);
};

// ① 默认表完全保持当前行为。
eq(DEFAULT_SHORTCUT_BINDINGS['command-palette'], 'k', '命令中心默认 K');
eq(DEFAULT_SHORTCUT_BINDINGS['tab-7'], '7', '页签 7 默认');
eq(DEFAULT_SHORTCUT_BINDINGS['tab-8'], '8', '页签 8（数字员工）默认');
eq(DEFAULT_SHORTCUT_BINDINGS['toggle-sidebar'], 'b', '侧栏默认 B');
eq(DEFAULT_SHORTCUT_BINDINGS['toggle-terminal'], 'j', '终端默认 J');
eq(DEFAULT_SHORTCUT_BINDINGS['open-settings'], ',', '设置默认逗号');
eq(DEFAULT_SHORTCUT_BINDINGS['new-session'], 'n', '新建会话默认 N');
eq(SHORTCUT_ACTIONS.length, 16, '共 16 个真实动作（13 既有 + C10 三个员工动作）');

// ② 归一：只收单键，拒绝修饰/组合/IME/超长/空。
eq(normalizeShortcutBinding('K'), 'k', '大写归一');
eq(normalizeShortcutBinding(' ctrl+k '), 'k', '剥离主修饰前缀');
eq(normalizeShortcutBinding('Meta+,'), ',', '逗号键可用');
eq(normalizeShortcutBinding('Ctrl+K'), 'k', '主修饰前缀允许');
for (const bad of ['', '  ', null, undefined, 42, 'alt+x', 'Shift+A', 'ctrl', '⌘K', 'a+b', 'x'.repeat(100), '过程']) {
  eq(normalizeShortcutBinding(bad), null, `拒绝非法键位 ${JSON.stringify(bad)}`);
}

// ③ load/save 容错：坏 JSON / 超长 / 非法值 / 缺字段一律回落默认。
function fakeStorage(initial = null) {
  const data = new Map();
  if (initial !== null) data.set(SHORTCUT_STORAGE_KEY, initial);
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    raw: (key) => data.get(key),
  };
}
eq(loadShortcutBindings(fakeStorage('{bad json')), DEFAULT_SHORTCUT_BINDINGS, '坏 JSON 回落默认');
eq(loadShortcutBindings(fakeStorage('x'.repeat(5000))), DEFAULT_SHORTCUT_BINDINGS, '超长字符串回落默认');
eq(loadShortcutBindings(fakeStorage(JSON.stringify({ 'command-palette': 'alt+x' }))), DEFAULT_SHORTCUT_BINDINGS,
  '非法键位回落默认');
const partial = loadShortcutBindings(fakeStorage(JSON.stringify({ 'command-palette': 'p' })));
eq(partial['command-palette'], 'p', '合法部分覆盖生效');
eq(partial['tab-1'], '1', '未覆盖动作保持默认');
eq(sanitizeShortcutBindings({ ...DEFAULT_SHORTCUT_BINDINGS, 'new-session': 'Ctrl+N' })['new-session'], 'n',
  'sanitize 归一主修饰前缀');
const store = fakeStorage();
let dispatched = 0;
globalThis.window = {
  dispatchEvent() { dispatched += 1; },
};
const saved = saveShortcutBindings({ ...DEFAULT_SHORTCUT_BINDINGS, 'command-palette': 'P' }, store);
eq(saved['command-palette'], 'p', 'save 归一大小写');
eq(JSON.parse(store.raw(SHORTCUT_STORAGE_KEY))['command-palette'], 'p', 'save 真写 localStorage');
eq(dispatched > 0, true, 'save 派发变更事件');
eq(saveShortcutBindings({ ...DEFAULT_SHORTCUT_BINDINGS, 'tab-1': 'alt+1' }, store), DEFAULT_SHORTCUT_BINDINGS,
  '非法 save 回落默认');
eq(resetShortcutBindings(store), DEFAULT_SHORTCUT_BINDINGS, 'reset 回默认');
eq(JSON.parse(store.raw(SHORTCUT_STORAGE_KEY))['command-palette'], 'k', 'reset 落盘');
delete globalThis.window;

// ④ 冲突检测。
const conflicted = findShortcutConflicts({ ...DEFAULT_SHORTCUT_BINDINGS, 'toggle-sidebar': 'j' });
eq(conflicted.length, 1, '重复键位报一条冲突');
eq(conflicted[0].first, 'toggle-sidebar', '冲突指向先占动作');
eq(conflicted[0].second, 'toggle-terminal', '冲突指向后占动作');
eq(findShortcutConflicts(DEFAULT_SHORTCUT_BINDINGS).length, 0, '默认无冲突');

// ⑤ resolver 新旧兼容：不传绑定与旧真值表完全一致；传绑定按 action 反查。
const event = (key, extra = {}) => ({
  key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
  isComposing: false, ...extra,
});
for (const mod of ['ctrlKey', 'metaKey']) {
  const m = { [mod]: true };
  eq(resolveGlobalShortcut(event('k', m)), 'command-palette', `${mod}+K 默认命令中心`);
  for (let i = 1; i <= 7; i += 1) {
    eq(resolveGlobalShortcut(event(String(i), m)), `tab-${i}`, `${mod}+${i} 默认页签`);
  }
  eq(resolveGlobalShortcut(event('b', m)), 'toggle-sidebar', `${mod}+B 默认侧栏`);
  eq(resolveGlobalShortcut(event('j', m)), 'toggle-terminal', `${mod}+J 默认终端`);
  eq(resolveGlobalShortcut(event(',', m)), 'open-settings', `${mod}+, 默认设置`);
  eq(resolveGlobalShortcut(event('n', m)), 'new-session', `${mod}+N 默认新建`);
}
for (const editable of [{ editable: true }, { targetTag: 'INPUT' }, { targetTag: 'textarea' }]) {
  eq(resolveGlobalShortcut(event('p', { ctrlKey: true, ...editable })), null, '可编辑目标下改键动作不触发');
  eq(resolveGlobalShortcut(event('k', { ctrlKey: true, ...editable })), 'command-palette', '可编辑目标下 K 保留');
  eq(resolveGlobalShortcut(event('3', { ctrlKey: true, ...editable })), 'tab-3', '可编辑目标下 3 保留');
}
const rebound = { ...DEFAULT_SHORTCUT_BINDINGS, 'command-palette': 'p', 'toggle-sidebar': 'y' };
eq(resolveGlobalShortcut(event('p', { ctrlKey: true }), rebound), 'command-palette', '改键后新键生效');
eq(resolveGlobalShortcut(event('k', { ctrlKey: true }), rebound), null, '改键后旧键失效');
eq(resolveGlobalShortcut(event('y', { ctrlKey: true, targetTag: 'DIV' }), rebound), 'toggle-sidebar', '改键侧栏生效');
eq(resolveGlobalShortcut(event('y', { ctrlKey: true, editable: true }), rebound), null, '改键侧栏仍受输入框保护');
eq(resolveGlobalShortcut(event('p', { ctrlKey: true, isComposing: true }), rebound), null, 'IME 仍拒绝');
eq(resolveGlobalShortcut(event('p', { ctrlKey: true, keyCode: 229 }), rebound), null, 'keyCode 229 仍拒绝');
eq(resolveGlobalShortcut(event('p', { ctrlKey: true, altKey: true }), rebound), null, 'Alt 仍拒绝');
eq(resolveGlobalShortcut(event('p', { ctrlKey: true, shiftKey: true }), rebound), null, 'Shift 仍拒绝');

// ⑥ 源码接线：App 使用绑定与事件；设置页渲染分区与表格。
const appSrc = readFileSync(resolve(here, '../App.tsx'), 'utf8');
ok(/resolveGlobalShortcut\([\s\S]*?shortcutBindingsRef\.current\)/.test(appSrc), 'App 传入当前绑定');
ok(/SHORTCUT_CHANGED_EVENT/.test(appSrc) && /'storage'/.test(appSrc), 'App 监听变更与 storage 事件');
const pageSrc = readFileSync(resolve(here, '../pages/settings/SettingsPage.tsx'), 'utf8');
ok(/active === 'shortcuts'/.test(pageSrc), '设置页渲染 shortcuts 视图');
const sectionSrc = readFileSync(resolve(here, '../pages/settings/ShortcutSettingsSection.tsx'), 'utf8');
ok(/shortcut-row-/.test(sectionSrc) && /shortcut-reset-defaults/.test(sectionSrc), '设置分区含测试锚点与恢复默认');
const navSrc = readFileSync(resolve(here, '../pages/settings/model.ts'), 'utf8');
ok(/viewIds: \['general', 'appearance', 'shortcuts'\]/.test(navSrc), '快捷键归入基础设置组');

// ⑦ R29 a11y：改键捕获 Tab 放行、Esc 取消还焦、提示 aria-live（真执行组件）。
{
  const loadTsx = (rel, deps) => {
    const file = resolve(here, rel);
    const js = ts.transpileModule(readFileSync(file, 'utf8'), {
      fileName: file,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
        jsx: ts.JsxEmit.React, esModuleInterop: true,
      },
    }).outputText;
    const mod = { exports: {} };
    new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
      if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
      throw new Error(`shortcut-preferences selftest: ${rel} 出现未注入依赖 ${spec}`);
    });
    return mod.exports;
  };

  // 最小 hook 运行时：useState/useRef/useMemo/useCallback/useEffect，按依赖重跑并清理 effect。
  const slots = [];
  let cursor = 0;
  let dirty = false;
  let pendingEffects = [];
  const react = {
    __esModule: true,
    createElement(type, props, ...children) {
      return {
        type: typeof type === 'function' ? (type.name || 'component') : String(type),
        props: props || {},
        children: children.flat(Infinity).filter((v) => v !== null && v !== undefined && v !== false && v !== true),
      };
    },
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { value: typeof initial === 'function' ? initial() : initial };
      const slot = slots[index];
      return [slot.value, (next) => {
        const value = typeof next === 'function' ? next(slot.value) : next;
        if (!Object.is(value, slot.value)) { slot.value = value; dirty = true; }
      }];
    },
    useRef(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { current: initial };
      return slots[index];
    },
    useMemo(factory, deps) {
      const index = cursor++;
      const prev = slots[index];
      if (!prev || !prev.deps || deps.some((dep, i) => !Object.is(dep, prev.deps[i]))) {
        slots[index] = { deps, value: factory() };
      }
      return slots[index].value;
    },
    useCallback(fn, deps) {
      return react.useMemo(() => fn, deps);
    },
    useEffect(effect, deps) {
      const index = cursor++;
      const prev = slots[index];
      const changed = !prev || !prev.deps || !deps || deps.some((dep, i) => !Object.is(dep, prev.deps[i]));
      slots[index] = { deps, cleanup: prev?.cleanup };
      if (changed) pendingEffects.push({ index, effect });
    },
  };
  react.default = react;

  const listeners = new Map();
  const listenerCapture = new Map();
  const store = new Map();
  const fakeWindow = {
    localStorage: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => { store.set(key, String(value)); },
      removeItem: (key) => { store.delete(key); },
    },
    addEventListener(type, fn, options) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      if (!listenerCapture.has(type)) listenerCapture.set(type, new Map());
      listenerCapture.get(type).set(fn, options === true || options?.capture === true);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
      listenerCapture.get(type)?.delete(fn);
    },
    dispatchEvent() { return true; },
  };
  const previousWindow = globalThis.window;
  const previousReact = globalThis.React;
  globalThis.window = fakeWindow;
  globalThis.React = react;
  try {
    const shortcutTexts = loadTsx('../pages/settings/shortcut-settings-texts.ts', {
      '../../i18n': { resolveRendererLocale: () => 'zh' },
    });
    const section = loadTsx('../pages/settings/ShortcutSettingsSection.tsx', {
      react,
      '../../ui': { Kbd: (props) => ({ type: 'kbd', props }) },
      '../../shortcuts/platform': { primaryModifier: () => 'Ctrl' },
      '../../shortcuts/shortcut-preferences': shortcutPreferences,
      './shortcut-settings-texts': shortcutTexts,
      './GlobalShortcutToggle': { default: (props) => ({ type: 'GlobalShortcutToggle', props }) },
    });
    let tree = null;
    const flushEffects = () => {
      const list = pendingEffects;
      pendingEffects = [];
      for (const { index, effect } of list) {
        const slot = slots[index];
        if (typeof slot.cleanup === 'function') slot.cleanup();
        const cleanup = effect();
        slot.cleanup = typeof cleanup === 'function' ? cleanup : undefined;
      }
    };
    const render = () => {
      for (let i = 0; i < 20; i += 1) {
        dirty = false;
        cursor = 0;
        tree = section.default({ state: { locale: 'zh' } });
        flushEffects();
        if (!dirty) return tree;
      }
      throw new Error('shortcut-preferences selftest: 组件渲染未收敛');
    };
    const walk = (node, out = []) => {
      if (!node || typeof node !== 'object') return out;
      if (Array.isArray(node)) { for (const child of node) walk(child, out); return out; }
      out.push(node);
      if (node.children) walk(node.children, out);
      return out;
    };
    const byTestId = (id) => walk(tree).find((node) => node.props?.['data-testid'] === id);
    const keyEvent = (key, extra = {}) => ({
      key, defaultPrevented: false, propagationStopped: false,
      ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
      isComposing: false, keyCode: 0, ...extra,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; },
    });
    const keydownListeners = () => [...(listeners.get('keydown') ?? [])];
    const keydownCaptures = () => [...(listenerCapture.get('keydown')?.values() ?? [])];
    const captureHintShown = () => walk(tree).some((node) => node.props?.role === 'status');
    const changeButtons = () => walk(tree)
      .filter((node) => String(node.props?.['data-testid'] ?? '').startsWith('shortcut-change-'));
    // 模拟浏览器在 window capture 阶段对当前已注册监听逐个派发 keydown。
    const dispatchToWindow = (event) => {
      for (const fn of keydownListeners()) fn(event);
      return event;
    };

    // ── 非 capture 态回归：不注册 window keydown 监听，Tab/Enter 都不被吞 ──
    render();
    ok(!captureHintShown(), '初始未进入捕获态');
    eq(keydownListeners().length, 0, '非捕获态不注册 window keydown 监听');
    {
      const idleTab = dispatchToWindow(keyEvent('Tab'));
      eq([idleTab.defaultPrevented, idleTab.propagationStopped], [false, false],
        '非捕获态 Tab 不被拦截（普通输入框/对话区 Tab 行为不变）');
      const idleEnter = dispatchToWindow(keyEvent('Enter'));
      eq(idleEnter.defaultPrevented, false, '非捕获态 Enter 不被拦截');
    }

    const trigger = byTestId('shortcut-change-command-palette');
    ok(trigger && typeof trigger.props.onClick === 'function', '改键按钮存在且可点击');
    let focused = 0;
    const triggerNode = { focus() { focused += 1; } };
    trigger.props.onClick({ currentTarget: triggerNode });
    render();
    eq(keydownListeners().length, 1, '进入捕获态注册 window keydown 监听');
    eq(keydownCaptures(), [true], '监听注册在 window capture 阶段（第三参 true）');
    ok(captureHintShown(), '进入捕获态显示提示');
    const hint = walk(tree).find((node) => node.props?.role === 'status');
    ok(hint && hint.props['aria-live'] === 'polite', '捕获提示带 aria-live=polite');
    ok(changeButtons().some((node) => node.props?.disabled === true), '捕获态禁用其它改键按钮');

    // ── R31：capture 态 Tab 放行且退出捕获态，window capture 监听同步移除 ──
    const tabEvent = keyEvent('Tab');
    keydownListeners()[0](tabEvent);
    eq(tabEvent.defaultPrevented, false, 'capture 态 Tab 放行：不 preventDefault');
    eq(tabEvent.propagationStopped, false, 'capture 态 Tab 放行：不 stopPropagation');
    render();
    eq(focused, 0, 'Tab 不触发还焦（焦点交给浏览器默认移动）');
    ok(!captureHintShown(), 'Tab 后退出捕获态（提示消失）');
    eq(keydownListeners().length, 0, 'Tab 后移除 window capture 监听（不再劫持后续按键）');
    ok(changeButtons().every((node) => node.props?.disabled === false), 'Tab 后改键按钮全部恢复可用');
    ok(byTestId('shortcut-change-command-palette')?.children[0] === '改键', 'Tab 后触发按钮文案恢复「改键」');
    {
      // 关键回归：焦点已移到下一个控件后，Enter/Space/普通字符不得再被 capture 监听吞掉。
      for (const key of ['Enter', ' ', 'a']) {
        const nextKey = dispatchToWindow(keyEvent(key));
        eq([nextKey.defaultPrevented, nextKey.propagationStopped], [false, false],
          `Tab 离开后 ${JSON.stringify(key)} 不再被 window capture 拦截`);
      }
      const nextTab = dispatchToWindow(keyEvent('Tab'));
      eq(nextTab.defaultPrevented, false, 'Tab 离开后再次 Tab 仍不被拦截');
    }

    // Shift+Tab 同样放行并退出捕获态。
    trigger.props.onClick({ currentTarget: triggerNode });
    render();
    eq(keydownListeners().length, 1, '再次进入捕获态注册监听');
    const shiftTabEvent = keyEvent('Tab', { shiftKey: true });
    keydownListeners()[0](shiftTabEvent);
    eq([shiftTabEvent.defaultPrevented, shiftTabEvent.propagationStopped], [false, false],
      'capture 态 Shift+Tab 同样放行');
    render();
    ok(!captureHintShown(), 'Shift+Tab 后退出捕获态');
    eq(keydownListeners().length, 0, 'Shift+Tab 后移除 window capture 监听');

    // Esc：仍拦截并取消，焦点归还触发改键的按钮。
    trigger.props.onClick({ currentTarget: triggerNode });
    render();
    const escHandler = keydownListeners()[0];
    const escEvent = keyEvent('Escape');
    escHandler(escEvent);
    eq(escEvent.defaultPrevented, true, 'Esc 取消：拦截默认行为');
    eq(escEvent.propagationStopped, true, 'Esc 取消：stopPropagation');
    render();
    eq(focused, 1, 'Esc 取消后焦点还给触发改键的按钮');
    ok(!captureHintShown(), 'Esc 后退出捕获态（提示消失）');
    const notice = byTestId('shortcut-settings-notice');
    ok(notice && notice.children[0] === '已取消', 'Esc 后显示已取消提示');
    eq(keydownListeners().length, 0, 'Esc 后移除 window 监听');
    {
      const afterEscTab = dispatchToWindow(keyEvent('Tab'));
      eq(afterEscTab.defaultPrevented, false, 'Esc 退出后 Tab 不被拦截（非捕获态回归）');
    }

    // 非法组合仍被拦截并提示，捕获态不退出；合法组合保存并退出。
    trigger.props.onClick({ currentTarget: triggerNode });
    render();
    const invalidHandler = keydownListeners()[0];
    const bareKey = keyEvent('x');
    invalidHandler(bareKey);
    eq([bareKey.defaultPrevented, bareKey.propagationStopped], [true, true], '捕获态裸键仍被拦截');
    render();
    ok(captureHintShown(), '非法键后仍在捕获态');
    eq(byTestId('shortcut-settings-notice')?.children[0], '只支持 Ctrl/⌘ + 单键，不能包含 Alt/Shift 或组合键',
      '非法键给出提示');
    eq(keydownListeners().length, 1, '非法键后监听仍在');

    const saveHandler = keydownListeners()[0];
    const saveEvent = keyEvent('p', { ctrlKey: true, keyCode: 80 });
    saveHandler(saveEvent);
    eq([saveEvent.defaultPrevented, saveEvent.propagationStopped], [true, true], '合法组合被消费');
    render();
    ok(byTestId('shortcut-settings-notice')?.children[0] === '已保存并立即生效', '合法组合仍能保存');
    ok(!captureHintShown(), '保存后退出捕获态');
    eq(keydownListeners().length, 0, '保存后移除 window 监听');

    // 冲突组合仍被拒绝并提示占用动作，捕获态保持等待。
    byTestId('shortcut-change-toggle-sidebar').props.onClick({ currentTarget: triggerNode });
    render();
    const conflictHandler = keydownListeners()[0];
    const conflictEvent = keyEvent('j', { ctrlKey: true, keyCode: 74 });
    conflictHandler(conflictEvent);
    eq([conflictEvent.defaultPrevented, conflictEvent.propagationStopped], [true, true], '冲突组合被消费');
    render();
    ok(captureHintShown(), '冲突后仍在捕获态等待新键');
    ok(byTestId('shortcut-settings-notice')?.children[0].includes('切换底部终端'), '冲突提示指向占用动作');
    eq(keydownListeners().length, 1, '冲突后监听仍在');
    keydownListeners()[0](keyEvent('Escape'));
    render();
    ok(!captureHintShown(), 'Esc 结束冲突后的捕获态');
    eq(keydownListeners().length, 0, '冲突后 Esc 移除 window 监听');
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousReact === undefined) delete globalThis.React;
    else globalThis.React = previousReact;
  }
}

console.log(`shortcut-preferences.selftest: ${checked} assertions passed`);
