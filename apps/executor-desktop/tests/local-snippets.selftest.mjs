#!/usr/bin/env node
/**
 * AutoCodeFlow Desktop — Wave 56 DESKTOP-3: Offline Local Prompt-Snippet Vault
 * & Variable-Chip Popover Selftest (R12/R14 clean-room).
 *
 * Self-contained Node ESM verification test (zero Electron, zero network):
 *  1. Built-in starter snippets: 6 curated snippets across 5 categories with matching
 *     bilingual variable placeholders (`{{service}}`, `{{error_code}}`, `{{branch}}`, `{{file_path}}`).
 *  2. Linear non-backtracking `extractSnippetVariables` (unique ordered, nested/malformed
 *     braces, prototype key rejection, pathological ReDoS bound < 50ms).
 *  3. Single-pass `renderSnippetTemplate` (zero template re-expansion injection, regex `$&`
 *     metacharacter safety, prototype-chain isolation, keepUnfilled toggle, length clamping).
 *  4. Full CRUD + pinning + duplicate-from-builtin + search/category filter + injectable
 *     Storage persistence + throwing-storage fallback + 100-snippet cap.
 *  5. Validated JSON export/import (`acf-local-snippets/1`, 256 KB cap, <= 100 cap,
 *     prototype pollution key stripping, merge vs replace, built-in pin roundtrip).
 *  6. `LocalSnippetsPopover.tsx` SSR smoke (ZH/EN, pill & icon variants) + interactive
 *     state-machine harness (browse, search, category pills, inline Variable Fill Form
 *     with live preview & Insert into Composer, zero-var direct insert, Create/Edit/2-click
 *     Delete, JSON Transfer view).
 *  7. Static design-system, a11y, TypeScript hygiene & zero-reference-leak guards.
 *
 * Run:
 *   node apps/executor-desktop/tests/local-snippets.selftest.mjs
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

const STORE_REL = 'src/renderer/local-agent/local-snippets-store.ts';
const POPOVER_REL = 'src/renderer/local-agent/components/LocalSnippetsPopover.tsx';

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
    throw new Error(`Unexpected require "${spec}" in ${path.basename(filePath)}`);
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

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

function makeThrowingStorage() {
  return {
    getItem() {
      throw new Error('SecurityError: storage unavailable');
    },
    setItem() {
      throw new Error('QuotaExceededError: storage full');
    },
  };
}

function createUiStub(reactImpl) {
  const cn = (...parts) =>
    parts
      .flat(Infinity)
      .filter((v) => typeof v === 'string' && v.trim())
      .join(' ');
  const Badge = ({ children, tone, size, ...rest }) =>
    reactImpl.createElement(
      'span',
      { ...rest, 'data-ui': 'badge', 'data-tone': tone, 'data-size': size },
      children,
    );
  const Input = ({ inputSize: _sz, invalid: _inv, ...rest }) =>
    reactImpl.createElement('input', { 'data-ui': 'input', ...rest });
  const Textarea = ({ invalid: _inv, ...rest }) =>
    reactImpl.createElement('textarea', { 'data-ui': 'textarea', ...rest });
  const Popover = ({ open, onOpenChange, children }) =>
    reactImpl.createElement(
      'div',
      { 'data-ui': 'popover', 'data-open': String(Boolean(open)), onOpenChange },
      children,
    );
  const PopoverTrigger = ({ children }) =>
    reactImpl.createElement('span', { 'data-ui': 'popover-trigger' }, children);
  const PopoverContent = ({ children, align: _a, sideOffset: _s, ...rest }) =>
    reactImpl.createElement('div', { 'data-ui': 'popover-content', ...rest }, children);
  return { cn, Badge, Input, Textarea, Popover, PopoverTrigger, PopoverContent };
}

function createLucideStub(reactImpl) {
  return new Proxy(
    {},
    {
      get(_target, prop) {
        return function IconStub(props) {
          return reactImpl.createElement('svg', {
            'data-icon': String(prop),
            ...(props || {}),
          });
        };
      },
    },
  );
}

/** Minimal synchronous hook harness for testing interactive JSX event handlers without jsdom. */
function createInteractiveHarness() {
  const states = [];
  const refs = [];
  const memos = [];
  let stateCursor = 0;
  let refCursor = 0;
  let memoCursor = 0;
  let rerenderCount = 0;

  function depsChanged(prev, next) {
    if (!prev || !next || prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  }

  const reactShim = {
    __esModule: true,
    createElement(type, props, ...children) {
      const flat = children
        .flat(Infinity)
        .filter((v) => v !== null && v !== undefined && v !== false && v !== true);
      if (typeof type === 'function') {
        return type({ ...(props || {}), children: flat.length === 1 ? flat[0] : flat });
      }
      return {
        type: String(type),
        props: props || {},
        children: flat,
      };
    },
    Fragment: ({ children }) => ({ type: 'Fragment', props: {}, children: Array.isArray(children) ? children : [children] }),
    useId() {
      return 'selftest-snippets';
    },
    useState(initial) {
      const idx = stateCursor;
      stateCursor += 1;
      if (idx >= states.length) {
        states.push(typeof initial === 'function' ? initial() : initial);
      }
      const setState = (next) => {
        states[idx] = typeof next === 'function' ? next(states[idx]) : next;
        rerenderCount += 1;
      };
      return [states[idx], setState];
    },
    useRef(initial) {
      const idx = refCursor;
      refCursor += 1;
      if (idx >= refs.length) {
        refs.push({ current: initial });
      }
      return refs[idx];
    },
    useMemo(factory, deps) {
      const idx = memoCursor;
      memoCursor += 1;
      if (idx >= memos.length || depsChanged(memos[idx].deps, deps)) {
        const value = factory();
        memos[idx] = { deps, value };
      }
      return memos[idx].value;
    },
    useCallback(fn) {
      return fn;
    },
    useEffect() {
      return undefined;
    },
  };
  reactShim.default = reactShim;

  function render(Component, props) {
    stateCursor = 0;
    refCursor = 0;
    memoCursor = 0;
    return Component(props);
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
    } else if (node.children && typeof node.children === 'object') {
      walk(node.children, out);
    }
    return out;
  }

  function byTestId(tree, testId) {
    return walk(tree).filter((n) => n?.props?.['data-testid'] === testId);
  }

  function textOf(node) {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    if (typeof node === 'object') return textOf(node.children);
    return '';
  }

  return {
    reactShim,
    render,
    byTestId,
    textOf,
    getRerenderCount: () => rerenderCount,
  };
}

// Load real pure store module once (zero mocks needed!)
const storeMod = loadTs(STORE_REL, {}, false);

async function main() { // ALLOW: Wave 44–58 功能与测试集中本文件（main@L277 函数体 569 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
  console.log('[local-snippets.selftest] running Wave 56 DESKTOP-3 verification...');

  // ── 1. Curated Built-in Starters ──────────────────────────────────────────

  await check('1.1 has 6 curated built-in snippets spanning all 5 categories with expected variables', () => {
    const builtins = storeMod.BUILTIN_LOCAL_SNIPPETS;
    assert.equal(builtins.length, 6, 'expected exactly 6 curated built-in starter snippets');

    const ids = new Set(builtins.map((s) => s.id));
    assert.equal(ids.size, 6, 'built-in IDs must be unique');

    const categories = new Set(builtins.map((s) => s.category));
    for (const cat of ['debug', 'refactor', 'git', 'ops', 'review']) {
      assert.equal(categories.has(cat), true, `missing curated category: ${cat}`);
    }

    const allVars = new Set();
    for (const snippet of builtins) {
      assert.equal(snippet.builtin, true);
      const zhVars = storeMod.extractSnippetVariables(snippet.template);
      const enVars = storeMod.extractSnippetVariables(snippet.templateEn);
      assert.ok(zhVars.length >= 2, `built-in ${snippet.id} should contain placeholders`);
      assert.deepEqual(
        [...zhVars].sort(),
        [...enVars].sort(),
        `built-in ${snippet.id} ZH and EN variables must match`,
      );
      for (const v of zhVars) allVars.add(v);
    }

    for (const expectedVar of ['service', 'error_code', 'branch', 'file_path']) {
      assert.equal(allVars.has(expectedVar), true, `expected starter variable {{${expectedVar}}}`);
    }
  });

  // ── 2. Variable Parser (`extractSnippetVariables`) ────────────────────────

  await check('2.1 extracts unique ordered variables & trims optional ASCII spacing', () => {
    const vars = storeMod.extractSnippetVariables(
      'Check {{ service }} for {{error_code}}, compare {{branch}}, retry {{service}} on {{file_path}}',
    );
    assert.deepEqual(vars, ['service', 'error_code', 'branch', 'file_path']);
  });

  await check('2.2 handles nested/malformed braces and rejects prototype keys', () => {
    assert.deepEqual(storeMod.extractSnippetVariables('{{{service}}}'), ['service']);
    assert.deepEqual(storeMod.extractSnippetVariables('{{outer {{inner}}}}'), ['inner']);
    assert.deepEqual(storeMod.extractSnippetVariables('{{unclosed only'), []);
    assert.deepEqual(storeMod.extractSnippetVariables('{{}} {{   }} {{bad key}} {{a/b}}'), []);
    assert.deepEqual(storeMod.extractSnippetVariables('{{\nmultiline\n}}'), []);
    assert.deepEqual(
      storeMod.extractSnippetVariables('{{__proto__}} {{constructor}} {{prototype}} {{valid_1}}'),
      ['valid_1'],
    );
  });

  await check('2.3 linear O(n) non-backtracking scan survives pathological brace floods (< 50ms)', () => {
    const flood1 = '{{'.repeat(25_000) + 'a';
    const flood2 = '{{'.repeat(25_000) + 'target}}';
    const flood3 = '{{invalid space '.repeat(5_000) + '{{ok}}';

    const t0 = performance.now();
    assert.deepEqual(storeMod.extractSnippetVariables(flood1), []);
    assert.deepEqual(storeMod.extractSnippetVariables(flood2), ['target']);
    assert.deepEqual(storeMod.extractSnippetVariables(flood3), ['ok']);
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 50, `expected linear scan < 50ms, took ${elapsedMs.toFixed(2)}ms`);
  });

  // ── 3. Single-Pass Renderer (`renderSnippetTemplate`) ─────────────────────

  await check('3.1 renders variables cleanly & prevents template re-expansion injection', () => {
    const template = 'Investigate {{service}} for {{error_code}} on {{branch}}';
    const rendered = storeMod.renderSnippetTemplate(template, {
      service: '{{error_code}}',
      error_code: 'E_CRITICAL_SECRET',
      branch: '{{service}}',
    });
    assert.equal(
      rendered,
      'Investigate {{error_code}} for E_CRITICAL_SECRET on {{service}}',
      'substituted values containing {{...}} must NEVER be re-expanded',
    );
  });

  await check('3.2 preserves regex replacement metacharacters ($&, $1, $$) & ignores Object.prototype', () => {
    const template = 'Path={{file_path}} Proto={{toString}} Missing={{missing}}';
    const rendered = storeMod.renderSnippetTemplate(template, {
      file_path: 'src/$&/$1/$$/$`/$',
    });
    assert.equal(
      rendered,
      'Path=src/$&/$1/$$/$`/$ Proto={{toString}} Missing={{missing}}',
    );

    const strippedUnfilled = storeMod.renderSnippetTemplate(
      template,
      { file_path: 'app.ts' },
      { keepUnfilled: false },
    );
    assert.equal(strippedUnfilled, 'Path=app.ts Proto= Missing=');
  });

  // ── 4. Full CRUD, Pinning, Search/Category Filter & Storage Cap ───────────

  await check('4.1 CRUD + pinning + persistence across store reloads via injectable Storage', () => {
    const storage = makeMemoryStorage();
    let tick = 1_750_000_000_000;
    const store1 = storeMod.createLocalSnippetsStore({ storage, now: () => (tick += 1000) });

    assert.equal(store1.list().length, 6);

    // Create custom snippet
    const created = store1.create({
      title: 'SQL Deadlock Audit',
      description: 'Check lock wait graph',
      category: 'ops',
      template: 'Analyze deadlock on {{service}} table {{table_name}}',
      tags: ['SQL', 'Deadlock', 'sql'],
      pinned: false,
    });
    assert.equal(created.ok, true);
    assert.ok(created.snippet);
    assert.equal(created.snippet.builtin, false);
    assert.deepEqual(created.snippet.tags, ['sql', 'deadlock']);
    assert.equal(created.snippets.length, 7);

    // Update custom snippet
    const updated = store1.update(created.snippet.id, {
      title: 'Postgres Deadlock Audit',
      pinned: true,
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.snippet.title, 'Postgres Deadlock Audit');
    assert.equal(updated.snippet.pinned, true);

    // Pinned custom snippet sorts ahead of unpinned and built-in items
    assert.equal(updated.snippets[0].id, created.snippet.id);

    // Toggle pin on built-in snippet
    const builtinPinRes = store1.togglePin('builtin-ops-release-check');
    assert.equal(builtinPinRes.ok, true);
    assert.equal(builtinPinRes.snippet.pinned, true);

    // Built-in protection on content mutation & delete
    const blockedEdit = store1.update('builtin-ops-release-check', { title: 'Hacked' });
    assert.equal(blockedEdit.ok, false);
    assert.equal(blockedEdit.error, 'builtin-protected');

    const blockedDelete = store1.remove('builtin-ops-release-check');
    assert.equal(blockedDelete.ok, false);
    assert.equal(blockedDelete.error, 'builtin-protected');

    // Duplicate built-in into editable custom copy
    const dup = store1.duplicate('builtin-ops-release-check', 'en');
    assert.equal(dup.ok, true);
    assert.equal(dup.snippet.builtin, false);
    assert.match(dup.snippet.title, /\(Copy\)$/);

    // Reload from same injected Storage into a brand-new store instance
    const store2 = storeMod.createLocalSnippetsStore({ storage });
    assert.equal(store2.list().length, 8);
    assert.equal(store2.getById(created.snippet.id)?.title, 'Postgres Deadlock Audit');
    assert.equal(store2.getById('builtin-ops-release-check')?.pinned, true);

    // Delete custom snippet
    const removed = store2.remove(created.snippet.id);
    assert.equal(removed.ok, true);
    assert.equal(removed.removedId, created.snippet.id);
    assert.equal(store2.getById(created.snippet.id), null);
    assert.equal(store2.list().length, 7);
  });

  await check('4.2 search & category filter (all, pinned, categories, tags, variables, ZH/EN)', () => {
    const storage = makeMemoryStorage();
    const store = storeMod.createLocalSnippetsStore({ storage });

    const debugList = store.list({ category: 'debug' });
    assert.equal(debugList.length, 2);
    assert.ok(debugList.every((s) => s.category === 'debug'));

    const pinnedList = store.list({ category: 'pinned' });
    assert.equal(pinnedList.length, 2);
    assert.ok(pinnedList.every((s) => s.pinned));

    // Search by variable name
    const byVar = store.list({ query: 'error_code' });
    assert.equal(byVar.length, 1);
    assert.equal(byVar[0].id, 'builtin-debug-error-triage');

    // Search by English title & tag
    const byEn = store.list({ query: 'rollback release' });
    assert.equal(byEn.length, 1);
    assert.equal(byEn[0].id, 'builtin-ops-release-check');
  });

  await check('4.3 enforces 100-snippet vault cap & degrades gracefully on throwing storage', () => {
    const storage = makeMemoryStorage();
    let tick = 1_760_000_000_000;
    const store = storeMod.createLocalSnippetsStore({ storage, now: () => (tick += 1) });

    // 6 built-ins + 94 custom = 100 total
    for (let i = 0; i < 94; i += 1) {
      const r = store.create({
        title: `Custom ${i}`,
        category: 'ops',
        template: `Run check {{service}} #${i}`,
      });
      assert.equal(r.ok, true, `failed creating custom #${i}: ${r.error}`);
    }
    assert.equal(store.list().length, 100);

    const overflow = store.create({
      title: 'Snippet #101',
      category: 'ops',
      template: 'Should fail',
    });
    assert.equal(overflow.ok, false);
    assert.equal(overflow.error, 'limit-reached');

    // Throwing storage falls back to in-memory without throwing
    const resilientStore = storeMod.createLocalSnippetsStore({
      storage: makeThrowingStorage(),
      storageKey: 'acf.selftest.throwing.v1',
    });
    const res = resilientStore.create({
      title: 'Memory Fallback',
      category: 'git',
      template: 'git log {{branch}}',
    });
    assert.equal(res.ok, true);
    assert.equal(res.snippets.length, 7);
  });

  // ── 5. Validated JSON Export/Import & Prototype Pollution Defense ─────────

  await check('5.1 export/import roundtrip (acf-local-snippets/1) preserves custom & built-in pins without duplication', () => {
    const storageA = makeMemoryStorage();
    const storeA = storeMod.createLocalSnippetsStore({ storage: storageA });
    storeA.create({
      title: 'K8s Pod Crash Triage',
      category: 'ops',
      template: 'Inspect pod {{pod}} in {{namespace}}',
      tags: ['k8s'],
      pinned: true,
    });
    storeA.togglePin('builtin-review-security-pr');

    const exported = storeA.exportJson({ includeBuiltins: true, now: 1_770_000_000_000 });
    const parsed = JSON.parse(exported);
    assert.equal(parsed.schema, 'acf-local-snippets/1');
    assert.equal(parsed.snippets.length, 7);

    const storageB = makeMemoryStorage();
    const storeB = storeMod.createLocalSnippetsStore({ storage: storageB });
    const importRes = storeB.importJson(exported, { mode: 'merge' });
    assert.equal(importRes.ok, true);
    assert.equal(importRes.imported, 1);
    assert.equal(importRes.updated, 1); // built-in pin state applied
    assert.equal(importRes.snippets.length, 7, 'built-ins must not duplicate on import');
    assert.equal(storeB.getById('builtin-review-security-pr')?.pinned, true);

    // Replace mode clears prior custom snippets
    const replaceJson = JSON.stringify({
      schema: 'acf-local-snippets/1',
      snippets: [
        { title: 'Only Custom', category: 'git', template: 'git rebase {{branch}}' },
      ],
    });
    const repRes = storeB.importJson(replaceJson, { mode: 'replace' });
    assert.equal(repRes.ok, true);
    assert.equal(repRes.imported, 1);
    assert.equal(repRes.snippets.length, 7); // 6 built-ins + 1 replaced custom
    assert.equal(storeB.getById('builtin-review-security-pr')?.pinned, false);
  });

  await check('5.2 rejects invalid schema, oversized payload (>256 KB), >100 snippets & strips prototype keys', () => {
    const storage = makeMemoryStorage();
    const store = storeMod.createLocalSnippetsStore({ storage });

    assert.equal(store.importJson('').error, 'empty-json');
    assert.equal(store.importJson('{bad').error, 'invalid-json');
    assert.equal(store.importJson(JSON.stringify({ schema: 'other/1', snippets: [] })).error, 'invalid-schema');
    assert.equal(store.importJson(JSON.stringify({ schema: 'acf-local-snippets/1', snippets: 'nope' })).error, 'invalid-snippets-list');

    // > 100 snippets rejected
    const tooMany = Array.from({ length: 101 }, (_, idx) => ({
      title: `S${idx}`,
      category: 'debug',
      template: `tpl ${idx}`,
    }));
    assert.equal(
      store.importJson(JSON.stringify({ schema: 'acf-local-snippets/1', snippets: tooMany })).error,
      'too-many-snippets',
    );

    // > 256 KB payload rejected
    const oversized = JSON.stringify({
      schema: 'acf-local-snippets/1',
      snippets: [{ title: 'Big', category: 'debug', template: 'x'.repeat(270 * 1024) }],
    });
    assert.equal(store.importJson(oversized).error, 'payload-too-large');

    // Prototype pollution payload: keys stripped, Object.prototype untouched, safe item imported
    const maliciousRaw =
      '{"schema":"acf-local-snippets/1","__proto__":{"polluted":true},"constructor":{"prototype":{"pwned":1}},"snippets":[{"id":"safe-1","__proto__":{"evil":true},"prototype":{"bad":true},"title":"Safe After Strip","category":"review","template":"Review {{file_path}}"}]}';
    const protoRes = store.importJson(maliciousRaw);
    assert.equal(protoRes.ok, true);
    assert.equal(protoRes.imported, 1);
    assert.equal(({}).polluted, undefined, 'Object.prototype must never be polluted');
    assert.equal(({}).pwned, undefined, 'Object.prototype must never be polluted via constructor');
    assert.equal(({}).evil, undefined, 'Object.prototype must never be polluted via item');
    const saved = store.getById('safe-1');
    assert.ok(saved);
    assert.equal(Object.prototype.hasOwnProperty.call(saved, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(saved, 'prototype'), false);
  });

  // ── 6. Component SSR Smoke & Interactive State Machine Tests ──────────────

  await check('6.1 LocalSnippetsPopover SSR renders cleanly in ZH and EN (pill & icon variants)', () => {
    const uiSsr = createUiStub(React);
    const loadPopoverSsr = (locale) =>
      loadTs(
        POPOVER_REL,
        {
          react: React,
          'lucide-react': lucideReact,
          '../../i18n': { getRendererLocale: () => locale },
          '../../ui': uiSsr,
          '../local-snippets-store': storeMod,
        },
        true,
      );

    const zhMod = loadPopoverSsr('zh');
    const zhHtml = ReactDOMServer.renderToStaticMarkup(
      React.createElement(zhMod.LocalSnippetsPopover, {
        onInsert: () => undefined,
        storage: makeMemoryStorage(),
        open: true,
        triggerVariant: 'pill',
      }),
    );
    assert.ok(zhHtml.includes('本地提示词片段库'), 'ZH popover title missing');
    assert.ok(zhHtml.includes('服务异常根因排查'), 'ZH starter snippet missing');
    assert.ok(zhHtml.includes('{{service}}'), 'variable chip missing');

    const enMod = loadPopoverSsr('en');
    const enHtml = ReactDOMServer.renderToStaticMarkup(
      React.createElement(enMod.LocalSnippetsPopover, {
        onInsert: () => undefined,
        storage: makeMemoryStorage(),
        open: true,
        triggerVariant: 'icon',
      }),
    );
    assert.ok(enHtml.includes('Prompt Snippets'), 'EN popover title missing');
    assert.ok(enHtml.includes('Service Error Root-Cause Triage'), 'EN starter snippet missing');
    assert.ok(enHtml.includes('{{error_code}}'), 'EN variable chip missing');
  });

  await check('6.2 interactive journey: browse -> Variable Fill Form -> live preview -> Insert into Composer', () => {
    const harness = createInteractiveHarness();
    const storage = makeMemoryStorage();
    const PopoverMod = loadTs(
      POPOVER_REL,
      {
        react: harness.reactShim,
        'lucide-react': createLucideStub(harness.reactShim),
        '../../i18n': { getRendererLocale: () => 'en' },
        '../../ui': createUiStub(harness.reactShim),
        '../local-snippets-store': storeMod,
      },
      true,
    );

    const inserted = [];
    let isOpen = true;
    const renderNow = () =>
      harness.render(PopoverMod.LocalSnippetsPopover, {
        onInsert: (text, snippet) => inserted.push({ text, snippet }),
        storage,
        locale: 'en',
        open: isOpen,
        onOpenChange: (next) => {
          isOpen = next;
        },
        currentDraft: 'Check Redis latency spike',
      });

    // 1. Initial browse renders 6 snippets
    let tree = renderNow();
    assert.equal(harness.byTestId(tree, 'local-snippets-popover')[0].props['data-view'], 'browse');

    // 2. Filter to git category
    harness.byTestId(tree, 'local-snippets-cat-git')[0].props.onClick();
    tree = renderNow();
    assert.equal(harness.byTestId(tree, 'local-snippet-card-builtin-git-branch-diff').length, 1);
    assert.equal(harness.byTestId(tree, 'local-snippet-card-builtin-debug-error-triage').length, 0);

    // 3. Reset to all and select parameterized debug snippet
    harness.byTestId(tree, 'local-snippets-cat-all')[0].props.onClick();
    tree = renderNow();
    harness.byTestId(tree, 'local-snippet-select-builtin-debug-error-triage')[0].props.onClick();
    tree = renderNow();

    assert.equal(harness.byTestId(tree, 'local-snippets-popover')[0].props['data-view'], 'fill');
    assert.equal(harness.byTestId(tree, 'local-snippet-var-input-service').length, 1);
    assert.equal(harness.byTestId(tree, 'local-snippet-var-input-error_code').length, 1);
    assert.equal(harness.byTestId(tree, 'local-snippet-var-input-scope').length, 1);

    // 4. Fill variables including re-expansion injection probe
    harness.byTestId(tree, 'local-snippet-var-input-service')[0].props.onChange({
      target: { value: 'billing-api {{error_code}}' },
    });
    tree = renderNow();
    harness.byTestId(tree, 'local-snippet-var-input-error_code')[0].props.onChange({
      target: { value: 'ERR_504_TIMEOUT' },
    });
    tree = renderNow();
    harness.byTestId(tree, 'local-snippet-var-input-scope')[0].props.onChange({
      target: { value: 'checkout' },
    });
    tree = renderNow();

    const previewText = harness.textOf(harness.byTestId(tree, 'local-snippets-fill-preview')[0]);
    assert.ok(
      previewText.includes('billing-api {{error_code}}'),
      'live preview must not re-expand {{error_code}} inside service value',
    );
    assert.ok(previewText.includes('ERR_504_TIMEOUT'));
    assert.ok(previewText.includes('checkout'));

    // 5. Click Insert into Composer
    harness.byTestId(tree, 'local-snippets-insert-btn')[0].props.onClick();
    assert.equal(inserted.length, 1);
    assert.equal(inserted[0].text, previewText);
    assert.equal(inserted[0].snippet.id, 'builtin-debug-error-triage');
    assert.equal(isOpen, false, 'popover closes after inserting');
  });

  await check('6.3 interactive journey: Create (use draft) -> direct 0-var insert -> Edit -> 2-click Delete -> JSON Transfer', () => {
    const harness = createInteractiveHarness();
    const storage = makeMemoryStorage();
    const PopoverMod = loadTs(
      POPOVER_REL,
      {
        react: harness.reactShim,
        'lucide-react': createLucideStub(harness.reactShim),
        '../../i18n': { getRendererLocale: () => 'zh' },
        '../../ui': createUiStub(harness.reactShim),
        '../local-snippets-store': storeMod,
      },
      true,
    );

    const inserted = [];
    let isOpen = true;
    const renderNow = () =>
      harness.render(PopoverMod.LocalSnippetsPopover, {
        onInsert: (text, snippet) => inserted.push({ text, snippet }),
        storage,
        locale: 'zh',
        open: isOpen,
        onOpenChange: (next) => {
          isOpen = next;
        },
        currentDraft: '快速汇总当前工作区未提交的改动风险。',
      });

    // Open New Form and populate from currentDraft
    let tree = renderNow();
    harness.byTestId(tree, 'local-snippets-new-btn')[0].props.onClick();
    tree = renderNow();
    assert.equal(harness.byTestId(tree, 'local-snippets-popover')[0].props['data-view'], 'form');

    harness.byTestId(tree, 'local-snippets-use-draft-btn')[0].props.onClick();
    tree = renderNow();
    harness.byTestId(tree, 'local-snippets-form-title')[0].props.onChange({
      target: { value: '未提交风险速览' },
    });
    tree = renderNow();
    harness.byTestId(tree, 'local-snippets-form')[0].props.onSubmit({ preventDefault() {} });
    tree = renderNow();

    assert.equal(harness.byTestId(tree, 'local-snippets-popover')[0].props['data-view'], 'browse');
    const storeCheck = storeMod.createLocalSnippetsStore({ storage });
    const createdCustom = storeCheck.list().find((s) => !s.builtin);
    assert.ok(createdCustom, 'custom snippet persisted');

    // Selecting 0-variable custom snippet inserts directly without variable fill form
    harness.byTestId(tree, `local-snippet-select-${createdCustom.id}`)[0].props.onClick();
    assert.equal(inserted.length, 1);
    assert.equal(inserted[0].text, '快速汇总当前工作区未提交的改动风险。');
    assert.equal(inserted[0].snippet.id, createdCustom.id);

    // Re-open, edit custom snippet, then 2-click delete it
    isOpen = true;
    tree = renderNow();
    harness.byTestId(tree, `local-snippet-edit-${createdCustom.id}`)[0].props.onClick();
    tree = renderNow();
    harness.byTestId(tree, 'local-snippets-form-template')[0].props.onChange({
      target: { value: '检查 {{file_path}} 改动' },
    });
    tree = renderNow();
    const detectedText = harness.textOf(
      harness.byTestId(tree, 'local-snippets-form-detected-vars')[0],
    );
    assert.ok(detectedText.includes('{{file_path}}'), 'form detects variables live');

    harness.byTestId(tree, 'local-snippets-form')[0].props.onSubmit({ preventDefault() {} });
    tree = renderNow();
    assert.equal(storeCheck.getById(createdCustom.id)?.template, '检查 {{file_path}} 改动');

    // 2-click delete confirmation
    harness.byTestId(tree, `local-snippet-delete-${createdCustom.id}`)[0].props.onClick();
    tree = renderNow();
    assert.equal(harness.byTestId(tree, `local-snippet-delete-confirm-${createdCustom.id}`).length, 1);
    harness.byTestId(tree, `local-snippet-delete-confirm-${createdCustom.id}`)[0].props.onClick();
    tree = renderNow();
    assert.equal(storeCheck.getById(createdCustom.id), null);

    // Transfer view: invalid JSON shows danger alert; valid JSON imports cleanly
    harness.byTestId(tree, 'local-snippets-transfer-btn')[0].props.onClick();
    tree = renderNow();
    assert.equal(harness.byTestId(tree, 'local-snippets-popover')[0].props['data-view'], 'transfer');

    harness.byTestId(tree, 'local-snippets-import-textarea')[0].props.onChange({
      target: { value: '{"schema":"wrong/1","snippets":[]}' },
    });
    tree = renderNow();
    harness.byTestId(tree, 'local-snippets-import-btn')[0].props.onClick();
    tree = renderNow();
    assert.equal(harness.byTestId(tree, 'local-snippets-feedback')[0].props['data-tone'], 'danger');

    harness.byTestId(tree, 'local-snippets-import-textarea')[0].props.onChange({
      target: {
        value: JSON.stringify({
          schema: 'acf-local-snippets/1',
          snippets: [{ title: 'Imported Ops', category: 'ops', template: 'Restart {{service}}' }],
        }),
      },
    });
    tree = renderNow();
    harness.byTestId(tree, 'local-snippets-import-btn')[0].props.onClick();
    tree = renderNow();
    assert.equal(harness.byTestId(tree, 'local-snippets-feedback')[0].props['data-tone'], 'success');
    assert.equal(storeCheck.list().length, 7);
  });

  // ── 7. Design System, A11y & Hygiene Static Guards ────────────────────────

  await check('7.1 static guards: zero transition-all, zero raw hex, zero antd, zero any, motion-reduce present', () => {
    const storeSrc = fs.readFileSync(path.join(DESKTOP_ROOT, STORE_REL), 'utf8');
    const popoverSrc = fs.readFileSync(path.join(DESKTOP_ROOT, POPOVER_REL), 'utf8');

    assert.equal(/\btransition-all\b/.test(popoverSrc), false, 'forbidden transition-all in popover');
    assert.equal(/motion-reduce:transition-none/.test(popoverSrc), true, 'must include motion-reduce');
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(popoverSrc), false, 'no raw hex colors allowed in popover');
    assert.equal(/from\s+['"](?:antd|@ant-design)/.test(popoverSrc), false, 'no AntD imports');
    assert.equal(/\bas\s+any\b|:\s*any\b/.test(storeSrc), false, 'no explicit any in store');
    assert.equal(/\bas\s+any\b|:\s*any\b/.test(popoverSrc), false, 'no explicit any in popover');
    assert.equal(/eslint-disable/.test(storeSrc + popoverSrc), false, 'no inline eslint-disable');
  });

  console.log(`\n[local-snippets.selftest] ALL ${passed} CHECKS PASSED.`);
}

main().catch((err) => {
  console.error('[local-snippets.selftest] FAILED:', err);
  process.exit(1);
});
