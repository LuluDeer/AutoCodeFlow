/**
 * 覆盖层无障碍自检（C6 / Wave30）
 *
 * 两层断言：
 *  ① 纯逻辑（`ui/overlay-a11y.ts`）：Tab 循环下标、可聚焦候选过滤、aria 名称解析、
 *     Esc 判据、非模态菜单键位 —— 都是可直接在 node 下跑的函数。
 *  ② 组件级（`ui/overlays.tsx`，用替身 radix-ui + 最小 react hooks 替身直接调用组件函数）：
 *     Drawer/Dialog 的 role/aria-modal/aria-labelledby 落点、labelledBy 透传与「缺省不编造」、
 *     Esc → onOpenChange(false)（且已消费的 Esc 不重复关）、Popover 的 menu/listbox 方向键。
 *
 * 为什么不到真 Electron：这一级只证明「组件函数产出的元素树上属性与回调接线正确」；
 * 真读屏 / 真键盘（真 Radix 焦点圈定、真焦点归还）未覆盖，见交付说明的边界。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';

/* ---------------------- 极简 test runner（与仓库其它 .selftest.mjs 同风格） ---------------------- */

const pending = [];
const failures = [];
function test(name, fn) {
  pending.push([name, fn]);
}
async function runAll() {
  for (const [name, fn] of pending) {
    try {
      await fn();
      console.log(`✓ ${name}`);
    } catch (error) {
      failures.push({ name, error });
    }
  }
  if (failures.length > 0) {
    for (const { name, error } of failures) {
      console.error(`✗ ${name}\n${error && error.stack ? error.stack : error}`);
    }
    console.error(`overlay-a11y selftest: ${failures.length} failed / ${pending.length} total`);
    process.exit(1);
  }
  console.log(`overlay-a11y selftest: all ${pending.length} groups passed`);
}

const here = import.meta.dirname;
const uiDir = resolve(here);
const ts = (await import('typescript')).default;

/** 用 typescript 就地转译后按 require 替身加载（仓库既有 selftest 范式）。 */
function loadTsModule(sourcePath, deps = {}) {
  const js = ts.transpileModule(readFileSync(sourcePath, 'utf8'), {
    fileName: sourcePath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`overlay-a11y selftest: ${sourcePath} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireShim, mod, mod.exports);
  return mod.exports;
}

/* ---------------------- ① 纯逻辑 ---------------------- */

const a11y = loadTsModule(resolve(uiDir, 'overlay-a11y.ts'));

test('可聚焦选择器与候选过滤：禁用/aria-disabled/aria-hidden/tabindex<0 都不进循环', () => {
  const selector = a11y.focusableSelector();
  assert.equal(typeof selector, 'string');
  for (const part of ['a[href]', 'button', 'input', 'select', 'textarea', '[tabindex]']) {
    assert.ok(selector.includes(part), `选择器应含 ${part}`);
  }

  const candidate = (attrs) => ({
    getAttribute: (name) => (Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null),
    hasAttribute: (name) => Object.prototype.hasOwnProperty.call(attrs, name),
  });
  const nodes = [
    candidate({ id: 'ok' }),
    candidate({ id: 'disabled', disabled: '' }),
    candidate({ id: 'aria-disabled', 'aria-disabled': 'true' }),
    candidate({ id: 'aria-hidden', 'aria-hidden': 'true' }),
    candidate({ id: 'neg-tabindex', tabindex: '-1' }),
    candidate({ id: 'hidden-attr', hidden: '' }),
    candidate({ id: 'ok-2', tabindex: '0' }),
  ];
  const picked = a11y.selectFocusable({ querySelectorAll: () => nodes });
  assert.deepEqual(
    picked.map((node) => node.getAttribute('id')),
    ['ok', 'ok-2'],
    '只有真正能接焦点的候选参与循环',
  );
  assert.equal(a11y.selectFocusable({ querySelectorAll: () => [] }).length, 0);
});

test('焦点循环下标：Tab/Shift+Tab 环绕、到头停住、空容器返回 -1', () => {
  assert.equal(a11y.normalizeIndex(-1, 4), 3);
  assert.equal(a11y.normalizeIndex(4, 4), 0);
  assert.equal(a11y.normalizeIndex(0, 0), -1);

  // Tab 循环（wrap=true）：末项 +1 回到首项；无焦点向前落到 0、向后落到末项。
  assert.equal(a11y.nextFocusIndex(2, 4, 1), 3);
  assert.equal(a11y.nextFocusIndex(3, 4, 1), 0);
  assert.equal(a11y.nextFocusIndex(0, 4, -1), 3);
  assert.equal(a11y.nextFocusIndex(-1, 4, 1), 0);
  assert.equal(a11y.nextFocusIndex(-1, 4, -1), 3);
  // 不环绕：到头停住。
  assert.equal(a11y.nextFocusIndex(3, 4, 1, false), 3);
  assert.equal(a11y.nextFocusIndex(0, 4, -1, false), 0);
  // 退化输入不抛。
  assert.equal(a11y.nextFocusIndex(0, 0, 1), -1);
  assert.equal(a11y.nextFocusIndex(7, 1, 1), 0);
});

test('aria 名称解析：标题 id 由调用方传入，缺省绝不编造', () => {
  assert.equal(a11y.isValidId('drawer-title'), 'drawer-title');
  assert.equal(a11y.isValidId('  drawer-title  '), 'drawer-title');
  assert.equal(a11y.isValidId(''), null);
  assert.equal(a11y.isValidId('   '), null);
  assert.equal(a11y.isValidId('two tokens'), null, 'aria-labelledby 只接受单个 id 令牌');
  assert.equal(a11y.isValidId(undefined), null);

  assert.equal(a11y.resolveLabelledBy(' t1 '), 't1');
  assert.equal(a11y.resolveLabelledBy(''), undefined);
  assert.equal(a11y.resolveLabelledBy(undefined), undefined);

  const bare = a11y.resolveModalAria();
  assert.equal(bare.role, 'dialog');
  assert.equal(bare['aria-modal'], 'true');
  assert.equal(bare['aria-labelledby'], undefined, '没有调用方给的标题 id 就不写 aria-labelledby');
  assert.equal(bare['aria-label'], undefined, '也不猜一个文本名');

  const byTitle = a11y.resolveModalAria({ labelledBy: 'drawer-title' });
  assert.equal(byTitle['aria-labelledby'], 'drawer-title');
  assert.equal(byTitle['aria-label'], undefined, '有标题 id 时不再叠 aria-label');

  const byLabel = a11y.resolveModalAria({ ariaLabel: '  归档  ' });
  assert.equal(byLabel['aria-label'], '归档');
  assert.equal(byLabel['aria-labelledby'], undefined);

  const both = a11y.resolveModalAria({ labelledBy: 't', ariaLabel: '忽略我' });
  assert.equal(both['aria-labelledby'], 't');
  assert.equal(both['aria-label'], undefined);

  const alertDialog = a11y.resolveModalAria({ role: 'alertdialog', labelledBy: 't' });
  assert.equal(alertDialog.role, 'alertdialog');
  assert.equal(alertDialog['aria-modal'], 'true');
});

test('Esc 判据：组合中/已消费/未打开都不关', () => {
  assert.equal(a11y.isEscapeKey({ key: 'Escape' }), true);
  assert.equal(a11y.isEscapeKey({ key: 'Enter' }), false);
  assert.equal(a11y.isEscapeKey({ key: 'Escape', isComposing: true }), false, '输入法组合期间保留 Esc');
  assert.equal(a11y.isEscapeKey({ key: 'Escape', keyCode: 229 }), false, '229 兼容路径同样保留');

  const esc = { key: 'Escape', isComposing: false, defaultPrevented: false };
  assert.equal(a11y.shouldDismissOnEscape(esc, true), true);
  assert.equal(a11y.shouldDismissOnEscape(esc, false), false, '没打开就不关');
  assert.equal(
    a11y.shouldDismissOnEscape({ ...esc, defaultPrevented: true }, true),
    false,
    'Radix 已处理（preventDefault）时不重复关',
  );
  assert.equal(
    a11y.shouldDismissOnEscape({ ...esc, isComposing: true }, true),
    false,
    '组合中的 Esc 不关抽屉',
  );
});

test('非模态菜单键位：方向键/Home/End，默认不环绕', () => {
  assert.equal(a11y.menuKeyAction('ArrowDown'), 'next');
  assert.equal(a11y.menuKeyAction('ArrowUp'), 'prev');
  assert.equal(a11y.menuKeyAction('Home'), 'first');
  assert.equal(a11y.menuKeyAction('End'), 'last');
  assert.equal(a11y.menuKeyAction('Escape'), null, 'Esc 由 Radix 收口，不在键位表里');
  assert.equal(a11y.menuKeyAction('a'), null);

  assert.equal(a11y.menuListFocusIndex(-1, 3, 'next'), 0);
  assert.equal(a11y.menuListFocusIndex(0, 3, 'next'), 1);
  assert.equal(a11y.menuListFocusIndex(2, 3, 'next'), 2, '默认不环绕：末项停住');
  assert.equal(a11y.menuListFocusIndex(0, 3, 'prev'), 0, '默认不环绕：首项停住');
  assert.equal(a11y.menuListFocusIndex(1, 3, 'first'), 0);
  assert.equal(a11y.menuListFocusIndex(1, 3, 'last'), 2);
  assert.equal(a11y.menuListFocusIndex(2, 3, 'next', true), 0, '显式要求时才环绕');
  assert.equal(a11y.menuListFocusIndex(0, 0, 'next'), -1);
});

/* ---------------------- ② 组件级 ---------------------- */

const el = React.createElement;

function makeTag(name) {
  const fn = function Tag(props) {
    return el('div', { ...props, 'data-radix': name });
  };
  Object.defineProperty(fn, 'name', { value: name });
  return fn;
}

const radixStub = {
  Dialog: {
    Root: makeTag('DialogRoot'),
    Portal: makeTag('DialogPortal'),
    Overlay: makeTag('DialogOverlay'),
    Content: makeTag('DialogContentImpl'),
    Title: makeTag('DialogTitleImpl'),
    Description: makeTag('DialogDescriptionImpl'),
    Close: makeTag('DialogClose'),
  },
  Popover: {
    Root: makeTag('PopoverRoot'),
    Trigger: makeTag('PopoverTrigger'),
    Close: makeTag('PopoverClose'),
    Portal: makeTag('PopoverPortal'),
    Content: makeTag('PopoverContentImpl'),
  },
  Tooltip: {
    Provider: makeTag('TooltipProvider'),
    Root: makeTag('TooltipRoot'),
    Trigger: makeTag('TooltipTrigger'),
    Portal: makeTag('TooltipPortal'),
    Content: makeTag('TooltipContentImpl'),
  },
  DropdownMenu: {
    Root: makeTag('DropdownMenuRoot'),
    Trigger: makeTag('DropdownMenuTrigger'),
    Portal: makeTag('DropdownMenuPortal'),
    Content: makeTag('DropdownMenuContentImpl'),
    Item: makeTag('DropdownMenuItemImpl'),
    Separator: makeTag('DropdownMenuSeparatorImpl'),
  },
  Tabs: {
    Root: makeTag('TabsRoot'),
    List: makeTag('TabsListImpl'),
    Trigger: makeTag('TabsTriggerImpl'),
    Content: makeTag('TabsContentImpl'),
  },
};

const lucideStub = new Proxy(
  { __esModule: true },
  {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop !== 'string') return undefined;
      return function Icon(props) {
        return el('svg', { ...props, 'data-icon': prop });
      };
    },
  },
);

/** 最小 react hooks 替身：useEffect 立刻执行并收集 cleanup，useRef 返回普通对象。 */
function makeReactStub(effects) {
  const stub = {
    ...React,
    __esModule: true,
    createElement: React.createElement,
    useEffect: (fn) => {
      effects.push(fn());
    },
    useRef: (initial) => ({ current: initial }),
  };
  stub.default = stub;
  return stub;
}

function loadOverlays(effects) {
  return loadTsModule(resolve(uiDir, 'overlays.tsx'), {
    react: makeReactStub(effects),
    'radix-ui': radixStub,
    'lucide-react': lucideStub,
    './cn': { __esModule: true, cn: (...parts) => parts.filter(Boolean).join(' ') },
    // 基元的判据一律走真实 overlay-a11y（不打桩），避免自检和实现各说一套。
    './overlay-a11y': a11y,
  });
}

/** 走元素树收集全部元素节点（函数组件不展开，props 直接可读）。 */
function walk(node, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, out);
    return out;
  }
  out.push(node);
  if (node.props) walk(node.props.children, out);
  return out;
}

function findByType(tree, type) {
  return tree.filter((node) => node.type === type);
}

/** 真 `window` 不存在于 node：给个最小替身，记录 keydown 注册/注销。 */
function installWindowStub() {
  const listeners = [];
  const removed = [];
  const previous = globalThis.window;
  globalThis.window = {
    addEventListener: (type, fn) => {
      if (type === 'keydown') listeners.push(fn);
    },
    removeEventListener: (type, fn) => {
      if (type !== 'keydown') return;
      const index = listeners.indexOf(fn);
      if (index >= 0) listeners.splice(index, 1);
      removed.push(fn);
    },
  };
  return {
    listeners,
    removed,
    restore: () => {
      if (previous === undefined) delete globalThis.window;
      else globalThis.window = previous;
    },
  };
}

test('Drawer/SheetContent：role=dialog、aria-modal=true、labelledBy 透传且缺省不编造', () => {
  const mod = loadOverlays([]);
  const content = radixStub.Dialog.Content;

  const withTitle = findByType(
    walk(mod.SheetContent({ children: null, labelledBy: 'archive-title', 'data-testid': 'employee-archive-drawer' })),
    content,
  )[0];
  assert.ok(withTitle, 'SheetContent 应渲染 RadixDialog.Content');
  assert.equal(withTitle.props.role, 'dialog');
  assert.equal(withTitle.props['aria-modal'], 'true', 'aria-modal 是我们补的（Radix 不写）');
  assert.equal(withTitle.props['aria-labelledby'], 'archive-title');
  assert.equal(withTitle.props['aria-label'], undefined, '有标题 id 就不再叠 aria-label');
  assert.equal(withTitle.props['data-testid'], 'employee-archive-drawer', '调用方 props 仍透传');

  const bare = findByType(walk(mod.SheetContent({ children: null })), content)[0];
  assert.equal(bare.props.role, 'dialog');
  assert.equal(bare.props['aria-modal'], 'true');
  assert.equal(bare.props['aria-labelledby'], undefined, '缺省不编造标题 id');
  assert.equal(bare.props['aria-label'], undefined);

  const byLabel = findByType(walk(mod.SheetContent({ children: null, 'aria-label': '归档' })), content)[0];
  assert.equal(byLabel.props['aria-label'], '归档');
  assert.equal(byLabel.props['aria-labelledby'], undefined);

  const alert = findByType(walk(mod.SheetContent({ children: null, role: 'alertdialog' })), content)[0];
  assert.equal(alert.props.role, 'alertdialog', '调用方显式 role 仍可覆盖');
  assert.equal(alert.props['aria-modal'], 'true');
});

test('DialogContent：同一套语义 + onCloseAutoFocus/onEscapeKeyDown 原样透传给 Radix', () => {
  const mod = loadOverlays([]);
  const content = radixStub.Dialog.Content;
  const focusBack = () => 'focus-back';
  const node = findByType(
    walk(
      mod.DialogContent({
        children: null,
        labelledBy: 'memories-title',
        closeLabel: '关闭',
        onCloseAutoFocus: focusBack,
      }),
    ),
    content,
  )[0];
  assert.ok(node, 'DialogContent 应渲染 RadixDialog.Content');
  assert.equal(node.props.role, 'dialog');
  assert.equal(node.props['aria-modal'], 'true');
  assert.equal(node.props['aria-labelledby'], 'memories-title');
  assert.equal(node.props.onCloseAutoFocus, focusBack, '焦点归还由 Radix 执行，我们不覆盖它的回调');
  const close = findByType(walk(node), radixStub.Dialog.Close)[0];
  assert.equal(close.props['aria-label'], '关闭', '关闭按钮的可读名称仍落在 DialogClose 上');
});

test('Dialog：Esc 走 onOpenChange(false)，已消费的 Esc 不重复关，关闭时不挂监听', () => {
  const win = installWindowStub();
  try {
    const mod = loadOverlays([]);
    const calls = [];
    const onOpenChange = (open) => calls.push(open);

    const tree = walk(mod.Dialog({ open: true, onOpenChange, children: null }));
    const root = findByType(tree, radixStub.Dialog.Root)[0];
    assert.ok(root, 'Dialog 包装层仍渲染 RadixDialog.Root');
    assert.equal(root.props.open, true);
    assert.equal(root.props.onOpenChange, onOpenChange, 'onOpenChange 必须透传给 Radix（Radix 自己的 Esc 走它）');

    assert.equal(win.listeners.length, 1, '打开时应挂一个统一 Esc 监听');
    win.listeners[0]({ key: 'Escape', isComposing: false, defaultPrevented: false });
    assert.deepEqual(calls, [false], 'Esc → onOpenChange(false)');

    // 已被 Radix（document capture 阶段 preventDefault + onDismiss）消费的 Esc 不再关一次。
    calls.length = 0;
    win.listeners[0]({ key: 'Escape', isComposing: false, defaultPrevented: true });
    assert.deepEqual(calls, [], '已消费的 Esc 不重复关闭');
    win.listeners[0]({ key: 'Escape', isComposing: true, defaultPrevented: false });
    assert.deepEqual(calls, [], '输入法组合中的 Esc 不关闭');
    win.listeners[0]({ key: 'Enter', isComposing: false, defaultPrevented: false });
    assert.deepEqual(calls, [], '非 Esc 不关闭');

    // 关闭态不挂监听：open=false 的宿主不会被一个隐形 Esc 关掉。
    const before = win.listeners.length;
    mod.Dialog({ open: false, onOpenChange, children: null });
    assert.equal(win.listeners.length, before, '关闭态不注册 Esc 监听');
  } finally {
    win.restore();
  }
});

test('Popover：非模态不套陷阱；只有 role=menu/listbox 才接管方向键，且不抢调用方的键', () => {
  const mod = loadOverlays([]);
  const docPrevious = globalThis.document;
  const focused = [];
  const fakeItems = [0, 1, 2].map((index) => ({
    getAttribute: (name) => (name === 'id' ? `item-${index}` : null),
    hasAttribute: () => false,
    focus: () => focused.push(index),
  }));
  const fakeTarget = { querySelectorAll: () => fakeItems };
  const makeKeyEvent = (key, preventLog, callerHandler) => {
    const event = {
      key,
      currentTarget: fakeTarget,
      defaultPrevented: false,
      preventDefault: () => {
        if (preventLog) preventLog.count += 1;
        event.defaultPrevented = true;
      },
    };
    if (callerHandler) callerHandler(event);
    return event;
  };

  globalThis.document = { activeElement: null };
  try {
    const contentFor = (props) => {
      const node = findByType(walk(mod.PopoverContent(props)), radixStub.Popover.Content)[0];
      assert.ok(node, 'PopoverContent 应渲染 RadixPopover.Content');
      assert.equal(node.props['aria-modal'], undefined, '非模态浮层不得写 aria-modal');
      return node;
    };

    // 声明 role=menu → 基元接管方向键。
    const menu = contentFor({ role: 'menu', children: null });
    const prevented = { count: 0 };
    focused.length = 0;
    globalThis.document.activeElement = null;
    menu.props.onKeyDown(makeKeyEvent('ArrowDown', prevented));
    assert.equal(prevented.count, 1, '声明菜单时由基元处理方向键');
    assert.deepEqual(focused, [0], '还没焦点时 ArrowDown 落到第一项');

    focused.length = 0;
    globalThis.document.activeElement = fakeItems[0];
    menu.props.onKeyDown(makeKeyEvent('ArrowDown', prevented));
    assert.deepEqual(focused, [1], 'ArrowDown 前进一项');

    focused.length = 0;
    globalThis.document.activeElement = fakeItems[2];
    menu.props.onKeyDown(makeKeyEvent('ArrowDown', prevented));
    assert.deepEqual(focused, [], '末项 ArrowDown 停住（WAI-ARIA 菜单默认不环绕）');

    focused.length = 0;
    globalThis.document.activeElement = null;
    menu.props.onKeyDown(makeKeyEvent('End', prevented));
    assert.deepEqual(focused, [2], 'End 落到末项');

    // 没有焦点且方向键到头：不再 preventDefault（把键留给浏览器/浏览器默认）。
    focused.length = 0;
    globalThis.document.activeElement = fakeItems[0];
    const headPrevented = { count: 0 };
    menu.props.onKeyDown(makeKeyEvent('ArrowUp', headPrevented));
    assert.deepEqual(focused, [], '首项 ArrowUp 不动');
    assert.equal(headPrevented.count, 0, '到头停住时不吞键');

    // 其它角色（含 Radix 默认 dialog 的带输入框浮层）不抢方向键。
    focused.length = 0;
    const plainPrevented = { count: 0 };
    const plain = contentFor({ children: null });
    plain.props.onKeyDown(makeKeyEvent('ArrowDown', plainPrevented));
    assert.equal(plainPrevented.count, 0, '未声明 menu/listbox 时基元不吞方向键');
    assert.deepEqual(focused, [], '未声明 menu/listbox 时基元不动焦点');

    // 调用方自己的 onKeyDown 已 preventDefault → 基元不再接管。
    let callerKeyDownCalls = 0;
    const listbox = contentFor({
      role: 'listbox',
      children: null,
      onKeyDown: (event) => {
        callerKeyDownCalls += 1;
        event.preventDefault();
      },
    });
    const callerEvent = {
      key: 'ArrowDown',
      currentTarget: fakeTarget,
      defaultPrevented: false,
      preventDefault: () => {
        callerEvent.defaultPrevented = true;
      },
    };
    focused.length = 0;
    globalThis.document.activeElement = null;
    listbox.props.onKeyDown(callerEvent);
    assert.equal(callerKeyDownCalls, 1, '调用方的处理先跑');
    assert.equal(callerEvent.defaultPrevented, true, '调用方拦下了这次按键');
    assert.deepEqual(focused, [], '调用方已 preventDefault 后基元不接管');

    // role 只在声明时透传：显式传 undefined 会覆盖 Radix 的默认 role，所以键都不该出现。
    const noRole = contentFor({ children: null });
    assert.equal('role' in noRole.props, false, '未声明 role 时不占用该属性（Radix 默认 role="dialog" 不被覆盖）');
  } finally {
    if (docPrevious === undefined) delete globalThis.document;
    else globalThis.document = docPrevious;
  }
});

test('静态护栏：Radix 已给的能力不许在本基元重写，消费者不得再挂 keydown', () => {
  const overlaysSrc = readFileSync(resolve(uiDir, 'overlays.tsx'), 'utf8');
  assert.ok(overlaysSrc.includes('export function Dialog'), 'Dialog 必须是包装层（挂统一 Esc 兜底）');
  assert.ok(overlaysSrc.includes('shouldDismissOnEscape'), 'Esc 判据必须来自 overlay-a11y 单源');
  assert.ok(overlaysSrc.includes("'aria-modal'"), '模态层必须补 aria-modal（Radix 不写）');
  assert.ok(overlaysSrc.includes('labelledBy'), 'labelledBy 必须由调用方传入');

  // DropdownMenu 的方向键/Home/End/Esc 是 Radix 给的：本基元里不许再出现键位字面量/键表引用。
  const dropdownStart = overlaysSrc.indexOf('export function DropdownMenuContent');
  assert.ok(dropdownStart > 0, 'DropdownMenuContent 必须仍存在于基元里');
  const dropdownBlock = overlaysSrc.slice(dropdownStart);
  assert.ok(!/ArrowDown|ArrowUp|menuKeyAction/.test(dropdownBlock), 'DropdownMenu 不得重复实现 Radix 的菜单键位');

  const uiIndexSrc = readFileSync(resolve(uiDir, 'index.ts'), 'utf8');
  for (const name of [
    'focusableSelector',
    'nextFocusIndex',
    'resolveLabelledBy',
    'resolveModalAria',
    'shouldDismissOnEscape',
    'menuKeyAction',
  ]) {
    assert.ok(new RegExp(`\\b${name}\\b`).test(uiIndexSrc), `ui/index.ts 应导出 ${name}`);
  }

  const employeeDir = resolve(uiDir, '..', 'employee');
  for (const file of [
    'EmployeeArchiveDrawer.tsx',
    'EmployeeSearchDrawer.tsx',
    'EmployeeMemoriesDialog.tsx',
    'artifact-preview.tsx',
  ]) {
    const src = readFileSync(resolve(employeeDir, file), 'utf8');
    assert.ok(
      !src.includes("addEventListener('keydown'"),
      `${file} 不得再自己挂 window keydown（Esc 由 ui/overlays 基元统一收口）`,
    );
  }
});

await runAll();
