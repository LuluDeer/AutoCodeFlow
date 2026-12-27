#!/usr/bin/env node
/**
 * AutoCodeFlow Desktop — Wave 55 DESKTOP-4 MRU Session & Workspace Switcher Overlay (R14 #7)
 * Self-contained Node ESM verification test (zero Electron, zero network).
 *
 * Run:
 *   node apps/executor-desktop/tests/mru-session-switcher.selftest.mjs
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
  'src/renderer/components/MruSessionSwitcherOverlay.tsx',
);
const CSS_PATH = resolve(
  desktopRoot,
  'src/renderer/components/mru-session-switcher.css',
);

function makeLucideStub() {
  return new Proxy(
    {},
    {
      get(_target, prop) {
        return function LucideIconStub(props) {
          return React.createElement('svg', {
            'data-icon': String(prop),
            'aria-hidden': props?.['aria-hidden'] ?? 'true',
          });
        };
      },
    },
  );
}

function makeUiStub() {
  const cn = (...parts) => parts.filter(Boolean).join(' ');
  return {
    cn,
    Kbd: ({ children, ...rest }) => React.createElement('kbd', { 'data-ui': 'kbd', ...rest }, children),
    shouldDismissOnEscape: (event, open) =>
      Boolean(open && event && event.key === 'Escape' && !event.defaultPrevented && !event.isComposing),
  };
}

function loadMruModule(locale = 'zh') {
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
    react: React,
    'lucide-react': makeLucideStub(),
    '../i18n': {
      getRendererLocale: () => locale,
    },
    '../ui': makeUiStub(),
    './mru-session-switcher.css': {},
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
    setItem(key, val) {
      store.set(key, String(val));
    },
  };
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

const mru = loadMruModule('zh');

// ============================================================================
// 1. pushMruEntry & Stack Management Edge Cases
// ============================================================================

await test('pushMruEntry deduplicates by id, moves latest to index 0, and stays immutable', () => {
  const baseNow = 1_750_000_000_000;
  const s1 = { id: 'session:1', title: 'Auth Refactor', kind: 'session', lastUsedAt: baseNow - 30_000 };
  const s2 = { id: 'workspace:/repo/api', title: 'api', kind: 'workspace', workspacePath: '/repo/api', lastUsedAt: baseNow - 20_000 };
  const s3 = { id: 'execution:ex-9', title: 'Nightly Regression', kind: 'execution', lastUsedAt: baseNow - 10_000 };

  const initial = Object.freeze([Object.freeze(s3), Object.freeze(s2), Object.freeze(s1)]);
  const pushed = mru.pushMruEntry(initial, {
    id: 'session:1',
    title: 'Auth Refactor (Updated)',
    kind: 'session',
    status: 'running',
    lastUsedAt: baseNow,
  });

  assert.equal(pushed.length, 3);
  assert.equal(pushed[0].id, 'session:1');
  assert.equal(pushed[0].title, 'Auth Refactor (Updated)');
  assert.equal(pushed[0].status, 'running');
  assert.deepEqual(
    pushed.map((e) => e.id),
    ['session:1', 'execution:ex-9', 'workspace:/repo/api'],
  );
  // Original stack untouched
  assert.equal(initial[0].id, 'execution:ex-9');
  assert.equal(initial[2].title, 'Auth Refactor');
});

await test('pushMruEntry preserves pinned flag on revisit and protects pinned entries from tail eviction', () => {
  let stack = [];
  // Push 5 entries, pin the very oldest two (e1, e2)
  for (let i = 1; i <= 5; i += 1) {
    stack = mru.pushMruEntry(
      stack,
      { id: `item:${i}`, title: `Item ${i}`, kind: 'session', pinned: i <= 2, lastUsedAt: i * 1000 },
      5,
    );
  }
  // Order is now [item:5, item:4, item:3, item:2 (pinned), item:1 (pinned)]
  assert.deepEqual(
    stack.map((e) => e.id),
    ['item:5', 'item:4', 'item:3', 'item:2', 'item:1'],
  );

  // Push item:6 with maxEntries = 5 -> must evict item:3 (oldest unpinned), NOT item:1 or item:2!
  const afterEvict = mru.pushMruEntry(
    stack,
    { id: 'item:6', title: 'Item 6', kind: 'playbook', lastUsedAt: 6000 },
    5,
  );
  assert.equal(afterEvict.length, 5);
  assert.equal(afterEvict[0].id, 'item:6');
  assert.ok(afterEvict.some((e) => e.id === 'item:1' && e.pinned), 'pinned item:1 must be preserved');
  assert.ok(afterEvict.some((e) => e.id === 'item:2' && e.pinned), 'pinned item:2 must be preserved');
  assert.ok(!afterEvict.some((e) => e.id === 'item:3'), 'oldest unpinned item:3 should be evicted');

  // Revisiting pinned item:1 without passing `pinned` inherits `pinned: true` and moves to index 0
  const revisited = mru.pushMruEntry(
    afterEvict,
    { id: 'item:1', title: 'Item 1 Revisited', kind: 'session', lastUsedAt: 7000 },
    5,
  );
  assert.equal(revisited[0].id, 'item:1');
  assert.equal(revisited[0].pinned, true);

  // Explicit `pinned: false` clears pin cleanly
  const unpinned = mru.pushMruEntry(
    revisited,
    { id: 'item:1', title: 'Item 1 Unpinned', kind: 'session', pinned: false, lastUsedAt: 8000 },
    5,
  );
  assert.equal(unpinned[0].pinned, false);
});

await test('pushMruEntry handles default maxEntries=30, maxEntries=0, blank id, and toggle/remove/storage helpers', () => {
  let stack = [];
  for (let i = 1; i <= 35; i += 1) {
    stack = mru.pushMruEntry(stack, { id: `s-${i}`, title: `Session ${i}`, kind: 'session', lastUsedAt: i });
  }
  assert.equal(stack.length, 30, 'default maxEntries must cap stack at 30');
  assert.equal(stack[0].id, 's-35');
  assert.equal(stack[29].id, 's-6');

  assert.deepEqual(mru.pushMruEntry(stack, { id: 'x', title: 'X', kind: 'session' }, 0), []);
  assert.equal(mru.pushMruEntry(stack, { id: '   ', title: 'Blank', kind: 'session' }).length, 30);

  const toggled = mru.toggleMruPin(stack.slice(0, 3), 's-34');
  assert.equal(toggled.find((e) => e.id === 's-34')?.pinned, true);
  const removed = mru.removeMruEntry(toggled, 's-35');
  assert.equal(removed.length, 2);
  assert.ok(!removed.some((e) => e.id === 's-35'));

  const storage = makeMemoryStorage();
  mru.saveMruStack(toggled, storage);
  const loaded = mru.loadMruStack(storage);
  assert.equal(loaded.length, 3);
  assert.equal(loaded[1].pinned, true);

  // Corrupt JSON recovers safely to []
  const corrupt = makeMemoryStorage({ [mru.MRU_STORAGE_KEY]: '{broken-json' });
  assert.deepEqual(mru.loadMruStack(corrupt), []);
});

// ============================================================================
// 2. rankMruEntries & Fuzzy Subsequence / Prefix Scorer
// ============================================================================

await test('rankMruEntries empty query boosts pinned and activeStreaming while keeping MRU order per tier', () => {
  const entries = [
    { id: 'idle-newest', title: 'Idle Newest', kind: 'session', status: 'idle', lastUsedAt: 5000 },
    { id: 'idle-older', title: 'Idle Older', kind: 'workspace', status: 'idle', lastUsedAt: 4000 },
    { id: 'streaming-only', title: 'Streaming Task', kind: 'session', status: 'running', activeStreaming: true, lastUsedAt: 3000 },
    { id: 'pinned-only', title: 'Pinned Workspace', kind: 'workspace', pinned: true, lastUsedAt: 2000 },
    { id: 'pinned-streaming', title: 'Pinned Live Agent', kind: 'session', pinned: true, activeStreaming: true, status: 'running', lastUsedAt: 1000 },
  ];

  const ranked = mru.rankMruEntries(entries, '');
  assert.deepEqual(
    ranked.map((r) => r.entry.id),
    ['pinned-streaming', 'pinned-only', 'streaming-only', 'idle-newest', 'idle-older'],
  );
  assert.ok(ranked[0].score > ranked[1].score);
  assert.ok(ranked[1].score > ranked[2].score);
  assert.ok(ranked[2].score > ranked[3].score);
  assert.ok(ranked[3].score > ranked[4].score);
});

await test('fuzzyScoreField enforces strict relevance hierarchy and optimal word-boundary subsequence', () => {
  const exact = mru.fuzzyScoreField('deploy', 'deploy');
  const prefix = mru.fuzzyScoreField('deploy-prod-api', 'deploy');
  const wordBoundary = mru.fuzzyScoreField('run-deploy-gate', 'deploy');
  const midSubstr = mru.fuzzyScoreField('redeploying', 'deploy');
  const subseq = mru.fuzzyScoreField('Debug Elastic Pipeline Layout Yield', 'deploy');

  assert.ok(exact && prefix && wordBoundary && midSubstr && subseq);
  assert.ok(exact.score > prefix.score, 'exact > prefix');
  assert.ok(prefix.score > wordBoundary.score, 'prefix > word-boundary substring');
  assert.ok(wordBoundary.score > midSubstr.score, 'word-boundary > mid-word substring');
  assert.ok(midSubstr.score > subseq.score, 'substring > fuzzy subsequence');

  // Optimal camelCase / word-boundary subsequence: "mss" in "MRU Session Switcher" picks M(0), S(4), S(12)
  const acronym = mru.fuzzyScoreField('MRU Session Switcher', 'mss');
  assert.ok(acronym);
  assert.deepEqual(acronym.indices, [0, 4, 12]);

  // Non-matching query returns null
  assert.equal(mru.fuzzyScoreField('AutoCodeFlow', 'zzz'), null);
});

await test('rankMruEntries matches title, workspacePath, employeeName, kind (EN & ZH), multi-token, and boosts pinned/streaming', () => {
  const entries = [
    {
      id: 's-prefix',
      title: 'Gateway Retry Policy',
      kind: 'session',
      workspacePath: '/Users/dev/repos/core-gateway',
      employeeName: 'Lin Kai',
      status: 'idle',
      lastUsedAt: 5000,
    },
    {
      id: 's-subseq',
      title: 'Fix GRPC Worker Timeout',
      kind: 'session',
      workspacePath: '/Users/dev/repos/edge-proxy',
      employeeName: 'Alice Chen',
      status: 'running',
      activeStreaming: true,
      lastUsedAt: 4000,
    },
    {
      id: 'ws-win',
      title: 'Billing Monorepo',
      kind: 'workspace',
      workspacePath: 'C:\\Work\\payments-ledger\\',
      lastUsedAt: 3000,
    },
    {
      id: 'ex-1',
      title: 'DB Migration Check',
      kind: 'execution',
      status: 'waiting-approval',
      workspacePath: '/Users/dev/repos/db-ops',
      employeeName: 'SRE Bot',
      lastUsedAt: 2000,
    },
    {
      id: 'pb-1',
      title: 'On-Call Incident Warroom',
      kind: 'playbook',
      pinned: true,
      lastUsedAt: 1000,
    },
  ];

  // Title prefix beats subsequence
  const byTitle = mru.rankMruEntries(entries, 'gate');
  assert.equal(byTitle[0].entry.id, 's-prefix');
  assert.ok(byTitle[0].titleMatchIndices.length === 4);

  // Fuzzy subsequence matches "gwrt" -> Gateway Retry or GRPC Worker Timeout
  const bySubseq = mru.rankMruEntries(entries, 'gwr');
  assert.ok(bySubseq.some((r) => r.entry.id === 's-subseq'));

  // Workspace path basename matching (Windows path!)
  const byWorkspace = mru.rankMruEntries(entries, 'payments-ledger');
  assert.equal(byWorkspace.length, 1);
  assert.equal(byWorkspace[0].entry.id, 'ws-win');
  assert.ok(byWorkspace[0].matchedFields.includes('workspace'));

  // Employee name matching (ranks #1 above any incidental subsequence hit; full name matches uniquely)
  const byEmployee = mru.rankMruEntries(entries, 'alice');
  assert.ok(byEmployee.length >= 1);
  assert.equal(byEmployee[0].entry.id, 's-subseq');
  assert.ok(byEmployee[0].matchedFields.includes('employee'));
  const byEmployeeFull = mru.rankMruEntries(entries, 'alice chen');
  assert.equal(byEmployeeFull.length, 1);
  assert.equal(byEmployeeFull[0].entry.id, 's-subseq');

  // Kind matching (EN & ZH aliases)
  assert.equal(mru.rankMruEntries(entries, 'playbook')[0].entry.id, 'pb-1');
  assert.equal(mru.rankMruEntries(entries, '剧本')[0].entry.id, 'pb-1');
  assert.equal(mru.rankMruEntries(entries, 'execution')[0].entry.id, 'ex-1');
  assert.equal(mru.rankMruEntries(entries, '工作区')[0].entry.id, 'ws-win');

  // Multi-token cross-field query: employee + title
  const multi = mru.rankMruEntries(entries, 'sre migration');
  assert.equal(multi.length, 1);
  assert.equal(multi[0].entry.id, 'ex-1');

  // Kind filter narrows results cleanly
  const onlySessions = mru.rankMruEntries(entries, '', 'session');
  assert.equal(onlySessions.length, 2);
  assert.ok(onlySessions.every((r) => r.entry.kind === 'session'));

  // Pinned & activeStreaming boost tie-breaking on identical match quality
  const tied = [
    { id: 'plain', title: 'Release Checklist', kind: 'session', lastUsedAt: 3000 },
    { id: 'live', title: 'Release Checklist', kind: 'session', activeStreaming: true, lastUsedAt: 2000 },
    { id: 'pinned', title: 'Release Checklist', kind: 'session', pinned: true, lastUsedAt: 1000 },
  ];
  const rankedTied = mru.rankMruEntries(tied, 'release');
  assert.deepEqual(
    rankedTied.map((r) => r.entry.id),
    ['pinned', 'live', 'plain'],
  );
});

// ============================================================================
// 3. computeCycleIndex, Quick-Switch Initial Selection & Hold-Release Logic
// ============================================================================

await test('computeCycleIndex wraps cleanly in both directions and handles boundary lengths', () => {
  // Forward wrap
  assert.equal(mru.computeCycleIndex(0, 4, 'next'), 1);
  assert.equal(mru.computeCycleIndex(3, 4, 'next'), 0);
  assert.equal(mru.computeCycleIndex(3, 4, 1), 0);

  // Backward wrap
  assert.equal(mru.computeCycleIndex(0, 4, 'prev'), 3);
  assert.equal(mru.computeCycleIndex(2, 4, 'prev'), 1);
  assert.equal(mru.computeCycleIndex(0, 4, -1), 3);

  // Empty & singleton
  assert.equal(mru.computeCycleIndex(0, 0, 'next'), -1);
  assert.equal(mru.computeCycleIndex(0, 0, 'prev'), -1);
  assert.equal(mru.computeCycleIndex(0, -3, 'next'), -1);
  assert.equal(mru.computeCycleIndex(0, 1, 'next'), 0);
  assert.equal(mru.computeCycleIndex(0, 1, 'prev'), 0);

  // Negative & out-of-range recovery
  assert.equal(mru.computeCycleIndex(-1, 4, 'next'), 0);
  assert.equal(mru.computeCycleIndex(-1, 4, 'prev'), 3);
  assert.equal(mru.computeCycleIndex(99, 3, 'next'), 0);
  assert.equal(mru.computeCycleIndex(99, 3, 'prev'), 1);
});

await test('computeInitialSelectionIndex & shouldCommitOnModifierRelease govern Ctrl/Alt+Tab quick switching', () => {
  assert.equal(mru.computeInitialSelectionIndex(0, 'quick-switch'), -1);
  assert.equal(mru.computeInitialSelectionIndex(1, 'quick-switch'), 0);
  assert.equal(mru.computeInitialSelectionIndex(4, 'quick-switch'), 1, 'quick-switch starts on previous entry');
  assert.equal(mru.computeInitialSelectionIndex(4, 'search'), 0, 'search starts on top entry');

  assert.equal(mru.shouldCommitOnModifierRelease('Control', 'Control', true), true);
  assert.equal(mru.shouldCommitOnModifierRelease('Alt', 'Alt', true), true);
  assert.equal(mru.shouldCommitOnModifierRelease('Meta', 'Meta', true), true);
  assert.equal(mru.shouldCommitOnModifierRelease('Shift', 'Control', true), false);
  assert.equal(mru.shouldCommitOnModifierRelease('Control', 'Control', false), false);
});

await test('extractWorkspaceBasename, formatRelativeLastUsed, and mruOptionId handle edge cases', () => {
  assert.equal(mru.extractWorkspaceBasename('/Users/zou/project/AutoCodeFlow///'), 'AutoCodeFlow');
  assert.equal(mru.extractWorkspaceBasename('C:\\Users\\Dev\\MyRepo\\'), 'MyRepo');
  assert.equal(mru.extractWorkspaceBasename('/'), '/');
  assert.equal(mru.extractWorkspaceBasename('C:\\'), 'C:/');
  assert.equal(mru.extractWorkspaceBasename(''), '');
  assert.equal(mru.extractWorkspaceBasename(undefined), '');

  const now = 1_750_000_000_000;
  assert.equal(mru.formatRelativeLastUsed(now - 10_000, now, 'en'), 'just now');
  assert.equal(mru.formatRelativeLastUsed(now - 10_000, now, 'zh'), '刚刚');
  assert.equal(mru.formatRelativeLastUsed(now - 5 * 60_000, now, 'en'), '5m ago');
  assert.equal(mru.formatRelativeLastUsed(now - 5 * 60_000, now, 'zh'), '5分钟前');
  assert.equal(mru.formatRelativeLastUsed(now - 3 * 3_600_000, now, 'en'), '3h ago');
  assert.equal(mru.formatRelativeLastUsed(now - 2 * 86_400_000, now, 'zh'), '2天前');
  assert.equal(mru.formatRelativeLastUsed(now - 14 * 86_400_000, now, 'en'), '2w ago');
  assert.equal(mru.formatRelativeLastUsed(now - 65 * 86_400_000, now, 'en'), '2mo ago');
  assert.equal(mru.formatRelativeLastUsed(undefined, now, 'en'), '');

  assert.equal(mru.mruOptionId('workspace:/Users/a b/repo'), 'acf-mru-opt-workspace__Users_a_b_repo');
});

// ============================================================================
// 4. Component SSR Render, Accessibility & Visual Contract
// ============================================================================

await test('MruSessionSwitcherOverlay renders accessible dialog, listbox, status dots, badges, timestamps, and pin controls', () => {
  const now = 1_750_000_000_000;
  const entries = [
    {
      id: 'session:live-1',
      title: 'Investigate Prod 502 Spike',
      kind: 'session',
      status: 'running',
      activeStreaming: true,
      workspacePath: '/Users/dev/repos/edge-gateway',
      employeeName: 'On-Call SRE',
      lastUsedAt: now - 15_000,
      pinned: true,
    },
    {
      id: 'exec:approve-2',
      title: 'Apply Prod Terraform Plan',
      kind: 'execution',
      status: 'waiting-approval',
      pendingCount: 2,
      workspacePath: '/Users/dev/repos/infra-tf',
      lastUsedAt: now - 4 * 60_000,
    },
    {
      id: 'ws:main-3',
      title: 'AutoCodeFlow Desktop',
      kind: 'workspace',
      status: 'idle',
      workspacePath: '/Users/dev/AutoCodeFlow',
      lastUsedAt: now - 2 * 3_600_000,
    },
    {
      id: 'pb:fail-4',
      title: 'Release Gate Preflight',
      kind: 'playbook',
      status: 'error',
      lastUsedAt: now - 3 * 86_400_000,
    },
  ];

  // Closed renders nothing
  const closedMarkup = ReactDOMServer.renderToStaticMarkup(
    React.createElement(mru.MruSessionSwitcherOverlay, {
      open: false,
      onOpenChange: () => {},
      entries,
      onSelect: () => {},
    }),
  );
  assert.equal(closedMarkup, '');

  // Open in search mode (EN)
  const searchMarkup = ReactDOMServer.renderToStaticMarkup(
    React.createElement(mru.MruSessionSwitcherOverlay, {
      open: true,
      onOpenChange: () => {},
      entries,
      activeEntryId: 'session:live-1',
      onSelect: () => {},
      onTogglePin: () => {},
      openMode: 'search',
      locale: 'en',
      now,
    }),
  );

  // Dialog & Listbox ARIA contract
  assert.ok(searchMarkup.includes('role="dialog"'));
  assert.ok(searchMarkup.includes('aria-modal="true"'));
  assert.ok(searchMarkup.includes('role="combobox"'));
  assert.ok(searchMarkup.includes('aria-controls="acf-mru-switcher-listbox"'));
  assert.ok(searchMarkup.includes(`aria-activedescendant="${mru.mruOptionId('session:live-1')}"`));
  assert.ok(searchMarkup.includes('role="listbox"'));
  assert.ok(searchMarkup.includes('role="option"'));

  // All 4 statuses rendered
  assert.ok(searchMarkup.includes('data-status="running"'));
  assert.ok(searchMarkup.includes('data-status="waiting-approval"'));
  assert.ok(searchMarkup.includes('data-status="idle"'));
  assert.ok(searchMarkup.includes('data-status="error"'));
  assert.ok(searchMarkup.includes('acf-mru-status-pulse'));

  // All 4 kinds, workspace basename pill, employee pill, relative timestamps, current & approval pills, pin state
  assert.ok(searchMarkup.includes('data-entry-kind="session"'));
  assert.ok(searchMarkup.includes('data-entry-kind="execution"'));
  assert.ok(searchMarkup.includes('data-entry-kind="workspace"'));
  assert.ok(searchMarkup.includes('data-entry-kind="playbook"'));
  assert.ok(searchMarkup.includes('edge-gateway'));
  assert.ok(searchMarkup.includes('On-Call SRE'));
  assert.ok(searchMarkup.includes('just now'));
  assert.ok(searchMarkup.includes('4m ago'));
  assert.ok(searchMarkup.includes('2 approvals'));
  assert.ok(searchMarkup.includes('data-pinned="true"'));
  assert.ok(searchMarkup.includes('data-pinned="false"'));
  assert.ok(searchMarkup.includes('Current'));

  // Quick-switch mode (ZH) starts highlighted on index 1 and shows hold-release badge
  const quickSwitchMarkup = ReactDOMServer.renderToStaticMarkup(
    React.createElement(mru.MruSessionSwitcherOverlay, {
      open: true,
      onOpenChange: () => {},
      entries,
      onSelect: () => {},
      openMode: 'quick-switch',
      holdModifier: 'Control',
      locale: 'zh',
      now,
    }),
  );
  assert.ok(quickSwitchMarkup.includes('data-testid="mru-hold-release-badge"'));
  assert.ok(quickSwitchMarkup.includes('松开 Ctrl 立即切换'));
  assert.ok(quickSwitchMarkup.includes(`aria-activedescendant="${mru.mruOptionId('exec:approve-2')}"`));

  // Fuzzy highlight markup when initialQuery is supplied
  const queryMarkup = ReactDOMServer.renderToStaticMarkup(
    React.createElement(mru.MruSessionSwitcherOverlay, {
      open: true,
      onOpenChange: () => {},
      entries,
      onSelect: () => {},
      initialQuery: 'terraform',
      locale: 'en',
      now,
    }),
  );
  assert.ok(queryMarkup.includes('data-testid="mru-title-hit"'));
  assert.ok(queryMarkup.includes('1 match'));

  // Empty state renders reset CTA on unmatched query
  const emptyMatchMarkup = ReactDOMServer.renderToStaticMarkup(
    React.createElement(mru.MruSessionSwitcherOverlay, {
      open: true,
      onOpenChange: () => {},
      entries,
      onSelect: () => {},
      initialQuery: 'no-such-session-xyz',
      locale: 'en',
      now,
    }),
  );
  assert.ok(emptyMatchMarkup.includes('data-testid="mru-empty-state"'));
  assert.ok(emptyMatchMarkup.includes('data-testid="mru-reset-filter"'));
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

  // Zero AntD imports, zero eslint-disable inline configs, zero explicit any
  assert.ok(!/from\s+['"](?:antd|@ant-design\/)/.test(tsx), 'TSX must not import antd');
  assert.ok(!/eslint-disable/.test(tsx), 'TSX must not use inline eslint-disable directives');
  assert.ok(!/:\s*any\b|\bas\s+any\b/.test(tsx), 'TSX must not use explicit any');
});

console.log(`\nmru-session-switcher.selftest: ${passed} tests passed`);
