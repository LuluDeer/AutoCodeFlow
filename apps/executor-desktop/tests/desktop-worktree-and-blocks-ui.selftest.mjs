/**
 * Wave 58 DESKTOP-3 Selftest:
 *  1. `GitWorktreeSwitcherDrawer.tsx` — pure validation (branch name against
 *     `..`/spaces/control chars, slug parity with `git-worktree.ts`), privacy-safe
 *     path basename extraction (never leaking raw OS paths), short SHA formatting,
 *     filtering, keyboard navigation, SSR smoke (ZH/EN), interactive 1-click
 *     Switch Session Workspace, Create Isolated Worktree form, and 2-step inline
 *     Remove Worktree confirmation with tiered Escape handling.
 *  2. `TerminalBlockTimelineRail.tsx` — Wave 57 OSC 133 `TerminalBlockIndex`
 *     snapshot compatibility, defense-in-depth local redaction & ANSI stripping,
 *     strict <= 4096 UTF-8 byte prompt cap (ASCII + CJK + emoji), filter
 *     (`All | Failed only`), collapsible redacted preview, keyboard navigation,
 *     and 1-click "Diagnose Failed Command" dispatch (`onDiagnoseBlock` &
 *     `requestWorkbenchPrefill` fallback).
 *  3. Static Design System, Layer Boundary, Motion, Offline & A11y guards.
 *
 * Run via:
 *   cd apps/executor-desktop && node tests/desktop-worktree-and-blocks-ui.selftest.mjs
 */
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DESKTOP_ROOT = path.resolve(__dirname, '..');

const ts = require(path.join(DESKTOP_ROOT, 'node_modules', 'typescript'));
const React = require(path.join(DESKTOP_ROOT, 'node_modules', 'react'));
const ReactDOMServer = require(path.join(DESKTOP_ROOT, 'node_modules', 'react-dom/server'));
const lucideReact = require(path.join(DESKTOP_ROOT, 'node_modules', 'lucide-react'));

let passed = 0;
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

function loadTs(relPath, mocks = {}, jsx = false) {
  const filePath = path.isAbsolute(relPath) ? relPath : path.join(DESKTOP_ROOT, relPath);
  const source = fs.readFileSync(filePath, 'utf8');
  const js = ts.transpileModule(source, {
    fileName: filePath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: jsx ? ts.JsxEmit.React : ts.JsxEmit.None,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  const customRequire = (spec) => {
    if (Object.prototype.hasOwnProperty.call(mocks, spec)) return mocks[spec];
    if (spec === 'react') return React;
    if (spec === 'lucide-react') return lucideReact;
    if (spec.startsWith('node:') || spec === 'fs' || spec === 'path' || spec === 'os') {
      return require(spec);
    }
    throw new Error(`unexpected require in selftest (${path.basename(filePath)}): ${spec}`);
  };
  new Function('exports', 'module', 'require', '__filename', '__dirname', 'process', js)(
    mod.exports,
    mod,
    customRequire,
    filePath,
    path.dirname(filePath),
    process,
  );
  return mod.exports;
}

function createUiStub(reactImpl) {
  const cn = (...parts) => parts.flat(Infinity).filter((v) => typeof v === 'string' && v.trim()).join(' ');
  const Badge = ({ children, tone, size, ...rest }) => (
    reactImpl.createElement('span', { ...rest, 'data-badge-tone': tone, 'data-badge-size': size }, children)
  );
  return { cn, Badge };
}

function createLucideStub(reactImpl) {
  return new Proxy({}, {
    get(_target, prop) {
      return function Icon(props) {
        return reactImpl.createElement('svg', { 'data-icon': String(prop), ...(props || {}) });
      };
    },
  });
}

/** Synchronous React hooks harness for interactive DOM-free component tests. */
function createHooksHarness() {
  const states = [];
  const refs = [];
  const memos = [];
  const effects = [];
  const cleanups = [];
  let stateCursor = 0;
  let refCursor = 0;
  let memoCursor = 0;
  let effectCursor = 0;
  let pendingEffects = [];

  function depsChanged(prev, next) {
    if (!prev || !next) return true;
    if (prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  }

  const reactShim = {
    __esModule: true,
    createElement(type, props, ...children) {
      const flat = children.flat(Infinity).filter(
        (v) => v !== null && v !== undefined && v !== false && v !== true,
      );
      if (typeof type === 'function') {
        const merged = { ...(props || {}) };
        if (flat.length === 1) merged.children = flat[0];
        else if (flat.length > 1) merged.children = flat;
        return type(merged);
      }
      return {
        type: String(type),
        props: props || {},
        children: flat,
      };
    },
    Fragment: Symbol.for('selftest.Fragment'),
    useState(initial) {
      const idx = stateCursor;
      stateCursor += 1;
      if (idx >= states.length) {
        states.push(typeof initial === 'function' ? initial() : initial);
      }
      const setState = (next) => {
        const prev = states[idx];
        const value = typeof next === 'function' ? next(prev) : next;
        states[idx] = value;
      };
      return [states[idx], setState];
    },
    useRef(initial) {
      const idx = refCursor;
      refCursor += 1;
      if (idx >= refs.length) refs.push({ current: initial });
      return refs[idx];
    },
    useMemo(factory, deps) {
      const idx = memoCursor;
      memoCursor += 1;
      if (idx >= memos.length || depsChanged(memos[idx].deps, deps)) {
        memos[idx] = { value: factory(), deps };
      }
      return memos[idx].value;
    },
    useCallback(fn) {
      return fn;
    },
    useEffect(effect, deps) {
      const idx = effectCursor;
      effectCursor += 1;
      const prev = effects[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        effects[idx] = { effect, deps };
        pendingEffects.push(idx);
      }
    },
  };
  reactShim.default = reactShim;

  function render(fn) {
    stateCursor = 0;
    refCursor = 0;
    memoCursor = 0;
    effectCursor = 0;
    pendingEffects = [];
    const tree = fn();
    for (const idx of pendingEffects) {
      if (typeof cleanups[idx] === 'function') cleanups[idx]();
      const cleanup = effects[idx].effect();
      cleanups[idx] = typeof cleanup === 'function' ? cleanup : null;
    }
    return tree;
  }

  function unmount() {
    for (let i = 0; i < cleanups.length; i += 1) {
      if (typeof cleanups[i] === 'function') {
        cleanups[i]();
        cleanups[i] = null;
      }
    }
  }

  function walk(node, out = []) {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, out);
      return out;
    }
    out.push(node);
    if (Array.isArray(node.children)) {
      for (const child of node.children) walk(child, out);
    }
    return out;
  }

  function allByTestId(tree, testId) {
    return walk(tree).filter((n) => n?.props?.['data-testid'] === testId);
  }

  function byTestId(tree, testId) {
    return allByTestId(tree, testId)[0] ?? null;
  }

  function textOf(node) {
    if (node === null || node === undefined) return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    if (typeof node === 'object' && Array.isArray(node.children)) {
      return node.children.map(textOf).join('');
    }
    return '';
  }

  return { reactShim, render, unmount, walk, allByTestId, byTestId, textOf };
}

function makeKeyEvent(key, extra = {}) {
  let prevented = false;
  return {
    key,
    preventDefault() {
      prevented = true;
    },
    get defaultPrevented() {
      return prevented;
    },
    target: extra.target || { tagName: 'ASIDE', getAttribute: () => '' },
    ...extra,
  };
}

// Load pure shared dependencies once
const smartErrorDetector = loadTs('src/renderer/utils/smart-error-detector.ts');
const gitHunkParser = loadTs('src/renderer/local-agent/git-hunk-parser.ts', {
  '../utils/smart-error-detector': smartErrorDetector,
});
const terminalBlockIndexMod = loadTs('src/main/local-agent/terminal-block-index.ts');

function loadWorktreeDrawer(reactImpl = React, locale = 'zh') {
  const isSsr = reactImpl === React;
  return loadTs(
    'src/renderer/local-agent/components/GitWorktreeSwitcherDrawer.tsx',
    {
      react: reactImpl,
      'lucide-react': isSsr ? lucideReact : createLucideStub(reactImpl),
      '../../i18n': { getRendererLocale: () => locale },
      '../../ui': createUiStub(reactImpl),
    },
    true,
  );
}

function loadBlockTimelineRail(reactImpl = React, locale = 'zh', prefillCalls = []) {
  const isSsr = reactImpl === React;
  return loadTs(
    'src/renderer/local-agent/components/TerminalBlockTimelineRail.tsx',
    {
      react: reactImpl,
      'lucide-react': isSsr ? lucideReact : createLucideStub(reactImpl),
      '../../i18n': { getRendererLocale: () => locale },
      '../../ui': createUiStub(reactImpl),
      '../../components/shell/desktop-workstation-events': {
        requestWorkbenchPrefill: (detail) => prefillCalls.push(detail),
      },
      '../../utils/smart-error-detector': smartErrorDetector,
      '../git-hunk-parser': gitHunkParser,
    },
    true,
  );
}

const worktreeMod = loadWorktreeDrawer(React, 'en');
const railPrefills = [];
const railMod = loadBlockTimelineRail(React, 'en', railPrefills);

// ============================================================================
// SECTION 1: GitWorktreeSwitcherDrawer Pure Validation & Privacy Helpers
// ============================================================================

console.log('Wave 58 DESKTOP-3 Selftest: GitWorktreeSwitcherDrawer + TerminalBlockTimelineRail');

await check('Worktree branch validator accepts clean refs and rejects "..", spaces, control chars, protocols, and invalid segments', () => {
  assert.deepEqual(worktreeMod.validateWorktreeBranchName('feat/parallel-ui'), { ok: true, value: 'feat/parallel-ui' });
  assert.deepEqual(worktreeMod.validateWorktreeBranchName('fix/bug_1.2-rc1'), { ok: true, value: 'fix/bug_1.2-rc1' });

  // Rejected cases
  assert.deepEqual(worktreeMod.validateWorktreeBranchName(''), { ok: false, reason: 'empty' });
  assert.deepEqual(worktreeMod.validateWorktreeBranchName('   '), { ok: false, reason: 'empty' });
  assert.deepEqual(worktreeMod.validateWorktreeBranchName('feat bad branch'), { ok: false, reason: 'spaces' });
  assert.deepEqual(worktreeMod.validateWorktreeBranchName('feat/has\x07bell'), { ok: false, reason: 'control_chars' });
  assert.deepEqual(worktreeMod.validateWorktreeBranchName('feat/has\nnewline'), { ok: false, reason: 'control_chars' });
  assert.deepEqual(worktreeMod.validateWorktreeBranchName('feat..escape'), { ok: false, reason: 'dotdot' });
  assert.deepEqual(worktreeMod.validateWorktreeBranchName('feat/../escape'), { ok: false, reason: 'dotdot' });
  assert.deepEqual(worktreeMod.validateWorktreeBranchName('feat/./bad'), { ok: false, reason: 'dotdot' });
  assert.deepEqual(worktreeMod.validateWorktreeBranchName('feat//empty'), { ok: false, reason: 'dotdot' });
  assert.deepEqual(worktreeMod.validateWorktreeBranchName('-leading-dash'), { ok: false, reason: 'invalid_chars' });
  assert.deepEqual(worktreeMod.validateWorktreeBranchName('refs/heads/main'), { ok: false, reason: 'invalid_chars' });
  assert.deepEqual(worktreeMod.validateWorktreeBranchName('https://evil.example/repo'), { ok: false, reason: 'invalid_chars' });
  assert.deepEqual(worktreeMod.validateWorktreeBranchName('feat/bad.lock'), { ok: false, reason: 'invalid_chars' });
  assert.deepEqual(worktreeMod.validateWorktreeBranchName('a'.repeat(201)), { ok: false, reason: 'too_long' });
});

await check('Worktree slug validator & auto-derivation match main-process git-worktree rules (incl. Windows reserved names)', () => {
  assert.equal(worktreeMod.deriveWorktreeSlugFromBranch('feat/parallel-review'), 'feat-parallel-review');
  assert.equal(worktreeMod.deriveWorktreeSlugFromBranch('con'), 'con-wt');
  assert.equal(worktreeMod.deriveWorktreeSlugFromBranch('NUL'), 'NUL-wt');

  assert.deepEqual(worktreeMod.validateWorktreeSlug('feat-auth_2'), { ok: true, value: 'feat-auth_2' });
  assert.deepEqual(worktreeMod.validateWorktreeSlug('con'), { ok: false, reason: 'reserved' });
  assert.deepEqual(worktreeMod.validateWorktreeSlug('com1.txt'), { ok: false, reason: 'reserved' });
  assert.deepEqual(worktreeMod.validateWorktreeSlug('bad/slash'), { ok: false, reason: 'dotdot' });
  assert.deepEqual(worktreeMod.validateWorktreeSlug('bad..dots'), { ok: false, reason: 'dotdot' });
  assert.deepEqual(worktreeMod.validateWorktreeSlug('bad\x1bctrl'), { ok: false, reason: 'control_chars' });
  assert.deepEqual(worktreeMod.validateWorktreeSlug('-leading'), { ok: false, reason: 'invalid_chars' });
});

await check('Path basename extraction never leaks raw OS paths and managedWorktreeSlug enforces .worktrees/<slug>', () => {
  assert.equal(worktreeMod.extractWorktreeBasename('/Users/alice/private-repo/.worktrees/feat-auth'), 'feat-auth');
  assert.equal(worktreeMod.extractWorktreeBasename('C:\\Users\\bob\\secret\\.worktrees\\hotfix-1'), 'hotfix-1');
  assert.equal(worktreeMod.extractWorktreeBasename('.worktrees/review-branch'), 'review-branch');
  assert.equal(worktreeMod.extractWorktreeBasename('<workspace>'), '<workspace>');
  assert.equal(worktreeMod.extractWorktreeBasename('<path>'), '<path>');

  assert.equal(worktreeMod.formatWorktreePathDisplay('<workspace>', 'zh'), '主工作区');
  assert.equal(worktreeMod.formatWorktreePathDisplay('<workspace>', 'en'), 'Main workspace');
  assert.equal(worktreeMod.formatWorktreePathDisplay('/Users/alice/secret/.worktrees/feat-x', 'en'), 'feat-x');

  assert.equal(worktreeMod.managedWorktreeSlug('.worktrees/feat-auth'), 'feat-auth');
  assert.equal(worktreeMod.managedWorktreeSlug('<workspace>'), null);
  assert.equal(worktreeMod.managedWorktreeSlug('<path>'), null);
  assert.equal(worktreeMod.managedWorktreeSlug('.worktrees/../escape'), null);
  assert.equal(worktreeMod.managedWorktreeSlug('/abs/.worktrees/feat-auth'), null);

  assert.equal(worktreeMod.formatWorktreeShortSha('A1B2C3D4E5F6789012345678901234567890ABCD'), 'a1b2c3d');
  assert.equal(worktreeMod.formatWorktreeShortSha('not-a-sha'), '');
});

await check('Worktree filter and keyboard index helpers work across branch, basename, SHA, and dirty/clean tokens', () => {
  const sample = [
    { path: '<workspace>', branch: 'main', head: '1111111aaaaaaa', bare: false, detached: false, dirty: false },
    { path: '.worktrees/feat-billing', branch: 'feat/billing', head: 'deadbeef123456', bare: false, detached: false, dirty: true, dirtyFileCount: 3 },
    { path: '.worktrees/exp-sha', branch: '', head: 'cafebabe999999', bare: false, detached: true, dirty: false },
  ];

  assert.equal(worktreeMod.filterWorktreeEntries(sample, '').length, 3);
  assert.equal(worktreeMod.filterWorktreeEntries(sample, 'billing').length, 1);
  assert.equal(worktreeMod.filterWorktreeEntries(sample, 'deadbee').length, 1);
  assert.equal(worktreeMod.filterWorktreeEntries(sample, 'dirty').length, 1);
  assert.equal(worktreeMod.filterWorktreeEntries(sample, 'detached').length, 1);

  assert.equal(worktreeMod.nextWorktreeFocusIndex(0, 'ArrowDown', 3), 1);
  assert.equal(worktreeMod.nextWorktreeFocusIndex(2, 'ArrowDown', 3), 2);
  assert.equal(worktreeMod.nextWorktreeFocusIndex(1, 'ArrowUp', 3), 0);
  assert.equal(worktreeMod.nextWorktreeFocusIndex(-1, 'ArrowUp', 3), 2);
  assert.equal(worktreeMod.nextWorktreeFocusIndex(1, 'End', 3), 2);
  assert.equal(worktreeMod.nextWorktreeFocusIndex(2, 'Home', 3), 0);
  assert.equal(worktreeMod.nextWorktreeFocusIndex(0, 'ArrowDown', 0), -1);
});

// ============================================================================
// SECTION 2: GitWorktreeSwitcherDrawer SSR & Interactive Flow Tests
// ============================================================================

const SAMPLE_WORKTREES = [
  {
    path: '<workspace>',
    branch: 'main',
    head: '0a1b2c3d4e5f6789012345678901234567890abc',
    bare: false,
    detached: false,
    dirty: false,
  },
  {
    path: '.worktrees/feat-worktree-ui',
    branch: 'feat/worktree-ui',
    head: 'deadbeef0123456789abcdef0123456789abcdef',
    bare: false,
    detached: false,
    dirty: true,
    dirtyFileCount: 4,
  },
  {
    path: '/Users/secret-owner/private-repo/.worktrees/leak-guard-test',
    branch: 'fix/leak-guard',
    head: '99887766554433221100aabbccddeeff00112233',
    bare: false,
    detached: false,
    dirty: false,
  },
];

await check('GitWorktreeSwitcherDrawer SSR renders non-blocking complementary drawer (ZH & EN) without leaking raw OS paths', () => {
  const closedHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(worktreeMod.GitWorktreeSwitcherDrawer, {
      open: false,
      sessionId: 'sess-1',
      worktrees: SAMPLE_WORKTREES,
    }),
  );
  assert.equal(closedHtml, '');

  for (const loc of ['zh', 'en']) {
    const html = ReactDOMServer.renderToStaticMarkup(
      React.createElement(worktreeMod.GitWorktreeSwitcherDrawer, {
        open: true,
        sessionId: 'sess-1',
        worktrees: SAMPLE_WORKTREES,
        activeWorktreePath: '<workspace>',
        locale: loc,
      }),
    );
    assert.ok(html.includes('role="complementary"'), `${loc}: must render non-blocking complementary drawer`);
    assert.ok(!html.includes('role="dialog"'), `${loc}: must not render blocking modal dialog`);
    assert.ok(html.includes('feat/worktree-ui'), `${loc}: renders branch name`);
    assert.ok(html.includes('deadbee'), `${loc}: renders 7-char short SHA`);
    assert.ok(html.includes('feat-worktree-ui'), `${loc}: renders path basename`);
    assert.ok(html.includes('leak-guard-test'), `${loc}: renders sanitized basename even if raw path passed`);
    assert.ok(!html.includes('/Users/secret-owner/private-repo'), `${loc}: MUST NEVER leak raw OS path in rendered copy`);
    assert.ok(html.includes(loc === 'zh' ? '当前' : 'Active'), `${loc}: renders active badge`);
    assert.ok(html.includes(loc === 'zh' ? '有变更 · 4' : 'Dirty · 4'), `${loc}: renders dirty status badge`);
    assert.ok(html.includes(loc === 'zh' ? '干净' : 'Clean'), `${loc}: renders clean status badge`);
  }
});

await check('GitWorktreeSwitcherDrawer interactive: search, keyboard nav, 1-click Switch, Create validation, 2-step Remove + Escape', async () => {
  const h = createHooksHarness();
  const drawerMod = loadWorktreeDrawer(h.reactShim, 'en');
  const switched = [];
  const created = [];
  const removed = [];
  let closedCount = 0;

  const baseProps = {
    open: true,
    sessionId: 'sess-wt',
    worktrees: SAMPLE_WORKTREES.slice(0, 2),
    activeWorktreePath: '<workspace>',
    locale: 'en',
    onClose: () => { closedCount += 1; },
    onSwitchWorkspace: async (payload) => { switched.push(payload); },
    onCreateWorktree: async (payload) => { created.push(payload); },
    onRemoveWorktree: async (payload) => { removed.push(payload); },
  };

  let tree = h.render(() => drawerMod.GitWorktreeSwitcherDrawer(baseProps));

  // 1. Active workspace has Switch & Remove disabled; parallel worktree has both enabled
  assert.equal(h.byTestId(tree, 'worktree-switch-btn-0').props.disabled, true);
  assert.equal(h.byTestId(tree, 'worktree-remove-btn-0').props.disabled, true);
  assert.equal(h.byTestId(tree, 'worktree-switch-btn-1').props.disabled, false);
  assert.equal(h.byTestId(tree, 'worktree-remove-btn-1').props.disabled, false);

  // 2. Keyboard ArrowDown highlights item 1, Enter triggers 1-click Switch Session Workspace
  const drawerNode = h.byTestId(tree, 'git-worktree-switcher-drawer');
  drawerNode.props.onKeyDown(makeKeyEvent('ArrowDown'));
  tree = h.render(() => drawerMod.GitWorktreeSwitcherDrawer(baseProps));
  assert.equal(h.byTestId(tree, 'worktree-item-1').props['data-highlighted'], 'true');

  h.byTestId(tree, 'git-worktree-switcher-drawer').props.onKeyDown(makeKeyEvent('Enter'));
  await Promise.resolve();
  tree = h.render(() => drawerMod.GitWorktreeSwitcherDrawer(baseProps));
  assert.equal(switched.length, 1);
  assert.equal(switched[0].entry.branch, 'feat/worktree-ui');
  assert.equal(switched[0].basename, 'feat-worktree-ui');
  assert.equal(switched[0].managedName, 'feat-worktree-ui');
  assert.ok(h.textOf(h.byTestId(tree, 'worktree-status-notice')).includes('feat/worktree-ui'));

  // 3. 2-step inline Remove confirmation + Escape cancels cleanly
  h.byTestId(tree, 'worktree-remove-btn-1').props.onClick();
  tree = h.render(() => drawerMod.GitWorktreeSwitcherDrawer(baseProps));
  assert.equal(removed.length, 0, 'Step 1 click must NOT immediately remove worktree');
  assert.ok(h.byTestId(tree, 'worktree-remove-confirm-1'), 'Step 2 inline confirmation panel opens');

  // Escape cancels remove confirmation without closing drawer!
  h.byTestId(tree, 'git-worktree-switcher-drawer').props.onKeyDown(makeKeyEvent('Escape'));
  tree = h.render(() => drawerMod.GitWorktreeSwitcherDrawer(baseProps));
  assert.equal(h.byTestId(tree, 'worktree-remove-confirm-1'), null);
  assert.equal(closedCount, 0, 'Escape while confirming remove must not close drawer');

  // Open confirmation again and confirm step 2
  h.byTestId(tree, 'worktree-remove-btn-1').props.onClick();
  tree = h.render(() => drawerMod.GitWorktreeSwitcherDrawer(baseProps));
  h.byTestId(tree, 'worktree-remove-confirm-btn-1').props.onClick();
  await Promise.resolve();
  tree = h.render(() => drawerMod.GitWorktreeSwitcherDrawer(baseProps));
  assert.equal(removed.length, 1);
  assert.deepEqual(removed[0], {
    sessionId: 'sess-wt',
    name: 'feat-worktree-ui',
    path: '.worktrees/feat-worktree-ui',
  });

  // 4. Create Isolated Worktree form validates invalid branch and submits valid branch
  h.byTestId(tree, 'worktree-new-toggle-btn').props.onClick();
  tree = h.render(() => drawerMod.GitWorktreeSwitcherDrawer(baseProps));
  assert.ok(h.byTestId(tree, 'worktree-create-form'));

  // Invalid branch with `..`
  h.byTestId(tree, 'worktree-create-branch-input').props.onChange({ target: { value: 'feat/..bad' } });
  tree = h.render(() => drawerMod.GitWorktreeSwitcherDrawer(baseProps));
  assert.ok(h.byTestId(tree, 'worktree-create-branch-error'));
  assert.equal(h.byTestId(tree, 'worktree-create-submit-btn').props.disabled, true);

  // Invalid branch with spaces
  h.byTestId(tree, 'worktree-create-branch-input').props.onChange({ target: { value: 'feat bad' } });
  tree = h.render(() => drawerMod.GitWorktreeSwitcherDrawer(baseProps));
  assert.ok(h.textOf(h.byTestId(tree, 'worktree-create-branch-error')).toLowerCase().includes('whitespace'));
  assert.equal(h.byTestId(tree, 'worktree-create-submit-btn').props.disabled, true);

  // Valid branch auto-derives slug and submits
  h.byTestId(tree, 'worktree-create-branch-input').props.onChange({ target: { value: 'feat/new-rail' } });
  tree = h.render(() => drawerMod.GitWorktreeSwitcherDrawer(baseProps));
  assert.equal(h.byTestId(tree, 'worktree-create-branch-error'), null);
  assert.equal(h.byTestId(tree, 'worktree-create-submit-btn').props.disabled, false);

  h.byTestId(tree, 'worktree-create-form').props.onSubmit({ preventDefault() {} });
  await Promise.resolve();
  tree = h.render(() => drawerMod.GitWorktreeSwitcherDrawer(baseProps));
  assert.equal(created.length, 1);
  assert.deepEqual(created[0], {
    sessionId: 'sess-wt',
    name: 'feat-new-rail',
    branch: 'feat/new-rail',
  });

  // 5. Filter search narrows list, Escape clears search first, second Escape closes drawer
  h.byTestId(tree, 'worktree-search-input').props.onChange({ target: { value: 'worktree-ui' } });
  tree = h.render(() => drawerMod.GitWorktreeSwitcherDrawer(baseProps));
  assert.equal(h.allByTestId(tree, 'worktree-item-0').length, 1);
  assert.equal(h.allByTestId(tree, 'worktree-item-1').length, 0);

  h.byTestId(tree, 'git-worktree-switcher-drawer').props.onKeyDown(makeKeyEvent('Escape'));
  tree = h.render(() => drawerMod.GitWorktreeSwitcherDrawer(baseProps));
  assert.equal(h.byTestId(tree, 'worktree-search-input').props.value, '');
  assert.equal(closedCount, 0);

  h.byTestId(tree, 'git-worktree-switcher-drawer').props.onKeyDown(makeKeyEvent('Escape'));
  assert.equal(closedCount, 1);

  h.unmount();
});

// ============================================================================
// SECTION 3: TerminalBlockTimelineRail Pure Helpers & Wave 57 Compatibility
// ============================================================================

await check('Wave 57 OSC 133 TerminalBlockIndex snapshots flow directly into TerminalBlockTimelineRail prompt builder (<= 4096 B, redacted)', () => {
  let clock = 1000;
  const idx = terminalBlockIndexMod.createTerminalBlockIndex({
    sessionId: 'term-w58',
    now: () => {
      clock += 250;
      return clock;
    },
  });

  const OSC = '\x1b]';
  const BEL = '\x07';
  idx.feed(
    `${OSC}133;A${BEL}$ ${OSC}133;B${BEL}npm test${OSC}133;C${BEL}`
    + 'PASS all suites\n'
    + `${OSC}133;D;0${BEL}`
    + `${OSC}133;A${BEL}$ ${OSC}133;B${BEL}curl -H "Authorization: Bearer super_secret_token_987654" https://api.local${OSC}133;C${BEL}`
    + '\x1b[31mError: HTTP 500 token=acf_live_secret_11223344\x1b[0m\n'
    + `${OSC}133;D;22${BEL}`,
  );

  const blocks = idx.getBlocks();
  assert.equal(blocks.length, 2);
  const failed = railMod.findLatestFailedBlock(blocks);
  assert.ok(failed);
  assert.equal(failed.seq, 2);
  assert.equal(failed.exitCode, 22);

  const payloadEn = railMod.buildTerminalBlockDiagnosePayload(failed, {
    locale: 'en',
    tabLabel: 'Terminal 1',
  });
  assert.equal(payloadEn.kind, 'terminal-block');
  assert.equal(payloadEn.seq, 2);
  assert.equal(payloadEn.exitCode, 22);
  assert.ok(payloadEn.bytes <= 4096);
  assert.ok(!payloadEn.promptText.includes('super_secret_token_987654'));
  assert.ok(!payloadEn.promptText.includes('acf_live_secret_11223344'));
  assert.ok(payloadEn.promptText.includes('[REDACTED]'));
  assert.ok(payloadEn.promptText.includes('Please diagnose failed terminal command'));

  // Defense-in-depth: even an unredacted raw synthetic block gets locally redacted & strictly capped <= 4096 bytes!
  const hugeUnredactedBlock = {
    id: 'raw:blk-99',
    seq: 99,
    command: 'psql postgres://admin:TopSecretPass99@db.internal:5432/app',
    outputPreview:
      '\x1b[31mFATAL: password=my_raw_secret_password\x1b[0m\n'
      + '中文日志🔥 '.repeat(1200)
      + '\nTAIL_MARKER_AT_END',
    exitCode: 1,
    startedAt: 1000,
    finishedAt: 3500,
    durationMs: 2500,
    status: 'failed',
    redactionCount: 0,
    outputTruncated: false,
  };

  const payloadZh = railMod.buildTerminalBlockDiagnosePayload(hugeUnredactedBlock, { locale: 'zh' });
  assert.ok(payloadZh.bytes <= 4096, `Expected <= 4096 UTF-8 bytes, got ${payloadZh.bytes}`);
  assert.equal(payloadZh.bytes, gitHunkParser.utf8ByteLength(payloadZh.promptText));
  assert.equal(payloadZh.truncated, true);
  assert.ok(payloadZh.redactionCount >= 2);
  assert.ok(!payloadZh.promptText.includes('TopSecretPass99'));
  assert.ok(!payloadZh.promptText.includes('my_raw_secret_password'));
  assert.ok(!payloadZh.promptText.includes('\x1b['), 'ANSI escape sequences must be stripped');
  assert.ok(payloadZh.promptText.includes('TAIL_MARKER_AT_END'), 'tail truncation preserves newest CLI error');
  assert.ok(payloadZh.promptText.includes('[REDACTED]'));
});

await check('Duration formatter, filter, and keyboard selection helpers cover all edge cases', () => {
  assert.equal(railMod.formatBlockDuration(0.4, 'en'), '<1ms');
  assert.equal(railMod.formatBlockDuration(42, 'en'), '42ms');
  assert.equal(railMod.formatBlockDuration(1500, 'en'), '1.5s');
  assert.equal(railMod.formatBlockDuration(125000, 'en'), '2m 5s');
  assert.equal(railMod.formatBlockDuration(null, 'zh'), '运行中');
  assert.equal(railMod.formatBlockDuration(null, 'en'), 'Running');

  assert.equal(railMod.nextBlockSelectionIndex(0, 'ArrowDown', 3), 1);
  assert.equal(railMod.nextBlockSelectionIndex(2, 'ArrowDown', 3), 2);
  assert.equal(railMod.nextBlockSelectionIndex(1, 'ArrowUp', 3), 0);
  assert.equal(railMod.nextBlockSelectionIndex(0, 'End', 3), 2);
  assert.equal(railMod.nextBlockSelectionIndex(2, 'Home', 3), 0);
});

// ============================================================================
// SECTION 4: TerminalBlockTimelineRail SSR & Interactive Flow Tests
// ============================================================================

const SAMPLE_BLOCKS = [
  {
    id: 's1:blk-1',
    seq: 1,
    command: 'pnpm test:unit',
    outputPreview: 'PASS 12/12 tests',
    exitCode: 0,
    startedAt: 1000,
    finishedAt: 1420,
    durationMs: 420,
    status: 'ok',
    redactionCount: 0,
    outputTruncated: false,
  },
  {
    id: 's1:blk-2',
    seq: 2,
    command: 'pnpm deploy --token=acf_raw_secret_556677',
    outputPreview: 'Error: ECONNREFUSED\nAuthorization: Bearer raw_bearer_secret_abc12345',
    exitCode: 137,
    startedAt: 2000,
    finishedAt: 4300,
    durationMs: 2300,
    status: 'failed',
    redactionCount: 0,
    outputTruncated: false,
  },
  {
    id: 's1:blk-3',
    seq: 3,
    command: 'pnpm dev',
    outputPreview: 'Listening on :3000',
    exitCode: null,
    startedAt: 5000,
    finishedAt: null,
    durationMs: null,
    status: 'running',
    redactionCount: 0,
    outputTruncated: false,
  },
];

await check('TerminalBlockTimelineRail SSR renders green exit 0, red non-zero exit, running pulse, durations, and redacts inline secrets (ZH & EN)', () => {
  for (const loc of ['zh', 'en']) {
    const html = ReactDOMServer.renderToStaticMarkup(
      React.createElement(railMod.TerminalBlockTimelineRail, {
        blocks: SAMPLE_BLOCKS,
        tabLabel: 'Terminal 1',
        locale: loc,
      }),
    );
    assert.ok(html.includes('data-testid="terminal-block-timeline-rail"'));
    assert.ok(html.includes('exit 0'), `${loc}: renders green exit 0 pill`);
    assert.ok(html.includes('exit 137'), `${loc}: renders red non-zero exit pill`);
    assert.ok(html.includes('animate-pulse'), `${loc}: renders running pulse indicator`);
    assert.ok(html.includes('420ms'), `${loc}: renders ms duration badge`);
    assert.ok(html.includes('2.3s'), `${loc}: renders seconds duration badge`);
    assert.ok(!html.includes('acf_raw_secret_556677'), `${loc}: command must be locally redacted in DOM`);
    assert.ok(html.includes('[REDACTED]'), `${loc}: redacted marker displayed`);
    assert.ok(
      html.includes(loc === 'zh' ? '诊断失败命令' : 'Diagnose Failed Command'),
      `${loc}: renders Diagnose Failed Command CTA`,
    );
  }
});

await check('TerminalBlockTimelineRail interactive: All|Failed filter, keyboard nav, collapsible redacted preview, Diagnose dispatch & prefill fallback', () => {
  const h = createHooksHarness();
  const fallbackPrefills = [];
  const mod = loadBlockTimelineRail(h.reactShim, 'en', fallbackPrefills);
  const diagnosed = [];
  const selectedBlocks = [];

  const props = {
    blocks: SAMPLE_BLOCKS,
    tabLabel: 'Terminal 2',
    locale: 'en',
    onDiagnoseBlock: (payload) => diagnosed.push(payload),
    onSelectBlock: (block) => selectedBlocks.push(block.seq),
  };

  let tree = h.render(() => mod.TerminalBlockTimelineRail(props));

  // Default desc order: #3 (running), #2 (failed), #1 (ok)
  assert.ok(h.byTestId(tree, 'terminal-block-item-3'));
  assert.ok(h.byTestId(tree, 'terminal-block-item-2'));
  assert.ok(h.byTestId(tree, 'terminal-block-item-1'));
  assert.equal(h.byTestId(tree, 'terminal-block-item-3').props['data-selected'], 'true');

  // Keyboard ArrowDown moves selection to #2 (failed)
  h.byTestId(tree, 'terminal-block-timeline-rail').props.onKeyDown(makeKeyEvent('ArrowDown'));
  tree = h.render(() => mod.TerminalBlockTimelineRail(props));
  assert.equal(h.byTestId(tree, 'terminal-block-item-2').props['data-selected'], 'true');
  assert.deepEqual(selectedBlocks, [2]);

  // Enter expands collapsible locally redacted output preview for #2
  assert.equal(h.byTestId(tree, 'terminal-block-preview-2'), null);
  h.byTestId(tree, 'terminal-block-timeline-rail').props.onKeyDown(makeKeyEvent('Enter'));
  tree = h.render(() => mod.TerminalBlockTimelineRail(props));
  const previewNode = h.byTestId(tree, 'terminal-block-preview-2');
  assert.ok(previewNode, 'Enter must expand output preview');
  const previewText = h.textOf(previewNode);
  assert.ok(previewText.includes('ECONNREFUSED'));
  assert.ok(!previewText.includes('raw_bearer_secret_abc12345'), 'preview must locally redact secrets');
  assert.ok(previewText.includes('[REDACTED]'));

  // Escape collapses preview cleanly
  h.byTestId(tree, 'terminal-block-timeline-rail').props.onKeyDown(makeKeyEvent('Escape'));
  tree = h.render(() => mod.TerminalBlockTimelineRail(props));
  assert.equal(h.byTestId(tree, 'terminal-block-preview-2'), null);

  // Filter: Failed only shows only #2
  h.byTestId(tree, 'terminal-blocks-filter-failed').props.onClick();
  tree = h.render(() => mod.TerminalBlockTimelineRail(props));
  assert.equal(h.byTestId(tree, 'terminal-block-item-3'), null);
  assert.ok(h.byTestId(tree, 'terminal-block-item-2'));
  assert.equal(h.byTestId(tree, 'terminal-block-item-1'), null);

  // 1-click Diagnose Failed Command dispatches to onDiagnoseBlock
  h.byTestId(tree, 'terminal-block-diagnose-btn-2').props.onClick();
  tree = h.render(() => mod.TerminalBlockTimelineRail(props));
  assert.equal(diagnosed.length, 1);
  assert.equal(diagnosed[0].seq, 2);
  assert.equal(diagnosed[0].exitCode, 137);
  assert.ok(diagnosed[0].bytes <= 4096);
  assert.ok(!diagnosed[0].promptText.includes('acf_raw_secret_556677'));
  assert.ok(!diagnosed[0].promptText.includes('raw_bearer_secret_abc12345'));
  assert.ok(h.byTestId(tree, 'terminal-block-sent-feedback'));

  h.unmount();

  // Fallback to requestWorkbenchPrefill when onDiagnoseBlock is omitted
  const h2 = createHooksHarness();
  const mod2 = loadBlockTimelineRail(h2.reactShim, 'zh', fallbackPrefills);
  const tree2 = h2.render(() =>
    mod2.TerminalBlockTimelineRail({
      blocks: SAMPLE_BLOCKS,
      tabLabel: 'Terminal 2',
      locale: 'zh',
    }),
  );
  h2.byTestId(tree2, 'terminal-blocks-diagnose-latest-btn').props.onClick();
  assert.equal(fallbackPrefills.length, 1);
  assert.equal(fallbackPrefills[0].source, 'terminal-block');
  assert.ok(fallbackPrefills[0].prompt.includes('请帮我排查失败的终端命令块'));
  assert.ok(!fallbackPrefills[0].prompt.includes('raw_bearer_secret_abc12345'));
  assert.ok(gitHunkParser.utf8ByteLength(fallbackPrefills[0].prompt) <= 4096);
  h2.unmount();
});

// ============================================================================
// SECTION 5: Static Design System, Layer Boundary, Motion, Offline & i18n Guards
// ============================================================================

await check('Static guards: pure renderer (zero main/ imports), zero AntD, zero hex colors, zero transition-all, reduced-motion, zero eslint-disable, zero any, offline-only, ZH/EN parity', () => {
  const ownedComponents = [
    'src/renderer/local-agent/components/GitWorktreeSwitcherDrawer.tsx',
    'src/renderer/local-agent/components/TerminalBlockTimelineRail.tsx',
  ];

  for (const rel of ownedComponents) {
    const src = fs.readFileSync(path.join(DESKTOP_ROOT, rel), 'utf8');
    assert.ok(!/from\s+['"][^'"]*\/main\//.test(src), `${rel} must NOT import from main/`);
    assert.ok(!/from\s+['"](?:antd|@ant-design\/)/.test(src), `${rel} must NOT import AntD`);
    assert.ok(!/\btransition-all\b/.test(src), `${rel} must NOT use transition-all`);
    assert.ok(!/transition\s*:\s*all\b/i.test(src), `${rel} must NOT use transition: all`);
    assert.ok(src.includes('motion-reduce:transition-none'), `${rel} must include motion-reduce:transition-none`);
    assert.ok(src.includes('motion-reduce:animate-none'), `${rel} must include motion-reduce:animate-none`);
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(src), `${rel} must NOT contain hardcoded hex colors`);
    assert.ok(!/\bbg-white\b|\bbg-black\b|\btext-white\b|\btext-black\b/.test(src), `${rel} must use semantic tokens only`);
    assert.ok(!/eslint-disable/.test(src), `${rel} must NOT contain eslint-disable (renderer noInlineConfig)`);
    assert.ok(!/:\s*any\b|\bas\s+any\b/.test(src), `${rel} must NOT use explicit any`);
    assert.ok(!/\bfetch\s*\(/.test(src), `${rel} must remain offline (no fetch)`);
    assert.ok(!/\bXMLHttpRequest\b/.test(src), `${rel} must remain offline (no XHR)`);
    assert.ok(src.includes('getRendererLocale'), `${rel} must resolve locale via getRendererLocale()`);
  }

  // Bilingual ZH / EN copy key parity
  assert.deepEqual(
    Object.keys(worktreeMod.GIT_WORKTREE_SWITCHER_TEXTS.zh).sort(),
    Object.keys(worktreeMod.GIT_WORKTREE_SWITCHER_TEXTS.en).sort(),
    'GitWorktreeSwitcherDrawer ZH/EN text keys must match 1:1',
  );
  assert.deepEqual(
    Object.keys(worktreeMod.GIT_WORKTREE_SWITCHER_TEXTS.zh.branchErrors).sort(),
    Object.keys(worktreeMod.GIT_WORKTREE_SWITCHER_TEXTS.en.branchErrors).sort(),
    'GitWorktreeSwitcherDrawer branchErrors ZH/EN keys must match 1:1',
  );
  assert.deepEqual(
    Object.keys(worktreeMod.GIT_WORKTREE_SWITCHER_TEXTS.zh.slugErrors).sort(),
    Object.keys(worktreeMod.GIT_WORKTREE_SWITCHER_TEXTS.en.slugErrors).sort(),
    'GitWorktreeSwitcherDrawer slugErrors ZH/EN keys must match 1:1',
  );
  assert.deepEqual(
    Object.keys(railMod.TERMINAL_BLOCK_RAIL_TEXTS.zh).sort(),
    Object.keys(railMod.TERMINAL_BLOCK_RAIL_TEXTS.en).sort(),
    'TerminalBlockTimelineRail ZH/EN text keys must match 1:1',
  );
});

console.log(`\nPASS: ${passed} checks passed in desktop-worktree-and-blocks-ui.selftest.mjs`);
