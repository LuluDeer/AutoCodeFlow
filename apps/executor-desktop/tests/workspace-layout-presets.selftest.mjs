#!/usr/bin/env node
/**
 * AutoCodeFlow Desktop — Wave 56 DESKTOP-2 Multi-Workspace Layout Presets Bar (R14 #5 / R9)
 * Self-contained Node ESM verification test (zero Electron, zero network).
 *
 * Run:
 *   node apps/executor-desktop/tests/workspace-layout-presets.selftest.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(here, '..');
const requireFromDesktop = createRequire(resolve(desktopRoot, 'package.json'));

const ts = requireFromDesktop('typescript');
const React = requireFromDesktop('react');
const ReactDOMServer = requireFromDesktop('react-dom/server');

const TSX_PATH = resolve(
  desktopRoot,
  'src/renderer/components/WorkspaceLayoutPresetBar.tsx',
);
const CSS_PATH = resolve(
  desktopRoot,
  'src/renderer/components/workspace-layout-presets.css',
);

function makeLucideStub() {
  return new Proxy(
    {},
    {
      get(_target, prop) {
        return function LucideIconStub(props) {
          return React.createElement('svg', {
            'data-icon': String(prop),
            className: props?.className,
            'aria-hidden': props?.['aria-hidden'] ?? 'true',
          });
        };
      },
    },
  );
}

function makeUiStub() {
  return {
    cn: (...parts) => parts.filter(Boolean).join(' '),
  };
}

function loadPresetModule(locale = 'zh', customReact = React) {
  const source = readFileSync(TSX_PATH, 'utf8');
  const transpiled = ts.transpileModule(source, {
    fileName: TSX_PATH,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;

  const deps = {
    react: customReact,
    'lucide-react': makeLucideStub(),
    '../i18n': {
      getRendererLocale: () => locale,
    },
    '../ui': makeUiStub(),
    './workspace-layout-presets.css': {},
  };

  const mod = { exports: {} };
  new Function('exports', 'module', 'require', transpiled)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`Unmocked dependency "${spec}" in ${TSX_PATH}`);
  });
  return mod.exports;
}

function makeMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    _dump() {
      return Object.fromEntries(store.entries());
    },
  };
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

const presetsMod = loadPresetModule('zh');

// ============================================================================
// 1. Pure Layout Preset Engine & Snapshots
// ============================================================================

await test('buildWorkspaceLayoutSnapshot produces exact pane state for all 4 presets within shell bounds', () => {
  assert.deepEqual(
    [...presetsMod.WORKSPACE_LAYOUT_PRESET_IDS],
    ['focus_chat', 'code_diff', 'terminal_ops', 'full_monitor'],
  );

  const focus = presetsMod.buildWorkspaceLayoutSnapshot('focus_chat');
  assert.equal(focus.presetId, 'focus_chat');
  assert.equal(focus.sidebarCollapsed, true);
  assert.equal(focus.inspectorOpen, false);
  assert.equal(focus.drawer, 'none');
  assert.equal(focus.inspectorTab, null);
  assert.equal(focus.terminalOpen, false);

  const diff = presetsMod.buildWorkspaceLayoutSnapshot('code_diff');
  assert.equal(diff.presetId, 'code_diff');
  assert.equal(diff.sidebarCollapsed, false);
  assert.ok(diff.railWidth >= 220 && diff.railWidth < 256, 'code_diff uses compact rail width');
  assert.equal(diff.inspectorOpen, true);
  assert.equal(diff.drawer, 'inspector');
  assert.equal(diff.inspectorTab, 'files');
  assert.equal(diff.inspectorSubView, 'git');
  assert.ok(diff.inspectorWidth >= 420 && diff.inspectorWidth <= 680, 'code_diff inspector is wide for diffs');
  assert.equal(diff.terminalOpen, false);

  const ops = presetsMod.buildWorkspaceLayoutSnapshot('terminal_ops');
  assert.equal(ops.presetId, 'terminal_ops');
  assert.equal(ops.sidebarCollapsed, true);
  assert.equal(ops.inspectorOpen, true);
  assert.equal(ops.drawer, 'inspector');
  assert.equal(ops.inspectorTab, 'files');
  assert.equal(ops.terminalOpen, true);
  assert.ok(ops.terminalHeight > 220 && ops.terminalHeight <= 420, 'terminal_ops expands terminal dock');

  const monitor = presetsMod.buildWorkspaceLayoutSnapshot('full_monitor');
  assert.equal(monitor.presetId, 'full_monitor');
  assert.equal(monitor.sidebarCollapsed, false);
  assert.equal(monitor.railWidth, 256);
  assert.equal(monitor.inspectorOpen, true);
  assert.equal(monitor.drawer, 'inspector');
  assert.equal(monitor.inspectorTab, 'overview');
  assert.equal(monitor.inspectorSubView, 'activity');
  assert.equal(monitor.terminalOpen, true);
  assert.equal(monitor.terminalHeight, 220);

  // Immutability check: mutating returned snapshot must not affect subsequent calls
  diff.railWidth = 999;
  diff.terminalOpen = true;
  const freshDiff = presetsMod.buildWorkspaceLayoutSnapshot('code_diff');
  assert.equal(freshDiff.railWidth, 224);
  assert.equal(freshDiff.terminalOpen, false);

  // Unknown runtime preset id safely falls back to default full_monitor
  const fallback = presetsMod.buildWorkspaceLayoutSnapshot('nonexistent_preset');
  assert.equal(fallback.presetId, 'full_monitor');
});

await test('inferWorkspaceLayoutPreset matches all 4 presets and returns null for custom states', () => {
  for (const presetId of presetsMod.WORKSPACE_LAYOUT_PRESET_IDS) {
    const snap = presetsMod.buildWorkspaceLayoutSnapshot(presetId);
    assert.equal(presetsMod.inferWorkspaceLayoutPreset(snap), presetId);
  }

  // Custom layout: sidebar open, inspector closed, terminal open -> null
  assert.equal(
    presetsMod.inferWorkspaceLayoutPreset({
      sidebarCollapsed: false,
      inspectorOpen: false,
      inspectorTab: null,
      terminalOpen: true,
    }),
    null,
  );

  // Custom layout: sidebar open, inspector open on approvals (not files), terminal closed -> null
  assert.equal(
    presetsMod.inferWorkspaceLayoutPreset({
      sidebarCollapsed: false,
      inspectorOpen: true,
      inspectorTab: 'approvals',
      terminalOpen: false,
    }),
    null,
  );
});

// ============================================================================
// 2. Shortcut Index Resolution, Conflict-Safe Key Matching & Radiogroup Nav
// ============================================================================

await test('resolvePresetByShortcutIndex maps 1..4 deterministically and rejects out-of-range values', () => {
  assert.equal(presetsMod.resolvePresetByShortcutIndex(1), 'focus_chat');
  assert.equal(presetsMod.resolvePresetByShortcutIndex(2), 'code_diff');
  assert.equal(presetsMod.resolvePresetByShortcutIndex(3), 'terminal_ops');
  assert.equal(presetsMod.resolvePresetByShortcutIndex(4), 'full_monitor');

  for (const invalid of [0, 5, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(presetsMod.resolvePresetByShortcutIndex(invalid), null);
  }
});

await test('matchLayoutPresetShortcut accepts Alt/Ctrl+Alt/Cmd+Shift 1..4 and avoids tab/input conflicts', () => {
  // Standard Alt+1..4
  assert.equal(presetsMod.matchLayoutPresetShortcut({ altKey: true, key: '1', code: 'Digit1' }), 'focus_chat');
  assert.equal(presetsMod.matchLayoutPresetShortcut({ altKey: true, key: '2', code: 'Digit2' }), 'code_diff');
  assert.equal(presetsMod.matchLayoutPresetShortcut({ altKey: true, key: '3', code: 'Digit3' }), 'terminal_ops');
  assert.equal(presetsMod.matchLayoutPresetShortcut({ altKey: true, key: '4', code: 'Digit4' }), 'full_monitor');

  // macOS Option+1..4 produces remapped key chars (¡, ™, £, ¢) while code stays Digit1..4
  assert.equal(presetsMod.matchLayoutPresetShortcut({ altKey: true, key: '¡', code: 'Digit1' }), 'focus_chat');
  assert.equal(presetsMod.matchLayoutPresetShortcut({ altKey: true, key: '™', code: 'Digit2' }), 'code_diff');
  assert.equal(presetsMod.matchLayoutPresetShortcut({ altKey: true, key: '£', code: 'Digit3' }), 'terminal_ops');
  assert.equal(presetsMod.matchLayoutPresetShortcut({ altKey: true, key: '¢', code: 'Digit4' }), 'full_monitor');

  // Ctrl+Alt+1..4 and Cmd+Shift+1..4
  assert.equal(presetsMod.matchLayoutPresetShortcut({ ctrlKey: true, altKey: true, code: 'Digit2' }), 'code_diff');
  assert.equal(presetsMod.matchLayoutPresetShortcut({ metaKey: true, shiftKey: true, code: 'Digit3' }), 'terminal_ops');

  // CRITICAL: Bare Cmd+1..4 and Ctrl+1..4 MUST NOT trigger (reserved for tab switching)
  assert.equal(presetsMod.matchLayoutPresetShortcut({ metaKey: true, key: '1', code: 'Digit1' }), null);
  assert.equal(presetsMod.matchLayoutPresetShortcut({ ctrlKey: true, key: '2', code: 'Digit2' }), null);
  assert.equal(presetsMod.matchLayoutPresetShortcut({ key: '1', code: 'Digit1' }), null);

  // Rejects editable targets
  assert.equal(
    presetsMod.matchLayoutPresetShortcut({ altKey: true, code: 'Digit1', target: { tagName: 'INPUT' } }),
    null,
  );
  assert.equal(
    presetsMod.matchLayoutPresetShortcut({ altKey: true, code: 'Digit2', target: { tagName: 'textarea' } }),
    null,
  );
  assert.equal(
    presetsMod.matchLayoutPresetShortcut({ altKey: true, code: 'Digit3', target: { tagName: 'SELECT' } }),
    null,
  );
  assert.equal(
    presetsMod.matchLayoutPresetShortcut({
      altKey: true,
      code: 'Digit4',
      target: { tagName: 'DIV', isContentEditable: true },
    }),
    null,
  );
  assert.equal(
    presetsMod.matchLayoutPresetShortcut({
      altKey: true,
      code: 'Digit1',
      target: { tagName: 'DIV', getAttribute: (k) => (k === 'role' ? 'textbox' : null) },
    }),
    null,
  );

  // Rejects IME composition, repeat, defaultPrevented, and out-of-range digit
  assert.equal(presetsMod.matchLayoutPresetShortcut({ altKey: true, code: 'Digit1', isComposing: true }), null);
  assert.equal(presetsMod.matchLayoutPresetShortcut({ altKey: true, code: 'Digit1', keyCode: 229 }), null);
  assert.equal(presetsMod.matchLayoutPresetShortcut({ altKey: true, code: 'Digit1', repeat: true }), null);
  assert.equal(presetsMod.matchLayoutPresetShortcut({ altKey: true, code: 'Digit1', defaultPrevented: true }), null);
  assert.equal(presetsMod.matchLayoutPresetShortcut({ altKey: true, code: 'Digit5', key: '5' }), null);
});

await test('formatPresetShortcutHint, ARIA keyshortcuts, and radiogroup arrow navigation wrap accurately', () => {
  assert.equal(presetsMod.formatPresetShortcutHint(1, true, 'alt'), '⌥1');
  assert.equal(presetsMod.formatPresetShortcutHint(2, false, 'alt'), 'Alt+2');
  assert.equal(presetsMod.formatPresetShortcutHint(3, true, 'ctrl-alt'), '⌃⌥3');
  assert.equal(presetsMod.formatPresetShortcutHint(4, false, 'ctrl-alt'), 'Ctrl+Alt+4');
  assert.equal(presetsMod.formatPresetShortcutHint(1, true, 'meta'), '⌘1');
  assert.equal(presetsMod.formatPresetShortcutHint(1, false, 'meta'), 'Ctrl+1');
  assert.equal(presetsMod.formatPresetShortcutHint(0, true), '');

  assert.equal(presetsMod.formatPresetAriaKeyShortcut(2, 'alt'), 'Alt+2');
  assert.equal(presetsMod.formatPresetAriaKeyShortcut(3, 'ctrl-alt'), 'Control+Alt+3');
  assert.equal(presetsMod.formatPresetAriaKeyShortcut(4, 'cmd-shift'), 'Meta+Shift+4');

  assert.equal(presetsMod.computeRadioFocusIndex(0, 'ArrowRight', 4), 1);
  assert.equal(presetsMod.computeRadioFocusIndex(3, 'ArrowRight', 4), 0);
  assert.equal(presetsMod.computeRadioFocusIndex(0, 'ArrowLeft', 4), 3);
  assert.equal(presetsMod.computeRadioFocusIndex(2, 'ArrowUp', 4), 1);
  assert.equal(presetsMod.computeRadioFocusIndex(1, 'ArrowDown', 4), 2);
  assert.equal(presetsMod.computeRadioFocusIndex(2, 'Home', 4), 0);
  assert.equal(presetsMod.computeRadioFocusIndex(0, 'End', 4), 3);
  assert.equal(presetsMod.computeRadioFocusIndex(0, 'Enter', 4), null);
});

// ============================================================================
// 3. Per-Workspace Persistence & Edge Cases
// ============================================================================

await test('save/load/clearWorkspaceLayoutPreset isolates workspaces, normalizes paths, and bounds size', () => {
  const storage = makeMemoryStorage();

  assert.equal(presetsMod.loadWorkspaceLayoutPreset('/Users/dev/api', storage), null);
  assert.equal(presetsMod.saveWorkspaceLayoutPreset('/Users/dev/api/', 'code_diff', storage, 1000), true);
  assert.equal(presetsMod.saveWorkspaceLayoutPreset('C:\\Repos\\ops\\', 'terminal_ops', storage, 2000), true);
  assert.equal(presetsMod.saveWorkspaceLayoutPreset(null, 'focus_chat', storage, 3000), true);

  // Normalized lookup matches trailing slashes & Windows slashes
  assert.equal(presetsMod.loadWorkspaceLayoutPreset('/Users/dev/api', storage), 'code_diff');
  assert.equal(presetsMod.loadWorkspaceLayoutPreset('/Users/dev/api///', storage), 'code_diff');
  assert.equal(presetsMod.loadWorkspaceLayoutPreset('C:/Repos/ops', storage), 'terminal_ops');
  assert.equal(presetsMod.loadWorkspaceLayoutPreset('', storage), 'focus_chat');
  assert.equal(presetsMod.loadWorkspaceLayoutPreset('/Users/dev/unpinned', storage), null);

  // Workspace basename display helper
  assert.equal(presetsMod.workspaceDisplayNameOf('/Users/dev/AutoCodeFlow/'), 'AutoCodeFlow');
  assert.equal(presetsMod.workspaceDisplayNameOf('C:\\Work\\desktop-client'), 'desktop-client');
  assert.equal(presetsMod.workspaceDisplayNameOf(''), null);

  // Rejects invalid preset id without corrupting storage
  assert.equal(presetsMod.saveWorkspaceLayoutPreset('/Users/dev/api', 'bogus_id', storage), false);
  assert.equal(presetsMod.loadWorkspaceLayoutPreset('/Users/dev/api', storage), 'code_diff');

  // Clear one workspace preserves others
  assert.equal(presetsMod.clearWorkspaceLayoutPreset('/Users/dev/api', storage), true);
  assert.equal(presetsMod.loadWorkspaceLayoutPreset('/Users/dev/api', storage), null);
  assert.equal(presetsMod.loadWorkspaceLayoutPreset('C:/Repos/ops', storage), 'terminal_ops');

  // Bounded LRU eviction above MAX_PERSISTED_WORKSPACE_PRESETS (64)
  const boundedStorage = makeMemoryStorage();
  for (let i = 0; i < presetsMod.MAX_PERSISTED_WORKSPACE_PRESETS + 8; i += 1) {
    presetsMod.saveWorkspaceLayoutPreset(`/ws/project-${i}`, 'code_diff', boundedStorage, 10_000 + i);
  }
  const allSaved = presetsMod.listSavedWorkspaceLayoutPresets(boundedStorage);
  assert.equal(Object.keys(allSaved).length, presetsMod.MAX_PERSISTED_WORKSPACE_PRESETS);
  assert.equal(allSaved['/ws/project-0'], undefined, 'oldest workspace evicted');
  assert.equal(allSaved[`/ws/project-${presetsMod.MAX_PERSISTED_WORKSPACE_PRESETS + 7}`], 'code_diff');
});

await test('persistence degrades gracefully on corrupted JSON, legacy string map, null/throwing storage', () => {
  const corrupt = makeMemoryStorage({
    [presetsMod.WORKSPACE_LAYOUT_PRESET_STORAGE_KEY]: '{not-valid-json',
  });
  assert.equal(presetsMod.loadWorkspaceLayoutPreset('/repo/a', corrupt), null);

  const legacy = makeMemoryStorage({
    [presetsMod.WORKSPACE_LAYOUT_PRESET_STORAGE_KEY]: JSON.stringify({
      '/repo/legacy/': 'terminal_ops',
      '/repo/bad': 'invalid_preset',
    }),
  });
  assert.equal(presetsMod.loadWorkspaceLayoutPreset('/repo/legacy', legacy), 'terminal_ops');
  assert.equal(presetsMod.loadWorkspaceLayoutPreset('/repo/bad', legacy), null);

  // Null storage
  assert.equal(presetsMod.loadWorkspaceLayoutPreset('/repo/a', null), null);
  assert.equal(presetsMod.saveWorkspaceLayoutPreset('/repo/a', 'focus_chat', null), false);

  // Throwing storage (private browsing / quota exceeded)
  const throwing = {
    getItem() {
      throw new Error('blocked');
    },
    setItem() {
      throw new Error('quota exceeded');
    },
  };
  assert.equal(presetsMod.loadWorkspaceLayoutPreset('/repo/a', throwing), null);
  assert.equal(presetsMod.saveWorkspaceLayoutPreset('/repo/a', 'focus_chat', throwing), false);
});

// ============================================================================
// 4. React SSR Component Rendering, Bilingual Copy, Pin & Shortcut Hook
// ============================================================================

await test('WorkspaceLayoutPresetBar renders accessible radiogroup, bilingual copy, shortcuts, and pin state', () => {
  const storage = makeMemoryStorage();
  presetsMod.saveWorkspaceLayoutPreset('/Users/dev/AutoCodeFlow', 'code_diff', storage, 1000);

  // Chinese locale + macOS + active pinned preset
  const zhMarkup = ReactDOMServer.renderToStaticMarkup(
    React.createElement(presetsMod.WorkspaceLayoutPresetBar, {
      activePreset: 'code_diff',
      onSelectPreset: () => {},
      workspacePath: '/Users/dev/AutoCodeFlow',
      showWorkspaceName: true,
      locale: 'zh',
      isMac: true,
      storage,
    }),
  );

  assert.ok(zhMarkup.includes('role="radiogroup"'));
  assert.ok(zhMarkup.includes('aria-label="工作区布局预设"'));
  assert.ok(zhMarkup.includes('data-active-preset="code_diff"'));
  assert.ok(zhMarkup.includes('data-workspace-pinned="true"'));
  assert.ok(zhMarkup.includes('data-testid="workspace-layout-preset-focus_chat"'));
  assert.ok(zhMarkup.includes('data-testid="workspace-layout-preset-code_diff"'));
  assert.ok(zhMarkup.includes('data-testid="workspace-layout-preset-terminal_ops"'));
  assert.ok(zhMarkup.includes('data-testid="workspace-layout-preset-full_monitor"'));
  assert.ok(zhMarkup.includes('aria-checked="true"'));
  assert.ok(zhMarkup.includes('aria-keyshortcuts="Alt+2"'));
  assert.ok(zhMarkup.includes('⌥1'));
  assert.ok(zhMarkup.includes('⌥2'));
  assert.ok(zhMarkup.includes('专注'));
  assert.ok(zhMarkup.includes('审查'));
  assert.ok(zhMarkup.includes('运维'));
  assert.ok(zhMarkup.includes('全景'));
  assert.ok(zhMarkup.includes('data-testid="workspace-layout-pin-btn"'));
  assert.ok(zhMarkup.includes('aria-pressed="true"'));
  assert.ok(zhMarkup.includes('data-testid="workspace-layout-preset-pin-dot-code_diff"'));
  assert.ok(zhMarkup.includes('AutoCodeFlow'));

  // English locale + Windows/Linux + md size (full labels) + unpinned custom state
  const enMod = loadPresetModule('en');
  const enMarkup = ReactDOMServer.renderToStaticMarkup(
    React.createElement(enMod.WorkspaceLayoutPresetBar, {
      activePreset: null,
      onSelectPreset: () => {},
      workspacePath: '/repo/fresh',
      size: 'md',
      locale: 'en',
      isMac: false,
      storage,
    }),
  );
  assert.ok(enMarkup.includes('aria-label="Workspace layout presets"'));
  assert.ok(enMarkup.includes('data-active-preset="custom"'));
  assert.ok(enMarkup.includes('Focus Chat'));
  assert.ok(enMarkup.includes('Code Diff'));
  assert.ok(enMarkup.includes('Terminal Ops'));
  assert.ok(enMarkup.includes('Full Monitor'));
  assert.ok(enMarkup.includes('Alt+1'));
  assert.ok(enMarkup.includes('Alt+4'));
  assert.ok(enMarkup.includes('aria-pressed="false"'));

  // Compact mode hides text labels & kbd chips, and showPinIndicator={false} omits pin button
  const compactMarkup = ReactDOMServer.renderToStaticMarkup(
    React.createElement(enMod.WorkspaceLayoutPresetBar, {
      activePreset: 'focus_chat',
      onSelectPreset: () => {},
      compact: true,
      showPinIndicator: false,
      locale: 'en',
      isMac: true,
      storage,
    }),
  );
  assert.ok(compactMarkup.includes('is-compact'));
  assert.ok(!compactMarkup.includes('acf-layout-preset-label'));
  assert.ok(!compactMarkup.includes('acf-layout-preset-kbd'));
  assert.ok(!compactMarkup.includes('workspace-layout-pin-btn'));
});

await test('useWorkspaceLayoutPresetShortcuts binds and cleans up window keydown listener safely', () => {
  const listeners = new Map();
  const prevWindow = globalThis.window;
  globalThis.window = {
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener(type, fn) {
      if (listeners.get(type) === fn) listeners.delete(type);
    },
  };

  let cleanupFn = null;
  const fakeReact = {
    ...React,
    useRef: (init) => ({ current: init }),
    useEffect: (effect) => {
      cleanupFn = effect();
    },
  };

  try {
    const hookMod = loadPresetModule('en', fakeReact);
    const selected = [];
    hookMod.useWorkspaceLayoutPresetShortcuts({
      enabled: true,
      onSelect: (presetId, snapshot) => selected.push({ presetId, snapshot }),
    });

    assert.equal(typeof listeners.get('keydown'), 'function', 'keydown listener registered');

    let prevented = false;
    listeners.get('keydown')({
      altKey: true,
      code: 'Digit3',
      key: '£',
      preventDefault: () => {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.equal(selected.length, 1);
    assert.equal(selected[0].presetId, 'terminal_ops');
    assert.equal(selected[0].snapshot.terminalOpen, true);

    // Bare Cmd+1 is ignored and never prevents default
    let cmdPrevented = false;
    listeners.get('keydown')({
      metaKey: true,
      code: 'Digit1',
      key: '1',
      preventDefault: () => {
        cmdPrevented = true;
      },
    });
    assert.equal(cmdPrevented, false);
    assert.equal(selected.length, 1);

    // Cleanup removes listener
    assert.equal(typeof cleanupFn, 'function');
    cleanupFn();
    assert.equal(listeners.has('keydown'), false);

    // When enabled: false (inactive/hidden tab), no keydown listener is registered at all
    cleanupFn = null;
    hookMod.useWorkspaceLayoutPresetShortcuts({
      enabled: false,
      onSelect: (presetId, snapshot) => selected.push({ presetId, snapshot }),
    });
    assert.equal(listeners.has('keydown'), false, 'enabled:false must not register global keydown listener');
    assert.equal(cleanupFn, undefined);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

await test('LocalWorkbenchRender threads active into WorkspaceLayoutPresetBar enableKeyboardShortcuts (inactive tab disables global shortcuts)', () => {
  const renderPath = resolve(desktopRoot, 'src/renderer/pages/LocalWorkbenchRender.tsx');
  const shellPath = resolve(desktopRoot, 'src/renderer/pages/LocalWorkbenchShell.tsx');
  const renderSource = readFileSync(renderPath, 'utf8');
  const shellSource = readFileSync(shellPath, 'utf8');

  assert.ok(
    /\bactive\s*:\s*args\.active\b/.test(shellSource),
    'useWorkbenchShell must expose active: args.active for renderWorkbenchHeader',
  );
  assert.ok(
    !/enableKeyboardShortcuts\s*\n/.test(renderSource) && /enableKeyboardShortcuts=\{/.test(renderSource),
    'LocalWorkbenchRender must bind enableKeyboardShortcuts dynamically instead of hardcoding true',
  );

  const transpiled = ts.transpileModule(renderSource, {
    fileName: renderPath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  }).outputText;

  let capturedPresetProps = null;
  function StubWorkbenchHeader(props) {
    if (props.layoutPresetSlot && props.layoutPresetSlot.props) {
      capturedPresetProps = props.layoutPresetSlot.props;
    }
    return null;
  }
  function StubPresetBar() {
    return null;
  }
  const noopProxy = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === '__esModule') return true;
        if (prop === 'default') return () => null;
        return () => null;
      },
    },
  );
  const renderMod = { exports: {} };
  new Function('exports', 'module', 'require', transpiled)(renderMod.exports, renderMod, (spec) => {
    if (spec === 'react') return React;
    if (spec === '../local-agent/components/WorkbenchHeader') {
      return { __esModule: true, default: StubWorkbenchHeader };
    }
    if (spec === '../components/WorkspaceLayoutPresetBar') {
      return { __esModule: true, default: StubPresetBar, WorkspaceLayoutPresetBar: StubPresetBar };
    }
    if (spec === '../local-agent/texts') return { lt: (k) => k };
    return noopProxy;
  });

  const makeHeaderArgs = (shellActive, explicitActive) => ({
    ...(explicitActive !== undefined ? { active: explicitActive } : {}),
    c: { activeSession: null, busy: false, sessions: [], setDrawer: () => {}, openConfig: () => {} },
    shell: {
      active: shellActive,
      showNewSession: true,
      effectiveDrawer: 'none',
      narrow900: false,
      railCollapsed: false,
      onRelaunch: () => {},
      fullView: { active: false, exit: () => {} },
      toggleInspectorManually: () => {},
      inspectorDrawer: false,
      terminalOpen: false,
      inspectorInline: false,
      toggleSidebarCollapse: () => {},
      activeLayoutPreset: 'full_monitor',
      pinnedLayoutPreset: null,
      activeWorkspaceRoot: '/workspace/demo',
      applyLayoutPreset: () => {},
      toggleLayoutPresetPin: () => {},
      pendingApprovalEntry: {},
    },
    connectionText: 'ok',
    connectionTone: 'ok',
    connectionOpen: false,
    headerSession: null,
    sidebarCollapsed: false,
    restoreAutoCollapseLatch: () => {},
    toggleConnection: () => {},
    toggleTerminal: () => {},
    startNewSession: () => {},
  });

  // Inactive tab -> enableKeyboardShortcuts must be false
  capturedPresetProps = null;
  ReactDOMServer.renderToStaticMarkup(renderMod.exports.renderWorkbenchHeader(makeHeaderArgs(false)));
  assert.ok(capturedPresetProps, 'WorkspaceLayoutPresetBar must render in header layoutPresetSlot');
  assert.equal(capturedPresetProps.enableKeyboardShortcuts, false, 'Inactive LocalWorkbench tab must disable global preset shortcuts');

  // Active tab -> enableKeyboardShortcuts must be true
  capturedPresetProps = null;
  ReactDOMServer.renderToStaticMarkup(renderMod.exports.renderWorkbenchHeader(makeHeaderArgs(true)));
  assert.ok(capturedPresetProps, 'WorkspaceLayoutPresetBar must render when active');
  assert.equal(capturedPresetProps.enableKeyboardShortcuts, true, 'Active LocalWorkbench tab must enable global preset shortcuts');

  // Explicit active=false overrides shell.active=true
  capturedPresetProps = null;
  ReactDOMServer.renderToStaticMarkup(renderMod.exports.renderWorkbenchHeader(makeHeaderArgs(true, false)));
  assert.equal(capturedPresetProps.enableKeyboardShortcuts, false, 'Explicit active=false must disable shortcuts');
});

// ============================================================================
// 5. Static Design System, Motion & Hygiene Guards
// ============================================================================

await test('CSS & TSX enforce zero transition-all, reduced-motion, token-only colors, and strict hygiene', () => {
  const css = readFileSync(CSS_PATH, 'utf8');
  const tsx = readFileSync(TSX_PATH, 'utf8');
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');

  // Zero transition: all / transition-all
  assert.ok(!/transition(?:-property)?\s*:[^;]*\ball\b/i.test(cssNoComments), 'CSS must never use transition: all');
  assert.ok(!/transition-all\b/.test(tsx), 'TSX must never use Tailwind transition-all');

  // Zero layout-property transitions in CSS
  assert.ok(
    !/transition(?:-property)?\s*:[^;]*\b(?:width|height|top|left|right|bottom|margin|padding)\b/i.test(cssNoComments),
    'CSS must not transition layout-thrashing properties',
  );

  // Mandatory prefers-reduced-motion media query
  assert.ok(
    /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/.test(cssNoComments),
    'CSS must include @media (prefers-reduced-motion: reduce)',
  );

  // Zero hardcoded hex or rgb/rgba colors in CSS (strictly semantic CSS custom properties)
  assert.ok(
    !/(?<!&)#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/.test(cssNoComments),
    'CSS must not contain hardcoded hex colors',
  );
  assert.ok(
    !/\brgba?\s*\(/i.test(cssNoComments),
    'CSS must not contain hardcoded rgb()/rgba() colors',
  );

  // Zero AntD imports, zero inline eslint-disable, zero explicit any
  assert.ok(!/from\s+['"](?:antd|@ant-design\/)/.test(tsx), 'TSX must not import antd');
  assert.ok(!/eslint-disable/.test(tsx), 'TSX must not use inline eslint-disable directives');
  assert.ok(!/:\s*any\b|\bas\s+any\b/.test(tsx), 'TSX must not use explicit any');
});

console.log(`\nworkspace-layout-presets.selftest: ${passed} tests passed`);
