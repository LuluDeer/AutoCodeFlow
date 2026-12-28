#!/usr/bin/env node
/**
 * AutoCodeFlow Desktop — Local File-Watch Automation Triggers Self-Test
 *
 * Self-contained Node ESM verification covering:
 *  1. Pure engine (`file-watch-triggers-pure.ts`): ReDoS-safe glob matching,
 *     path-traversal / root / sensitive-dir guard, clamping, debounce/cooldown,
 *     hourly token-bucket rate limiter, single-pass payload rendering.
 *  2. Stateful manager (`file-watch-triggers.ts`): deterministic fake watcher +
 *     fake clock/timers lifecycle (`startRule`, `stopRule`, `syncRules`, `disposeAll`),
 *     debounce coalescing, cooldown & hourly quota enforcement, `simulateEvent` dry-run,
 *     bounded 100-entry ring buffer, error isolation, plus a real `fs.watch` temp-dir smoke test.
 *  3. Drawer component (`FileWatchTriggersDrawer.tsx`): SSR render in zh & en,
 *     exported storage/dry-run helpers, and static design-system / i18n hygiene checks.
 *
 * Run via:
 *   node apps/executor-desktop/tests/file-watch-triggers.selftest.mjs
 */

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DESKTOP_ROOT = path.resolve(__dirname, '..');
const requireFromDesktop = createRequire(path.join(DESKTOP_ROOT, 'package.json'));

const ts = requireFromDesktop('typescript');
const React = requireFromDesktop('react');
const ReactDOMServer = requireFromDesktop('react-dom/server');

const PURE_PATH = path.join(
  DESKTOP_ROOT,
  'src/main/local-triggers/file-watch-triggers-pure.ts',
);
const MANAGER_PATH = path.join(
  DESKTOP_ROOT,
  'src/main/local-triggers/file-watch-triggers.ts',
);
const DRAWER_PATH = path.join(
  DESKTOP_ROOT,
  'src/renderer/components/FileWatchTriggersDrawer.tsx',
);

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

function loadTsModule(filePath, extraDeps = {}, jsx = false) {
  const source = fs.readFileSync(filePath, 'utf8');
  const transpiled = ts.transpileModule(source, {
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
    if (Object.prototype.hasOwnProperty.call(extraDeps, spec)) {
      return extraDeps[spec];
    }
    if (spec.startsWith('node:')) {
      return requireFromDesktop(spec);
    }
    throw new Error(`Unexpected require "${spec}" while loading ${path.basename(filePath)}`);
  };

  new Function('exports', 'module', 'require', '__filename', '__dirname', 'process', transpiled)(
    mod.exports,
    mod,
    customRequire,
    filePath,
    path.dirname(filePath),
    process,
  );
  return mod.exports;
}

function makeFakeClockAndTimers(initialMs = 1_760_000_000_000) {
  let nowMs = initialMs;
  let nextId = 1;
  const timers = new Map();

  return {
    now: () => nowMs,
    setNow: (ms) => {
      nowMs = ms;
    },
    setTimer: (fn, delayMs) => {
      const id = nextId++;
      timers.set(id, { fn, dueAt: nowMs + Math.max(0, delayMs) });
      return id;
    },
    clearTimer: (id) => {
      timers.delete(id);
    },
    advanceBy: (deltaMs) => {
      nowMs += deltaMs;
      while (true) {
        let earliestId = null;
        let earliest = null;
        for (const [id, t] of timers.entries()) {
          if (t.dueAt <= nowMs && (!earliest || t.dueAt < earliest.dueAt)) {
            earliestId = id;
            earliest = t;
          }
        }
        if (earliestId === null || !earliest) break;
        timers.delete(earliestId);
        earliest.fn();
      }
    },
    pendingCount: () => timers.size,
  };
}

function makeFakeWatchFactory() {
  const watchers = [];
  const factory = (watchDir, options, listener, onError) => {
    const entry = {
      watchDir,
      options,
      closed: false,
      emit: (eventType, filename) => {
        if (!entry.closed) listener(eventType, filename);
      },
      emitStaleEvenIfClosed: (eventType, filename) => {
        listener(eventType, filename);
      },
      emitError: (err) => {
        onError(err);
      },
      close: () => {
        entry.closed = true;
      },
    };
    watchers.push(entry);
    return {
      close: entry.close,
      on: () => undefined,
    };
  };
  return { factory, watchers };
}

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
    Badge: ({ children, tone, size, ...rest }) =>
      React.createElement(
        'span',
        { 'data-ui': 'badge', 'data-tone': tone, 'data-size': size, ...rest },
        children,
      ),
    Button: ({ children, variant, size, loading: _loading, ...rest }) =>
      React.createElement(
        'button',
        { 'data-ui': 'button', 'data-variant': variant, 'data-size': size, ...rest },
        children,
      ),
    Dialog: ({ open, children }) =>
      open ? React.createElement('div', { 'data-ui': 'dialog', 'data-open': 'true' }, children) : null,
    SheetContent: ({ children, side, ...rest }) =>
      React.createElement('section', { 'data-ui': 'sheet-content', 'data-side': side, ...rest }, children),
    DialogTitle: ({ children, ...rest }) =>
      React.createElement('h2', { 'data-ui': 'dialog-title', ...rest }, children),
    DialogDescription: ({ children, ...rest }) =>
      React.createElement('p', { 'data-ui': 'dialog-description', ...rest }, children),
    Field: ({ label, hint, children }) =>
      React.createElement('div', { 'data-ui': 'field' }, label, children, hint),
    Input: ({ inputSize: _s, invalid: _i, ...rest }) =>
      React.createElement('input', { 'data-ui': 'input', ...rest }),
    NativeSelect: ({ selectSize: _s, invalid: _i, children, ...rest }) =>
      React.createElement('select', { 'data-ui': 'select', ...rest }, children),
    Textarea: ({ invalid: _i, ...rest }) =>
      React.createElement('textarea', { 'data-ui': 'textarea', ...rest }),
    Switch: ({ checked, onCheckedChange: _onChange, ...rest }) =>
      React.createElement('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked ? 'true' : 'false',
        'data-ui': 'switch',
        ...rest,
      }),
    StatusDot: ({ tone, pulse }) =>
      React.createElement('span', {
        'data-ui': 'status-dot',
        'data-tone': tone,
        'data-pulse': String(Boolean(pulse)),
      }),
    Separator: () => React.createElement('hr', { 'data-ui': 'separator' }),
  };
}

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      map.set(k, String(v));
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

const pure = loadTsModule(PURE_PATH);
const managerMod = loadTsModule(MANAGER_PATH, {
  './file-watch-triggers-pure': pure,
});

console.log('Running file-watch-triggers selftest...');

/* ============================================================================
 * 1. Pure Engine Tests
 * ========================================================================== */

await test('pure: glob matching supports **, *, ?, char classes, simple braces, and separators', () => {
  assert.equal(pure.matchGlob('**/*.log', 'app.log'), true);
  assert.equal(pure.matchGlob('**/*.log', 'logs/2026/service/error.log'), true);
  assert.equal(pure.matchGlob('**/*.log', 'logs\\win\\error.log'), true);
  assert.equal(pure.matchGlob('**/*.log', 'logs/app.txt'), false);

  assert.equal(pure.matchGlob('*.csv', 'orders.csv'), true);
  assert.equal(pure.matchGlob('*.csv', 'nested/orders.csv'), false);

  assert.equal(pure.matchGlob('report-?.{csv,tsv}', 'report-1.csv'), true);
  assert.equal(pure.matchGlob('report-?.{csv,tsv}', 'report-a.tsv'), true);
  assert.equal(pure.matchGlob('report-?.{csv,tsv}', 'report-12.csv'), false);

  assert.equal(pure.matchGlob('batch-[0-9][!a-z].json', 'batch-4X.json'), true);
  assert.equal(pure.matchGlob('batch-[0-9][!a-z].json', 'batch-4a.json'), false);
});

await test('pure: glob matcher is immune to ReDoS catastrophic backtracking', () => {
  const evilPattern = 'a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*b';
  const evilInput = `${'a'.repeat(4000)}c`;
  const t0 = performance.now();
  assert.equal(pure.matchGlob(evilPattern, evilInput), false);
  const elapsed1 = performance.now() - t0;
  assert.ok(elapsed1 < 100, `segment wildcard took too long: ${elapsed1.toFixed(1)}ms`);

  const evilGlobstar = '**/*a*a*a*a*/**/*a*a*a*a*/**/*b';
  const deepPath = `${Array.from({ length: 30 }, () => 'aaaaaaa').join('/')}/c`;
  const t1 = performance.now();
  assert.equal(pure.matchGlob(evilGlobstar, deepPath), false);
  const elapsed2 = performance.now() - t1;
  assert.ok(elapsed2 < 100, `globstar wildcard took too long: ${elapsed2.toFixed(1)}ms`);
});

await test('pure: watchDir guard rejects root, Windows root, traversal, system, home root, ~/.ssh, ~/.aws', () => {
  const homeDir = '/Users/alice';
  const rejectedCases = [
    ['', 'empty'],
    ['   ', 'empty'],
    ['/', 'root_directory'],
    ['C:\\', 'root_directory'],
    ['C:/', 'root_directory'],
    ['D:\\\\', 'root_directory'],
    ['relative/folder', 'not_absolute'],
    ['C:relative', 'not_absolute'],
    ['\\\\server\\share\\logs', 'unc_path'],
    ['/Users/alice/projects/../.ssh', 'path_traversal'],
    ['C:\\Work\\proj\\..\\Windows', 'path_traversal'],
    ['~', 'home_root'],
    ['~/', 'home_root'],
    ['/Users/alice', 'home_root'],
    ['~/.ssh', 'sensitive_directory'],
    ['~/.aws', 'sensitive_directory'],
    ['~/.aws/credentials', 'sensitive_directory'],
    ['/Users/alice/.ssh', 'sensitive_directory'],
    ['/Users/alice/.ssh/keys', 'sensitive_directory'],
    ['/Users/alice/.aws', 'sensitive_directory'],
    ['/Users/alice/.gnupg', 'sensitive_directory'],
    ['C:\\Users\\alice\\.aws', 'sensitive_directory'],
    ['C:\\Users\\alice\\.ssh\\id_ed25519', 'sensitive_directory'],
    ['/etc', 'system_directory'],
    ['/etc/nginx', 'system_directory'],
    ['/System/Library', 'system_directory'],
    ['C:\\Windows\\System32', 'system_directory'],
    ['/Users/alice/proj\0bad', 'invalid_characters'],
  ];

  for (const [dir, expectedCode] of rejectedCases) {
    const res = pure.validateWatchDir(dir, { homeDir });
    assert.equal(res.ok, false, `Expected "${dir}" to be rejected`);
    assert.equal(
      res.code,
      expectedCode,
      `Expected "${dir}" code=${expectedCode}, got ${res.code} (${res.message})`,
    );
  }

  const allowedCases = [
    '/Users/alice/projects/demo',
    '~/projects/demo',
    '/tmp/acf-watch-smoke',
    '/var/folders/xx/12345/T/acf-work',
    'C:\\Work\\autocodeflow-demo',
  ];
  for (const dir of allowedCases) {
    const res = pure.validateWatchDir(dir, { homeDir });
    assert.equal(res.ok, true, `Expected "${dir}" to be accepted, got: ${JSON.stringify(res)}`);
  }
});

await test('pure: clamping bounds debounceMs (200..60000), cooldownMs (1000..3600000), maxTriggersPerHour (1..3600)', () => {
  const low = pure.normalizeTriggerRule({
    id: 'r-low',
    name: 'Low',
    enabled: true,
    watchDir: '/tmp/work',
    globPatterns: ['*.log'],
    debounceMs: 5,
    cooldownMs: 100,
    maxTriggersPerHour: 0,
    targetKind: 'sop',
    targetId: 'sop-1',
  });
  assert.equal(low.debounceMs, 200);
  assert.equal(low.cooldownMs, 1000);
  assert.equal(low.maxTriggersPerHour, 1);
  assert.deepEqual(low.ignorePatterns, ['.git/**', 'node_modules/**', '.env*']);

  const high = pure.normalizeTriggerRule({
    id: 'r-high',
    name: 'High',
    enabled: true,
    watchDir: '/tmp/work',
    globPatterns: ['*.log'],
    debounceMs: 999_999,
    cooldownMs: 99_999_999,
    maxTriggersPerHour: 999_999,
    targetKind: 'employee',
    targetId: 'emp-1',
  });
  assert.equal(high.debounceMs, 60_000);
  assert.equal(high.cooldownMs, 3_600_000);
  assert.equal(high.maxTriggersPerHour, 3_600);

  const nanRule = pure.normalizeTriggerRule({
    id: 'r-nan',
    debounceMs: Number.NaN,
    cooldownMs: Number.POSITIVE_INFINITY,
    maxTriggersPerHour: Number.NaN,
  });
  assert.equal(nanRule.debounceMs, pure.DEFAULT_DEBOUNCE_MS);
  assert.equal(nanRule.cooldownMs, pure.DEFAULT_COOLDOWN_MS);
  assert.equal(nanRule.maxTriggersPerHour, pure.DEFAULT_MAX_TRIGGERS_PER_HOUR);
});

await test('pure: default ignore patterns block .git/**, node_modules/**, and nested .env*', () => {
  const rule = pure.createDefaultTriggerRule({
    id: 'r-ign',
    watchDir: '/tmp/work',
    globPatterns: ['**/*'],
    targetId: 'sop-1',
  });

  for (const blocked of [
    '.git/HEAD',
    'sub/.git/config',
    'node_modules/pkg/index.js',
    'apps/web/node_modules/foo/bar.log',
    '.env',
    '.env.production',
    'apps/admin-api/.env.local',
  ]) {
    const ev = pure.evaluateTriggerRuleMatch(rule, blocked, 'change');
    assert.equal(ev.matched, false, `Expected "${blocked}" to be ignored`);
    assert.equal(ev.reason, 'ignored_pattern');
  }

  const traversalEv = pure.evaluateTriggerRuleMatch(rule, '../outside.log', 'change');
  assert.equal(traversalEv.matched, false);
  assert.equal(traversalEv.reason, 'invalid_path');
});

await test('pure: hourly token-bucket rate limiter enforces burst cap and smooth refill', () => {
  const limiter = new pure.HourlyTokenBucketLimiter();
  const t0 = 1_000_000;

  assert.equal(limiter.consume('r1', 3, t0).allowed, true);
  assert.equal(limiter.consume('r1', 3, t0).allowed, true);
  assert.equal(limiter.consume('r1', 3, t0).allowed, true);

  const blocked = limiter.consume('r1', 3, t0);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remainingTokens, 0);
  assert.equal(blocked.retryAfterMs, 1_200_000); // 1/3 hour = 20 min

  // Halfway through refill (10 min) still blocked
  assert.equal(limiter.peek('r1', 3, t0 + 600_000).allowed, false);

  // At 20 min, 1 token refilled
  assert.equal(limiter.consume('r1', 3, t0 + 1_200_000).allowed, true);
  assert.equal(limiter.consume('r1', 3, t0 + 1_200_000).allowed, false);

  // After 5 idle hours, capped strictly at capacity = 3
  const idlePeek = limiter.peek('r1', 3, t0 + 5 * 3_600_000);
  assert.equal(idlePeek.allowed, true);
  assert.equal(idlePeek.remainingTokens, 3);
});

await test('pure: payload template substitution is single-pass (no template injection)', () => {
  const rendered = pure.renderTriggerPayloadTemplate(
    'file={{fileName}} dir={{watchDir}} ev={{event}}',
    {
      ruleId: 'r1',
      ruleName: 'Rule',
      event: 'create',
      relativePath: 'logs/{{watchDir}}.log',
      absolutePath: '/tmp/w/logs/{{watchDir}}.log',
      watchDir: '/tmp/w',
      fileName: '{{watchDir}}.log',
      matchedPattern: '**/*.log',
      targetKind: 'sop',
      targetId: 'sop-1',
      timestamp: '2026-12-27T00:00:00.000Z',
      coalescedCount: 1,
    },
  );
  assert.equal(rendered, 'file={{watchDir}}.log dir=/tmp/w ev=create');
});

/* ============================================================================
 * 2. Stateful FileWatchTriggerManager Tests
 * ========================================================================== */

await test('manager: startRule rejects unsafe directories before touching watchFactory', () => {
  const { factory, watchers } = makeFakeWatchFactory();
  const mgr = new managerMod.FileWatchTriggerManager({
    homeDir: '/Users/tester',
    watchFactory: factory,
    onTrigger: () => undefined,
  });

  for (const unsafe of ['/', 'C:\\', '~/.ssh', '~/.aws', '/Users/tester/.ssh']) {
    const res = mgr.startRule(
      pure.createDefaultTriggerRule({
        id: `bad-${unsafe}`,
        watchDir: unsafe,
        targetId: 'sop-1',
      }),
    );
    assert.equal(res.ok, false, `Unsafe dir ${unsafe} must fail startRule`);
  }
  assert.equal(watchers.length, 0, 'watchFactory must never be called for unsafe watchDirs');
  mgr.disposeAll();
});

await test('manager: [P1-1] real symlink escape to / or ~/.ssh is rejected before creating a watcher', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-symlink-escape-'));
  const fakeHome = path.join(tmpRoot, 'fake-home');
  const fakeSsh = path.join(fakeHome, '.ssh');
  const linkToRoot = path.join(tmpRoot, 'escape-root');
  const linkToSsh = path.join(tmpRoot, 'escape-ssh');
  fs.mkdirSync(fakeSsh, { recursive: true });
  fs.symlinkSync('/', linkToRoot);
  fs.symlinkSync(fakeSsh, linkToSsh);

  const { factory, watchers } = makeFakeWatchFactory();
  const mgr = new managerMod.FileWatchTriggerManager({
    homeDir: fakeHome,
    watchFactory: factory,
    onTrigger: () => undefined,
  });

  try {
    const rootRes = mgr.startRule(
      pure.createDefaultTriggerRule({
        id: 'sym-root',
        watchDir: linkToRoot,
        targetId: 'sop-1',
      }),
    );
    assert.equal(rootRes.ok, false, 'Symlink to / must be rejected');
    assert.equal(rootRes.code, 'root_directory');

    const sshRes = mgr.startRule(
      pure.createDefaultTriggerRule({
        id: 'sym-ssh',
        watchDir: linkToSsh,
        targetId: 'sop-1',
      }),
    );
    assert.equal(sshRes.ok, false, 'Symlink to ~/.ssh must be rejected');
    assert.equal(sshRes.code, 'sensitive_directory');

    assert.equal(watchers.length, 0, 'watchFactory must never be invoked for escaped symlinks');
  } finally {
    mgr.disposeAll();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

await test('manager: debounce coalescing, cooldown suppression, and hourly rate-limit enforcement', () => {
  const clock = makeFakeClockAndTimers();
  const { factory, watchers } = makeFakeWatchFactory();
  const dispatched = [];
  const fileState = new Map([['/tmp/workspace/logs/error.log', 'file']]);

  const mgr = new managerMod.FileWatchTriggerManager({
    homeDir: '/Users/tester',
    watchFactory: factory,
    statPath: (p) => fileState.get(p) ?? 'missing',
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onTrigger: (payload) => {
      dispatched.push(payload);
    },
  });

  const rule = pure.createDefaultTriggerRule({
    id: 'rule-logs',
    name: 'Log Watcher',
    watchDir: '/tmp/workspace',
    globPatterns: ['**/*.log'],
    events: ['create', 'change', 'delete'],
    debounceMs: 500,
    cooldownMs: 3000,
    maxTriggersPerHour: 2,
    targetKind: 'sop',
    targetId: 'sop-log-triage',
  });

  const startRes = mgr.startRule(rule);
  assert.equal(startRes.ok, true);
  assert.equal(watchers.length, 1);
  const w = watchers[0];

  // Ignored files never schedule timers or dispatch
  w.emit('change', '.env.local');
  w.emit('change', '.git/HEAD');
  w.emit('change', 'node_modules/pkg/debug.log');
  assert.equal(clock.pendingCount(), 0);

  // Burst of 5 rapid events within debounce window coalesces into 1 trigger
  w.emit('rename', 'logs/error.log'); // statPath -> 'file' => 'create'
  clock.advanceBy(100);
  w.emit('change', 'logs/error.log');
  clock.advanceBy(100);
  w.emit('change', 'logs/error.log');
  clock.advanceBy(100);
  w.emit('change', 'logs/error.log');
  clock.advanceBy(100);
  w.emit('change', 'logs/error.log');
  assert.equal(dispatched.length, 0, 'Must not dispatch before debounce elapses');

  clock.advanceBy(500);
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].eventType, 'create'); // create + change preserves create
  assert.equal(dispatched[0].coalescedCount, 5);
  assert.equal(dispatched[0].relativePath, 'logs/error.log');
  assert.equal(dispatched[0].matchedPattern, '**/*.log');
  assert.equal(dispatched[0].targetId, 'sop-log-triage');

  // Event arriving during 3000ms cooldown is suppressed without consuming rate-limit token
  clock.advanceBy(500);
  w.emit('change', 'logs/error.log');
  clock.advanceBy(500); // t = +1000ms since last fire (< 3000ms cooldown)
  assert.equal(dispatched.length, 1);
  assert.equal(mgr.getRecentTriggers(1)[0].outcome, 'suppressed_cooldown');

  // Wait past cooldown -> 2nd dispatch succeeds (uses token #2 of 2)
  clock.advanceBy(2500);
  fileState.delete('/tmp/workspace/logs/error.log');
  w.emit('rename', 'logs/error.log'); // statPath -> 'missing' => 'delete'
  clock.advanceBy(500);
  assert.equal(dispatched.length, 2);
  assert.equal(dispatched[1].eventType, 'delete');

  // Wait past cooldown -> 3rd attempt hits hourly token-bucket cap (maxTriggersPerHour=2)
  clock.advanceBy(4000);
  w.emit('change', 'logs/app2.log');
  clock.advanceBy(500);
  assert.equal(dispatched.length, 2);
  assert.equal(mgr.getRecentTriggers(1)[0].outcome, 'suppressed_rate_limit');

  // Advance 30 minutes -> 1 token refilled (2/hr = 1 token per 30 min) -> succeeds!
  clock.advanceBy(1_800_000);
  w.emit('change', 'logs/app3.log');
  clock.advanceBy(500);
  assert.equal(dispatched.length, 3);

  mgr.disposeAll();
  assert.equal(w.closed, true);
  assert.equal(clock.pendingCount(), 0);
});

await test('manager: simulateEvent dry-run never fires onTrigger and never burns quota/cooldown', () => {
  const clock = makeFakeClockAndTimers();
  const { factory } = makeFakeWatchFactory();
  let liveCount = 0;

  const mgr = new managerMod.FileWatchTriggerManager({
    homeDir: '/Users/tester',
    watchFactory: factory,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onTrigger: () => {
      liveCount += 1;
    },
  });

  mgr.startRule(
    pure.createDefaultTriggerRule({
      id: 'sim-rule',
      name: 'CSV Trigger',
      watchDir: '/tmp/csv-drop',
      globPatterns: ['*.csv', 'incoming/**/*.csv'],
      events: ['create'],
      maxTriggersPerHour: 1,
      targetKind: 'employee',
      targetId: 'emp-data',
      payloadTemplate: 'ingest {{fileName}} ({{event}})',
    }),
  );

  // Match dry-run
  const hit1 = mgr.simulateEvent('sim-rule', 'incoming/q4.csv', 'create');
  assert.equal(hit1.ok, true);
  assert.equal(hit1.wouldTrigger, true);
  assert.equal(hit1.matchedPattern, 'incoming/**/*.csv');
  assert.equal(hit1.remainingHourlyQuota, 1);
  assert.equal(hit1.payload?.renderedPayload, 'ingest q4.csv (create)');
  assert.equal(hit1.payload?.dryRun, true);

  // Second dry-run still sees quota = 1 (dry-run is non-destructive)
  const hit2 = mgr.simulateEvent('sim-rule', 'orders.csv', 'create');
  assert.equal(hit2.wouldTrigger, true);
  assert.equal(hit2.remainingHourlyQuota, 1);

  // Ignored path dry-run
  const ignored = mgr.simulateEvent('sim-rule', '.env.csv', 'create');
  assert.equal(ignored.wouldTrigger, false);
  assert.equal(ignored.ignoredByPattern, '.env*');

  // Unsubscribed event dry-run
  const wrongEv = mgr.simulateEvent('sim-rule', 'orders.csv', 'delete');
  assert.equal(wrongEv.wouldTrigger, false);
  assert.equal(wrongEv.reason, 'event_not_subscribed');

  assert.equal(liveCount, 0, 'Dry-run must never invoke onTrigger');
  mgr.disposeAll();
});

await test('manager: syncRules lifecycle, stale callback guard, and 100-entry ring buffer cap', () => {
  const clock = makeFakeClockAndTimers();
  const { factory, watchers } = makeFakeWatchFactory();
  const dispatched = [];

  const mgr = new managerMod.FileWatchTriggerManager({
    homeDir: '/Users/tester',
    watchFactory: factory,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onTrigger: (p) => dispatched.push(p),
  });

  const r1 = pure.createDefaultTriggerRule({
    id: 'r1',
    name: 'Rule 1',
    watchDir: '/tmp/dir1',
    globPatterns: ['*.log'],
    targetId: 'sop-1',
  });
  const r2 = pure.createDefaultTriggerRule({
    id: 'r2',
    name: 'Rule 2',
    enabled: false,
    watchDir: '/tmp/dir2',
    globPatterns: ['*.csv'],
    targetId: 'emp-2',
  });
  const bad = pure.createDefaultTriggerRule({
    id: 'r-bad',
    name: 'Unsafe',
    watchDir: '/',
    globPatterns: ['*.log'],
    targetId: 'sop-bad',
  });

  const sync1 = mgr.syncRules([r1, r2, bad]);
  assert.equal(sync1.activeCount, 1);
  assert.equal(sync1.pausedCount, 1);
  assert.equal(sync1.rejected.length, 1);
  assert.equal(sync1.rejected[0].id, 'r-bad');
  assert.equal(watchers.length, 1);

  // Stop r1 and fire a stale callback -> must be ignored
  mgr.stopRule('r1');
  assert.equal(watchers[0].closed, true);
  watchers[0].emitStaleEvenIfClosed('change', 'late.log');
  clock.advanceBy(5000);
  assert.equal(dispatched.length, 0);

  // Push 135 dry-run entries into ring buffer -> strictly capped at 100 newest-first
  for (let i = 0; i < 135; i += 1) {
    clock.advanceBy(10);
    mgr.simulateEvent('r1', `file-${i}.log`, 'change');
  }
  const recent = mgr.getRecentTriggers();
  assert.equal(recent.length, 100);
  assert.equal(recent[0].relativePath, 'file-134.log');
  assert.equal(recent[99].relativePath, 'file-35.log');

  // Re-sync removing r1 keeps only r2
  const sync2 = mgr.syncRules([r2]);
  assert.equal(sync2.totalCount, 1);
  assert.equal(mgr.getRuleStatus('r1'), null);

  mgr.disposeAll();
  assert.equal(mgr.isDisposed(), true);
});

await test('manager: error isolation on sync/async onTrigger throw and watcher error event', async () => {
  const clock = makeFakeClockAndTimers();
  const { factory, watchers } = makeFakeWatchFactory();
  const errors = [];

  const mgr = new managerMod.FileWatchTriggerManager({
    homeDir: '/Users/tester',
    watchFactory: factory,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onTrigger: (payload) => {
      if (payload.relativePath === 'sync-boom.log') {
        throw new Error('sync boom');
      }
      return Promise.reject(new Error('async boom'));
    },
    onError: (err) => errors.push(err),
  });

  mgr.startRule(
    pure.createDefaultTriggerRule({
      id: 'r-err',
      watchDir: '/tmp/err-dir',
      globPatterns: ['*.log'],
      debounceMs: 200,
      cooldownMs: 1000,
      targetId: 'sop-err',
    }),
  );

  watchers[0].emit('change', 'sync-boom.log');
  clock.advanceBy(200);
  assert.equal(errors.length, 1);
  assert.equal(mgr.getRecentTriggers(1)[0].outcome, 'error');

  clock.advanceBy(1500);
  watchers[0].emit('change', 'async-boom.log');
  clock.advanceBy(200);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(errors.length, 2);
  assert.equal(mgr.getRecentTriggers(1)[0].outcome, 'error');

  // Watcher runtime error tears down cleanly without throwing
  watchers[0].emitError(new Error('EMFILE simulated'));
  assert.equal(watchers[0].closed, true);
  assert.equal(mgr.getRuleStatus('r-err')?.watching, false);
  assert.ok(mgr.getRuleStatus('r-err')?.lastError?.includes('EMFILE simulated'));

  mgr.disposeAll();
});

await test('manager: real Node fs.watch smoke test on temp directory dispatches matching file and ignores .env', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-file-watch-smoke-'));
  const received = [];
  const mgr = new managerMod.FileWatchTriggerManager({
    onTrigger: (payload) => {
      received.push(payload);
    },
  });

  try {
    const started = mgr.startRule(
      pure.createDefaultTriggerRule({
        id: 'real-fs-smoke',
        name: 'Real FS Smoke',
        watchDir: tmpDir,
        globPatterns: ['**/*.log'],
        events: ['create', 'change'],
        debounceMs: 200,
        cooldownMs: 1000,
        targetKind: 'local_playbook',
        targetId: 'pb-log-scan',
      }),
    );
    assert.equal(started.ok, true, `Failed to start real watcher: ${JSON.stringify(started)}`);
    assert.equal(started.watching, true);

    // Write ignored secret file + matching log file
    fs.writeFileSync(path.join(tmpDir, '.env.local'), 'TOKEN=secret\n', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'service.log'), 'ERROR: disk full\n', 'utf8');

    const deadline = Date.now() + 3000;
    while (received.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }

    assert.ok(received.length >= 1, 'Expected real fs.watch to emit at least one trigger');
    assert.equal(received[0].relativePath, 'service.log');
    assert.equal(received[0].targetId, 'pb-log-scan');
    assert.ok(
      received.every((p) => !p.relativePath.includes('.env')),
      '.env files must never trigger automation',
    );
  } finally {
    mgr.disposeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 3. Drawer Component SSR, Pure Helpers & Design-System Hygiene Tests
 * ========================================================================== */

await test('drawer: SSR renders cleanly in zh and en locales with rules, dry-run panel, and history', () => {
  const drawerModZh = loadTsModule(
    DRAWER_PATH,
    {
      react: React,
      'lucide-react': makeLucideStub(),
      '../i18n': { getRendererLocale: () => 'zh' },
      '../ui': makeUiStub(),
      '../../main/local-triggers/file-watch-triggers-pure': pure,
    },
    true,
  );

  // Closed renders empty
  const closedHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(drawerModZh.FileWatchTriggersDrawer, {
      open: false,
      onOpenChange: () => undefined,
      storage: makeMemoryStorage(),
    }),
  );
  assert.equal(closedHtml, '');

  const sampleRule = pure.createDefaultTriggerRule({
    id: 'rule-ui-1',
    name: 'Error Log Triage',
    watchDir: '/Users/alice/projects/demo',
    globPatterns: ['**/*.log'],
    targetKind: 'sop',
    targetId: 'sop-log-triage',
  });
  const sampleHistory = [
    {
      id: 'h-1',
      ruleId: 'rule-ui-1',
      ruleName: 'Error Log Triage',
      eventType: 'change',
      relativePath: 'logs/api.log',
      matchedPattern: '**/*.log',
      targetKind: 'sop',
      targetId: 'sop-log-triage',
      outcome: 'dispatched',
      coalescedCount: 3,
      timestampMs: 1_760_000_000_000,
      timestampIso: '2025-10-10T00:00:00.000Z',
      dryRun: false,
    },
  ];

  const zhHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(drawerModZh.FileWatchTriggersDrawer, {
      open: true,
      onOpenChange: () => undefined,
      workspacePath: '/Users/alice/projects/demo',
      rules: [sampleRule],
      history: sampleHistory,
      locale: 'zh',
      storage: makeMemoryStorage(),
    }),
  );
  assert.ok(zhHtml.includes('本地文件触发自动化'));
  assert.ok(zhHtml.includes('Error Log Triage'));
  assert.ok(zhHtml.includes('fwt-test-pattern-section'));
  assert.ok(zhHtml.includes('fwt-history-section'));
  assert.ok(zhHtml.includes('logs/api.log'));

  const enHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(drawerModZh.FileWatchTriggersDrawer, {
      open: true,
      onOpenChange: () => undefined,
      workspacePath: '/Users/alice/projects/demo',
      rules: [sampleRule],
      history: sampleHistory,
      locale: 'en',
      storage: makeMemoryStorage(),
    }),
  );
  assert.ok(enHtml.includes('File-Watch Automation Triggers'));
  assert.ok(enHtml.includes('Test Pattern (Dry-Run)'));
  assert.ok(enHtml.includes('Recent Trigger History'));

  // Test exported drawer pure helpers
  assert.deepEqual(drawerModZh.parsePatternInput('**/*.log, *.csv\n *.csv '), [
    '**/*.log',
    '*.csv',
  ]);

  const storage = makeMemoryStorage();
  drawerModZh.saveStoredFileWatchTriggers([sampleRule], '/Users/alice/projects/demo', storage);
  const loaded = drawerModZh.loadStoredFileWatchTriggers('/Users/alice/projects/demo', storage);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].id, 'rule-ui-1');

  const dry = drawerModZh.runLocalDryRunPreview(sampleRule, 'logs/api.log', 'change');
  assert.equal(dry.wouldTrigger, true);
  assert.equal(dry.matchedPattern, '**/*.log');
  assert.ok(dry.renderedPayload?.includes('logs/api.log'));
});

await test('drawer: static design-system hygiene (zero AntD, zero hex colors, zero transition-all, zero inline eslint-disable)', () => {
  const src = fs.readFileSync(DRAWER_PATH, 'utf8');
  assert.ok(!/from\s+['"](?:antd|@ant-design\/)/.test(src), 'Drawer must not import antd');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(src), 'Drawer must not hardcode raw hex colors');
  assert.ok(!/\btransition-all\b|transition\s*:\s*all\b/.test(src), 'Drawer must not use transition-all');
  assert.ok(!/eslint-disable/.test(src), 'Renderer file must not contain eslint-disable comments');
});

console.log(`\nfile-watch-triggers selftest: all ${passed} checks passed`);
