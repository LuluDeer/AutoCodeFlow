/**
 * Wave 57 DESKTOP-3 Selftest:
 *  1. `terminal-block-index.ts` — OSC 133 command-block parser (BEL + ST, split chunks,
 *     monotonic seq, 100-block ring cap, local secret redaction, <= 4 KiB cap,
 *     `getLastFailedBlock()`, `formatBlockForAgentPrompt()`).
 *  2. `useSmoothStream.ts` — pure `computeNextStreamStep`, grapheme-safe boundary,
 *     RAF frame-paced burst draining, instant snap on `streaming=false` &
 *     `prefers-reduced-motion: reduce`, unmount cleanup.
 *  3. `BinaryPreviewPane.tsx` — offline raster/SVG image preview (checkerboard, zoom
 *     50/100/150/200%, dimensions & byte-size pills, remote URL blocking), RFC-4180
 *     CSV/TSV parser + row selection + redacted <= 4 KiB Markdown table quote,
 *     PDF/DOCX/XLSX meta & page/sheet selectors + `(sessionId, relPath)` reading-state
 *     preservation across hot reloads + redacted <= 4 KiB excerpt quote, SSR &
 *     interactive harness, bilingual ZH/EN.
 *  4. Static Design System, Motion, Security, and A11y guard assertions.
 *
 * Run via:
 *   node apps/executor-desktop/tests/desktop-osc133-and-preview.selftest.mjs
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

function createMemoryStorage() {
  const map = new Map();
  return {
    map,
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
  };
}

/** Synchronous React hooks harness with effect & cleanup execution for interactive & hook tests. */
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
  let stateChanges = 0;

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
        const mergedProps = { ...(props || {}) };
        if (flat.length === 1) mergedProps.children = flat[0];
        else if (flat.length > 1) mergedProps.children = flat;
        return type(mergedProps);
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
        if (!Object.is(prev, value)) {
          states[idx] = value;
          stateChanges += 1;
        }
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
        memos[idx] = { value, deps };
      }
      return memos[idx].value;
    },
    useCallback(fn) {
      return fn;
    },
    useEffect(fn, deps) {
      const idx = effectCursor;
      effectCursor += 1;
      const prev = effects[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        pendingEffects.push({ idx, fn, deps });
      }
    },
    useLayoutEffect(fn, deps) {
      const idx = effectCursor;
      effectCursor += 1;
      const prev = effects[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        pendingEffects.push({ idx, fn, deps });
      }
    },
  };
  reactShim.default = reactShim;

  function flushEffects() {
    const queue = pendingEffects;
    pendingEffects = [];
    for (const item of queue) {
      effects[item.idx] = { fn: item.fn, deps: item.deps };
      if (typeof cleanups[item.idx] === 'function') {
        cleanups[item.idx]();
        cleanups[item.idx] = undefined;
      }
      const cleanup = item.fn();
      if (typeof cleanup === 'function') {
        cleanups[item.idx] = cleanup;
      }
    }
  }

  function renderWithoutEffects(fn) {
    stateCursor = 0;
    refCursor = 0;
    memoCursor = 0;
    effectCursor = 0;
    pendingEffects = [];
    return fn();
  }

  function render(fn) {
    const result = renderWithoutEffects(fn);
    flushEffects();
    return result;
  }

  function unmount() {
    for (let i = 0; i < cleanups.length; i += 1) {
      if (typeof cleanups[i] === 'function') {
        cleanups[i]();
        cleanups[i] = undefined;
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

  function byTestId(tree, testId) {
    return walk(tree).find((n) => n.props && n.props['data-testid'] === testId) || null;
  }

  function textOf(node) {
    if (node == null) return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    if (typeof node === 'object' && Array.isArray(node.children)) {
      return node.children.map(textOf).join('');
    }
    return '';
  }

  return {
    reactShim,
    render,
    renderWithoutEffects,
    flushEffects,
    unmount,
    byTestId,
    textOf,
    get stateChanges() { return stateChanges; },
  };
}

// ── Load Modules Under Test ──────────────────────────────────────────────────

const blockIndexMod = loadTs('src/main/local-agent/terminal-block-index.ts');
const smartErrorDetector = loadTs('src/renderer/utils/smart-error-detector.ts');
const gitHunkParser = loadTs('src/renderer/local-agent/git-hunk-parser.ts', {
  '../utils/smart-error-detector': smartErrorDetector,
});

const prefillCalls = [];
function loadBinaryPreviewPane(reactImpl = React, locale = 'zh') {
  return loadTs(
    'src/renderer/local-agent/components/BinaryPreviewPane.tsx',
    {
      react: reactImpl,
      'lucide-react': lucideReact,
      '../../i18n': { getRendererLocale: () => locale },
      '../../ui': createUiStub(reactImpl),
      '../../components/shell/desktop-workstation-events': {
        requestWorkbenchPrefill: (detail) => { prefillCalls.push(detail); },
      },
      '../../utils/smart-error-detector': smartErrorDetector,
      '../git-hunk-parser': { utf8ByteLength: gitHunkParser.utf8ByteLength },
      './shared': {
        formatFileSize: (size) => {
          if (!Number.isFinite(size) || size < 0) return '—';
          if (size < 1024) return `${size} B`;
          if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
          return `${(size / (1024 * 1024)).toFixed(1)} MB`;
        },
      },
    },
    true,
  );
}

console.log('Running desktop-osc133-and-preview selftest...');

// ============================================================================
// SECTION 1: terminal-block-index.ts (OSC 133 Parser & Ring Index)
// ============================================================================

await check('OSC 133: parses BEL & ST sequences, exit codes, timestamps & duration', () => {
  let clock = 10_000;
  const idx = blockIndexMod.createTerminalBlockIndex({
    sessionId: 'term-1',
    now: () => clock,
  });

  // Block 1: BEL terminated, succeeds with exit 0
  const r1 = idx.feed('\x1b]133;A\x07user@host % \x1b]133;B\x07echo hello\r\n\x1b]133;C\x07hello world\r\n');
  assert.equal(r1.createdBlocks.length, 1);
  assert.equal(r1.completedBlocks.length, 0);
  assert.equal(r1.activeBlock.status, 'running');
  assert.equal(r1.activeBlock.seq, 1);
  assert.equal(r1.activeBlock.id, 'term-1:blk-1');
  assert.equal(r1.activeBlock.command, 'echo hello');
  assert.equal(r1.activeBlock.outputPreview, 'hello world');
  assert.equal(r1.activeBlock.exitCode, null);
  assert.equal(r1.activeBlock.startedAt, 10_000);
  assert.equal(r1.activeBlock.finishedAt, null);
  assert.equal(r1.activeBlock.durationMs, null);

  clock = 10_250;
  const r2 = idx.feed('\x1b]133;D;0\x07');
  assert.equal(r2.completedBlocks.length, 1);
  assert.equal(r2.activeBlock, null);
  assert.equal(r2.completedBlocks[0].status, 'ok');
  assert.equal(r2.completedBlocks[0].exitCode, 0);
  assert.equal(r2.completedBlocks[0].durationMs, 250);
  assert.equal(r2.completedBlocks[0].finishedAt, 10_250);

  // Block 2: ST (\x1b\\) terminated with extra OSC params, fails with exit 127
  clock = 20_000;
  idx.feed('\x1b]133;A;aid=42\x1b\\$ \x1b]133;B\x1b\\npm run broken\n\x1b]133;C\x1b\\\x1b[31mERR! missing script\x1b[0m\n');
  clock = 21_500;
  const r3 = idx.feed('\x1b]133;D;127;aid=42\x1b\\');
  assert.equal(r3.completedBlocks.length, 1);
  const failed = r3.completedBlocks[0];
  assert.equal(failed.seq, 2);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.exitCode, 127);
  assert.equal(failed.durationMs, 1500);
  assert.equal(failed.outputPreview, 'ERR! missing script');
});

await check('OSC 133: handles split escape chunks across boundaries (including 1-char fuzz)', () => {
  const fullStream = [
    '\x1b]0;Window Title\x07',
    '\x1b]133;A\x07~/repo % ',
    '\x1b]133;B\x07git status --short\r\n',
    '\x1b]133;C\x07\x1b[32mM  src/app.ts\x1b[0m\r\n',
    '\x1b]7;file://host/repo\x1b\\',
    '\x1b]133;D;0\x1b\\',
    '\x1b]133;A\x1b\\~/repo % ',
    '\x1b]133;B\x1b\\pytest tests/\r\n',
    '\x1b]133;C\x1b\\\x1b[1;31mAssertionError: boom\x1b[0m\r\n',
    '\x1b]133;D;1\x07',
  ].join('');

  let tBulk = 1000;
  const bulk = blockIndexMod.createTerminalBlockIndex({ now: () => (tBulk += 10) });
  bulk.feed(fullStream);

  // Feed 1 character at a time — splits EVERY ESC, OSC, ST, CSI, and CRLF!
  let tChar = 1000;
  const byChar = blockIndexMod.createTerminalBlockIndex({ now: () => (tChar += 10) });
  for (let i = 0; i < fullStream.length; i += 1) {
    byChar.feed(fullStream[i]);
  }

  assert.equal(byChar.size, 2);
  assert.deepEqual(
    byChar.getBlocks().map((b) => ({
      seq: b.seq,
      command: b.command,
      outputPreview: b.outputPreview,
      exitCode: b.exitCode,
      status: b.status,
    })),
    bulk.getBlocks().map((b) => ({
      seq: b.seq,
      command: b.command,
      outputPreview: b.outputPreview,
      exitCode: b.exitCode,
      status: b.status,
    })),
  );
  assert.equal(byChar.getBlocks()[0].command, 'git status --short');
  assert.equal(byChar.getBlocks()[0].outputPreview, 'M  src/app.ts');
  assert.equal(byChar.getBlocks()[1].command, 'pytest tests/');
  assert.equal(byChar.getBlocks()[1].outputPreview, 'AssertionError: boom');
  assert.equal(byChar.getBlocks()[1].status, 'failed');
});

await check('OSC 133: bounded ring buffer evicts oldest beyond 100 blocks with monotonic seq', () => {
  const idx = blockIndexMod.createTerminalBlockIndex();
  for (let i = 1; i <= 135; i += 1) {
    const code = i % 10 === 0 ? 1 : 0;
    idx.feed(`\x1b]133;A\x07$ \x1b]133;B\x07cmd-${i}\n\x1b]133;C\x07out-${i}\n\x1b]133;D;${code}\x07`);
  }
  assert.equal(idx.size, 100);
  const blocks = idx.getBlocks();
  assert.equal(blocks[0].seq, 36);
  assert.equal(blocks[0].command, 'cmd-36');
  assert.equal(blocks[99].seq, 135);
  assert.equal(blocks[99].command, 'cmd-135');

  // getLastFailedBlock() returns block #130 even though #131..#135 succeeded!
  const lastFailed = idx.getLastFailedBlock();
  assert.ok(lastFailed);
  assert.equal(lastFailed.seq, 130);
  assert.equal(lastFailed.exitCode, 1);

  // Standalone getLastFailedBlock works on both instance and plain array
  assert.equal(blockIndexMod.getLastFailedBlock(idx).seq, 130);
  assert.equal(blockIndexMod.getLastFailedBlock(blocks).seq, 130);
  assert.equal(
    blockIndexMod.getLastFailedBlock(blocks.filter((b) => b.status === 'ok')),
    null,
  );
});

await check('OSC 133: redacts secrets in command & output and enforces <= 4096 UTF-8 byte cap', () => {
  const idx = blockIndexMod.createTerminalBlockIndex();
  const secretCmd = 'curl -H "Authorization: Bearer super_secret_token_99887766" https://admin:topsecret@db.internal/api';
  const hugeNoise = `${'日志输出🔥'.repeat(900)}\nAPI_KEY=sk-proj-abc1234567890xyz\nTOKEN=acf_secret_987654321\nFATAL: connection refused\n`;

  idx.feed(`\x1b]133;A\x07$ \x1b]133;B\x07${secretCmd}\n\x1b]133;C\x07${hugeNoise}\x1b]133;D;2\x07`);
  const block = idx.getLatestBlock();
  assert.ok(block);
  assert.equal(block.status, 'failed');
  assert.equal(block.outputTruncated, true);
  assert.ok(block.redactionCount >= 3);

  // Secrets must NOT appear anywhere in command or outputPreview
  for (const leak of ['super_secret_token_99887766', 'admin:topsecret', 'sk-proj-abc1234567890xyz', 'acf_secret_987654321']) {
    assert.ok(!block.command.includes(leak), `command leaked ${leak}`);
    assert.ok(!block.outputPreview.includes(leak), `outputPreview leaked ${leak}`);
  }
  assert.ok(block.outputPreview.includes('FATAL: connection refused'));
  assert.ok(Buffer.byteLength(block.outputPreview, 'utf8') <= 4096);

  // formatBlockForAgentPrompt also redacts synthetic unredacted blocks & caps <= 4096 UTF-8 bytes
  const syntheticBlock = {
    id: 'blk-999',
    seq: 999,
    command: 'psql postgres://root:hunter22@prod.db/app',
    outputPreview: `${'错误堆栈🚀'.repeat(1200)}\npassword=mySuperPassword123\nError: deadlock detected`,
    exitCode: 1,
    startedAt: 1000,
    finishedAt: 2250,
    durationMs: 1250,
    status: 'failed',
    redactionCount: 0,
    outputTruncated: false,
  };
  const promptZh = blockIndexMod.formatBlockForAgentPrompt(syntheticBlock, { locale: 'zh', tabLabel: 'Terminal 1' });
  const promptEn = blockIndexMod.formatBlockForAgentPrompt(syntheticBlock, { locale: 'en', tabLabel: 'Terminal 1' });
  assert.ok(Buffer.byteLength(promptZh, 'utf8') <= 4096, `ZH prompt exceeded 4096 bytes: ${Buffer.byteLength(promptZh, 'utf8')}`);
  assert.ok(Buffer.byteLength(promptEn, 'utf8') <= 4096, `EN prompt exceeded 4096 bytes: ${Buffer.byteLength(promptEn, 'utf8')}`);
  assert.ok(!promptZh.includes('hunter22'));
  assert.ok(!promptZh.includes('mySuperPassword123'));
  assert.ok(promptZh.includes('[REDACTED]'));
  assert.ok(promptEn.includes('block#999'));
  assert.ok(promptEn.includes('exit 1'));
  // Ensure no broken surrogate pairs
  assert.equal(Buffer.from(promptZh, 'utf8').toString('utf8'), promptZh);
});

await check('OSC 133 [W58 P0-2]: QUOTED_KV_SECRET_RE resists catastrophic ReDoS on pathological backslashes (< 50ms)', () => {
  const payloads = [
    `password="${'\\'.repeat(64)}`,
    `password="${'\\\\'.repeat(64)}`,
    `token='${'\\'.repeat(96)}`,
  ];

  const start = performance.now();
  for (const payload of payloads) {
    const redacted = blockIndexMod.redactTerminalText(payload);
    assert.equal(typeof redacted.text, 'string');
    const idx = blockIndexMod.createTerminalBlockIndex({ sessionId: 'term-redos' });
    idx.feed(`\x1b]133;A\x07$ \x1b]133;B\x07echo test\n\x1b]133;C\x07${payload}\n\x1b]133;D;0\x07`);
    assert.equal(idx.getBlocks().length, 1);
  }
  const elapsedMs = performance.now() - start;
  assert.ok(elapsedMs < 50, `ReDoS regression: redaction took ${elapsedMs.toFixed(2)}ms (expected < 50ms)`);

  // Escaped quotes & escaped backslashes inside closed quotes still redact properly
  const escapedQuote = blockIndexMod.redactTerminalText('password="foo\\"bar\\\\baz"');
  assert.equal(escapedQuote.text, 'password="[REDACTED]"');
  assert.equal(escapedQuote.redactionCount, 1);
});

// ============================================================================
// SECTION 2: useSmoothStream.ts (Smooth Token Frame Pacing Hook)
// ============================================================================

await check('useSmoothStream: pure computeNextStreamStep paces small chunks & smoothly catches up on bursts', () => {
  const smoothMod = loadTs('src/renderer/hooks/useSmoothStream.ts');

  // dt <= 0 -> no progress
  assert.equal(smoothMod.computeNextStreamStep(10, 100, 0), 10);
  assert.equal(smoothMod.computeNextStreamStep(10, 100, -16), 10);

  // target <= current -> immediate snap
  assert.equal(smoothMod.computeNextStreamStep(50, 20, 16.67), 20);
  assert.equal(smoothMod.computeNextStreamStep(50, 50, 16.67), 50);

  // Small backlog advances gently at charsPerFrame
  const smallNext = smoothMod.computeNextStreamStep(0, 10, 16.67, { charsPerFrame: 2, catchUpRatio: 0.1 });
  assert.ok(smallNext >= 2 && smallNext <= 4, `expected gentle step 2..4, got ${smallNext}`);

  // High-burst 1000-char SSE chunk drains smoothly in <= 35 frames without stalling or overshooting
  let pos = 0;
  let frames = 0;
  const steps = [];
  while (pos < 1000 && frames < 60) {
    const next = smoothMod.computeNextStreamStep(pos, 1000, 16.67);
    assert.ok(next > pos && next <= 1000);
    steps.push(next - pos);
    pos = next;
    frames += 1;
  }
  assert.equal(pos, 1000);
  assert.ok(frames >= 5 && frames <= 35, `expected smooth 5..35 frames for 1000 chars, got ${frames}`);
  // Ease-out property: early frames move faster than final settling frames
  assert.ok(steps[0] > steps[steps.length - 1], `expected ease-out deceleration (${steps[0]} > ${steps[steps.length - 1]})`);

  // Grapheme-safe boundary never splits emoji surrogate pair
  const emojiText = 'hi🚀ok';
  // 'h'(0), 'i'(1), high surrogate (2), low surrogate (3), 'o'(4), 'k'(5)
  assert.equal(smoothMod.advanceGraphemeSafeBoundary(emojiText, 3), 4);
  assert.equal(smoothMod.advanceGraphemeSafeBoundary(emojiText, 2), 2);
});

await check('useSmoothStream: RAF drains burst when streaming=true, snaps on streaming=false & reduced-motion', () => {
  const prevWindow = globalThis.window;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;

  try {
    let reducedMotionMatches = false;
    let nextRafId = 1;
    const rafQueue = new Map();
    const cancelledIds = [];

    globalThis.window = {
      matchMedia: () => ({
        matches: reducedMotionMatches,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }),
    };
    globalThis.requestAnimationFrame = (cb) => {
      const id = nextRafId;
      nextRafId += 1;
      rafQueue.set(id, cb);
      return id;
    };
    globalThis.cancelAnimationFrame = (id) => {
      cancelledIds.push(id);
      rafQueue.delete(id);
    };

    // Case A: streaming=true drains smoothly across RAF frames and stops when caught up
    {
      const h = createHooksHarness();
      const { useSmoothStream } = loadTs('src/renderer/hooks/useSmoothStream.ts', { react: h.reactShim });
      const target = 'Streaming response token burst '.repeat(8); // 248 chars

      let out = h.render(() => useSmoothStream(target, { streaming: true, charsPerFrame: 3 }));
      assert.equal(out, '');
      assert.equal(rafQueue.size, 1);

      let frameTs = 100;
      let ticks = 0;
      while (rafQueue.size > 0 && ticks < 50) {
        const [[id, cb]] = [...rafQueue.entries()];
        rafQueue.delete(id);
        frameTs += 16.67;
        cb(frameTs);
        out = h.render(() => useSmoothStream(target, { streaming: true, charsPerFrame: 3 }));
        ticks += 1;
      }
      assert.equal(out, target);
      assert.ok(ticks >= 4, `expected multi-frame pacing, got ${ticks}`);
      assert.equal(rafQueue.size, 0, 'RAF loop must stop once caught up');

      // Case B: switching streaming -> false snaps immediately even mid-burst
      const largerTarget = target + ' + sudden final chunk!'.repeat(10);
      out = h.render(() => useSmoothStream(largerTarget, { streaming: true }));
      assert.ok(out.length < largerTarget.length);
      assert.equal(rafQueue.size, 1);

      out = h.render(() => useSmoothStream(largerTarget, { streaming: false }));
      assert.equal(out, largerTarget);
      assert.equal(rafQueue.size, 0);
      h.unmount();
    }

    // Case C: prefers-reduced-motion: reduce snaps instantaneously
    {
      reducedMotionMatches = true;
      const h = createHooksHarness();
      const { useSmoothStream } = loadTs('src/renderer/hooks/useSmoothStream.ts', { react: h.reactShim });
      const target = 'Instant reduced motion output';
      const out = h.render(() => useSmoothStream(target, { streaming: true }));
      assert.equal(out, target);
      assert.equal(rafQueue.size, 0);
      h.unmount();
    }

    // Case D: unmount cancels pending RAF cleanly
    {
      reducedMotionMatches = false;
      const h = createHooksHarness();
      const { useSmoothStream } = loadTs('src/renderer/hooks/useSmoothStream.ts', { react: h.reactShim });
      const prevCancelCount = cancelledIds.length;
      h.render(() => useSmoothStream('In flight stream payload...', { streaming: true }));
      assert.equal(rafQueue.size, 1);
      h.unmount();
      assert.equal(rafQueue.size, 0);
      assert.ok(cancelledIds.length > prevCancelCount);
    }

    // Case E [W58 P2-2]: React 19 StrictMode double-render preserves buffer-switch snap cleanly
    {
      reducedMotionMatches = false;
      const h = createHooksHarness();
      const { useSmoothStream } = loadTs('src/renderer/hooks/useSmoothStream.ts', { react: h.reactShim });
      const bufA = 'Session A streaming payload with plenty of characters to pace smoothly';
      const bufB = 'Completely different Session B message buffer';

      h.render(() => useSmoothStream(bufA, { streaming: true, charsPerFrame: 4 }));
      const [[id1, cb1]] = [...rafQueue.entries()];
      rafQueue.delete(id1);
      cb1(116.67);
      const midA = h.render(() => useSmoothStream(bufA, { streaming: true, charsPerFrame: 4 }));
      assert.ok(midA.length > 0 && midA.length < bufA.length, 'mid-stream should be partial');

      // Simulate StrictMode double invocation before committing effects on buffer switch
      const strictPass1 = h.renderWithoutEffects(() => useSmoothStream(bufB, { streaming: true, charsPerFrame: 4 }));
      const strictPass2 = h.renderWithoutEffects(() => useSmoothStream(bufB, { streaming: true, charsPerFrame: 4 }));
      h.flushEffects();
      assert.equal(strictPass1, bufB, 'StrictMode pass 1 must snap cleanly to unrelated buffer B');
      assert.equal(strictPass2, bufB, 'StrictMode pass 2 must stay identical and not slice stale offset');
      assert.equal(rafQueue.size, 0, 'snapped buffer switch must cancel pending RAF');
      h.unmount();
    }
  } finally {
    globalThis.window = prevWindow;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancelRaf;
  }
});

// ============================================================================
// SECTION 3: BinaryPreviewPane.tsx (Images, CSV/TSV, PDF/DOCX/XLSX, Reading State)
// ============================================================================

const binaryMod = loadBinaryPreviewPane(React, 'zh');

await check('BinaryPreview: kind detection & zero-exfiltration offline media URL guard', () => {
  assert.equal(binaryMod.detectBinaryPreviewKind('assets/diagram.png'), 'image');
  assert.equal(binaryMod.detectBinaryPreviewKind('assets/logo.SVG'), 'image');
  assert.equal(binaryMod.detectBinaryPreviewKind('data/report.csv'), 'csv');
  assert.equal(binaryMod.detectBinaryPreviewKind('data/metrics.tsv'), 'tsv');
  assert.equal(binaryMod.detectBinaryPreviewKind('docs/spec.pdf'), 'pdf');
  assert.equal(binaryMod.detectBinaryPreviewKind('docs/plan.docx'), 'docx');
  assert.equal(binaryMod.detectBinaryPreviewKind('sheets/budget.xlsx'), 'xlsx');
  assert.equal(binaryMod.detectBinaryPreviewKind('build/archive.bin'), 'unsupported');
  assert.equal(binaryMod.isBinaryPreviewablePath('docs/spec.pdf'), true);
  assert.equal(binaryMod.isBinaryPreviewablePath('build/archive.bin'), false);

  // Offline media guard: allow local data:image/* and localhost blob:, block remote & script URLs
  assert.equal(binaryMod.isSafeLocalMediaUrl('data:image/png;base64,iVBORw0KGgo='), true);
  assert.equal(binaryMod.isSafeLocalMediaUrl('data:image/webp;base64,UklGRh4='), true);
  assert.equal(binaryMod.isSafeLocalMediaUrl('data:image/svg+xml;charset=utf-8,<svg/>'), true);
  assert.equal(binaryMod.isSafeLocalMediaUrl('blob:http://localhost:5173/1234-abcd'), true);
  assert.equal(binaryMod.isSafeLocalMediaUrl('https://evil.example/tracker.png'), false);
  assert.equal(binaryMod.isSafeLocalMediaUrl('http://10.0.0.1/ssrf.jpg'), false);
  assert.equal(binaryMod.isSafeLocalMediaUrl('javascript:alert(1)'), false);
  assert.equal(binaryMod.isSafeLocalMediaUrl('file:///etc/passwd'), false);
  assert.equal(binaryMod.isSafeLocalMediaUrl('data:text/html,<script>alert(1)</script>'), false);
});

await check('BinaryPreview: RFC-4180 CSV/TSV parser handles quotes, escaped quotes, multiline, BOM & caps', () => {
  const csv = '\uFEFFName,Notes,Secret\r\n"Alice, Jr.","Line 1\nLine ""2""",ok\r\nBob,"a,b,c",password=topSecret99\r\n';
  const parsed = binaryMod.parseDelimitedTable(csv, { delimiter: ',' });
  assert.deepEqual(parsed.headers, ['Name', 'Notes', 'Secret']);
  assert.equal(parsed.rows.length, 2);
  assert.deepEqual(parsed.rows[0], ['Alice, Jr.', 'Line 1\nLine "2"', 'ok']);
  assert.deepEqual(parsed.rows[1], ['Bob', 'a,b,c', 'password=topSecret99']);
  assert.equal(parsed.truncatedRows, false);

  const tsv = 'colA\tcolB\n1\t2\n3\t4\n';
  const parsedTsv = binaryMod.parseDelimitedTable(tsv, { delimiter: '\t' });
  assert.deepEqual(parsedTsv.headers, ['colA', 'colB']);
  assert.equal(parsedTsv.rows.length, 2);

  // Row cap enforcement
  const bigLines = ['id,val'];
  for (let i = 1; i <= 550; i += 1) bigLines.push(`${i},item-${i}`);
  const capped = binaryMod.parseDelimitedTable(bigLines.join('\n'), { maxRows: 500 });
  assert.equal(capped.rows.length, 500);
  assert.equal(capped.totalDataRows, 550);
  assert.equal(capped.truncatedRows, true);
});

await check('BinaryPreview: formatCsvRowsForAgentPrompt & formatDocumentExcerptForAgentPrompt redact & cap <= 4 KiB', () => {
  const rows = [];
  for (let i = 0; i < 120; i += 1) {
    rows.push([
      `服务-${i}`,
      `Bearer tok_secret_value_${i}_abcdef`,
      `详情说明|带竖线\n第二行 ${'测试数据'.repeat(6)}`,
    ]);
  }
  const indices = Array.from({ length: 120 }, (_, i) => i);
  const csvPayload = binaryMod.formatCsvRowsForAgentPrompt({
    path: 'exports/audit.csv',
    headers: ['服务名', '凭据', '描述'],
    rows,
    selectedRowIndices: indices,
    locale: 'zh',
  });
  assert.ok(csvPayload);
  assert.equal(csvPayload.kind, 'binary-csv-rows');
  assert.equal(csvPayload.truncated, true);
  assert.ok(csvPayload.redactionCount >= 1);
  assert.ok(csvPayload.bytes <= 4096, `CSV prompt exceeded 4096 bytes: ${csvPayload.bytes}`);
  assert.equal(Buffer.byteLength(csvPayload.promptText, 'utf8'), csvPayload.bytes);
  assert.ok(!csvPayload.promptText.includes('tok_secret_value_0_abcdef'));
  assert.ok(csvPayload.promptText.includes('[REDACTED]'));
  assert.ok(csvPayload.promptText.includes('\\|'), 'pipes inside Markdown cells must be escaped');

  const docPayload = binaryMod.formatDocumentExcerptForAgentPrompt({
    path: 'specs/architecture.pdf',
    kind: 'pdf',
    page: 4,
    totalPages: 12,
    excerpt: `${'架构设计说明文档段落。'.repeat(400)}\nAPI_KEY=sk-live-secret1234567890`,
    locale: 'en',
  });
  assert.ok(docPayload);
  assert.equal(docPayload.kind, 'binary-document-excerpt');
  assert.equal(docPayload.truncated, true);
  assert.ok(docPayload.redactionCount >= 1);
  assert.ok(docPayload.bytes <= 4096, `Doc excerpt exceeded 4096 bytes: ${docPayload.bytes}`);
  assert.ok(!docPayload.promptText.includes('sk-live-secret1234567890'));
  assert.ok(docPayload.promptText.includes('p.4/12'));
});

await check('BinaryPreview: saveReadingState / loadReadingState isolate by (sessionId, relPath) & handle bad storage', () => {
  const storage = createMemoryStorage();
  binaryMod.saveReadingState('sess-A', 'docs/guide.pdf', { page: 7, scrollTop: 320 }, storage);
  binaryMod.saveReadingState('sess-B', 'docs/guide.pdf', { page: 2, scrollTop: 40 }, storage);
  binaryMod.saveReadingState('sess-A', 'sheets/kpi.xlsx', { sheetIndex: 2, sheetName: 'Q4' }, storage);

  const sA = binaryMod.loadReadingState('sess-A', 'docs/guide.pdf', storage);
  const sB = binaryMod.loadReadingState('sess-B', 'docs/guide.pdf', storage);
  const sXlsx = binaryMod.loadReadingState('sess-A', 'sheets/kpi.xlsx', storage);

  assert.equal(sA.page, 7);
  assert.equal(sA.scrollTop, 320);
  assert.equal(sB.page, 2);
  assert.equal(sXlsx.sheetIndex, 2);
  assert.equal(sXlsx.sheetName, 'Q4');

  // Corrupted storage payload fails closed to null
  storage.setItem(binaryMod.makeReadingStateKey('sess-A', 'broken.pdf'), '{not valid json');
  assert.equal(binaryMod.loadReadingState('sess-A', 'broken.pdf', storage), null);

  binaryMod.clearReadingState('sess-A', 'docs/guide.pdf', storage);
  assert.equal(binaryMod.loadReadingState('sess-A', 'docs/guide.pdf', storage), null);
});

await check('BinaryPreview: SSR renders Image (checkerboard/zoom/dims), blocked remote URL, CSV, PDF & XLSX (ZH & EN)', () => {
  const { BinaryPreviewPane } = binaryMod;
  const { BinaryPreviewPane: BinaryPreviewPaneEn } = loadBinaryPreviewPane(React, 'en');

  // 1. Raster Image (valid data URL)
  const imgHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(BinaryPreviewPane, {
      path: 'assets/preview.png',
      size: 24_576,
      sessionId: 's1',
      mediaUrl: 'data:image/png;base64,iVBORw0KGgo=',
      imageDimensions: { width: 1280, height: 720 },
    }),
  );
  assert.ok(imgHtml.includes('data-testid="binary-preview-checkerboard"'));
  assert.ok(imgHtml.includes('data-testid="binary-preview-zoom-50"'));
  assert.ok(imgHtml.includes('data-testid="binary-preview-zoom-100"'));
  assert.ok(imgHtml.includes('data-testid="binary-preview-zoom-150"'));
  assert.ok(imgHtml.includes('data-testid="binary-preview-zoom-200"'));
  assert.ok(imgHtml.includes('1280 × 720 px'));
  assert.ok(imgHtml.includes('24.0 KB'));
  assert.ok(imgHtml.includes('纯本地离线'));

  // 2. Remote URL blocked (zero-exfiltration)
  const blockedHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(BinaryPreviewPaneEn, {
      path: 'assets/remote.png',
      size: 1024,
      mediaUrl: 'https://tracker.example/pixel.png',
    }),
  );
  assert.ok(blockedHtml.includes('data-testid="binary-preview-blocked-remote"'));
  assert.ok(!blockedHtml.includes('tracker.example/pixel.png'));

  // 3. CSV Table (EN)
  const csvHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(BinaryPreviewPaneEn, {
      path: 'data/users.csv',
      size: 512,
      content: 'id,name\n1,Ada\n2,Linus\n',
    }),
  );
  assert.ok(csvHtml.includes('data-testid="binary-preview-csv-table"'));
  assert.ok(csvHtml.includes('Quote Selected Rows to Agent'));
  assert.ok(csvHtml.includes('Ada'));

  // 4. PDF Preview (EN)
  const pdfHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(BinaryPreviewPaneEn, {
      path: 'docs/manual.pdf',
      size: 180_000,
      documentMeta: { title: 'Ops Manual', pageCount: 3, author: 'SRE' },
      pages: [
        { pageNumber: 1, title: 'Overview', text: 'Page 1 content' },
        { pageNumber: 2, text: 'Page 2 content' },
        { pageNumber: 3, text: 'Page 3 content' },
      ],
    }),
  );
  assert.ok(pdfHtml.includes('Ops Manual'));
  assert.ok(pdfHtml.includes('Page 1 / 3'));
  assert.ok(pdfHtml.includes('Quote Excerpt to Agent'));

  // 5. XLSX Workbook Preview (ZH)
  const xlsxHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(BinaryPreviewPane, {
      path: 'finance/q1.xlsx',
      size: 40_960,
      sheets: [
        { name: 'Summary', headers: ['Metric', 'Value'], rows: [['Revenue', '1200']] },
        { name: 'Details', text: 'Sheet 2 raw summary' },
      ],
    }),
  );
  assert.ok(xlsxHtml.includes('data-testid="binary-preview-sheet-tabs"'));
  assert.ok(xlsxHtml.includes('Summary'));
  assert.ok(xlsxHtml.includes('Details'));
  assert.ok(xlsxHtml.includes('引用选中行给 Agent'));
});

await check('BinaryPreview interactive: zoom, CSV row select -> quote, PDF reading state survives hot reload', () => {
  const storage = createMemoryStorage();
  const quotedPayloads = [];

  // A. Image zoom persists to reading state
  {
    const h = createHooksHarness();
    const { BinaryPreviewPane } = loadBinaryPreviewPane(h.reactShim, 'en');
    const props = {
      path: 'img/shot.png',
      size: 4096,
      sessionId: 'sess-img',
      mediaUrl: 'data:image/png;base64,iVBORw0KGgo=',
      readingStateStorage: storage,
    };
    let tree = h.render(() => BinaryPreviewPane(props));
    assert.equal(h.byTestId(tree, 'binary-preview-img').props['data-zoom'], 100);

    h.byTestId(tree, 'binary-preview-zoom-150').props.onClick();
    tree = h.render(() => BinaryPreviewPane(props));
    assert.equal(h.byTestId(tree, 'binary-preview-img').props['data-zoom'], 150);

    const saved = binaryMod.loadReadingState('sess-img', 'img/shot.png', storage);
    assert.equal(saved.zoom, 150);
    h.unmount();
  }

  // B. CSV row selection + Quote Selected Rows dispatches redacted <= 4 KiB Markdown table
  {
    const h = createHooksHarness();
    const { BinaryPreviewPane } = loadBinaryPreviewPane(h.reactShim, 'en');
    const props = {
      path: 'logs/events.csv',
      size: 2048,
      sessionId: 'sess-csv',
      content: 'service,status,auth\napi,500,Bearer secret_token_abc123456\nworker,200,ok\n',
      onQuoteToAgent: (p) => quotedPayloads.push(p),
      readingStateStorage: storage,
    };
    let tree = h.render(() => BinaryPreviewPane(props));
    assert.equal(h.byTestId(tree, 'binary-preview-quote-rows').props.disabled, true);

    h.byTestId(tree, 'binary-preview-csv-row-0').props.onClick({ shiftKey: false });
    tree = h.render(() => BinaryPreviewPane(props));
    assert.equal(h.byTestId(tree, 'binary-preview-quote-rows').props.disabled, false);

    h.byTestId(tree, 'binary-preview-quote-rows').props.onClick();
    assert.equal(quotedPayloads.length, 1);
    assert.equal(quotedPayloads[0].kind, 'binary-csv-rows');
    assert.ok(quotedPayloads[0].bytes <= 4096);
    assert.ok(!quotedPayloads[0].promptText.includes('secret_token_abc123456'));
    assert.ok(quotedPayloads[0].promptText.includes('[REDACTED]'));
    assert.ok(quotedPayloads[0].promptText.includes('| 1 | api | 500 |'));
    h.unmount();
  }

  // C. PDF reading state preserved across full remount / file hot reload + Quote Excerpt
  {
    const h1 = createHooksHarness();
    const { BinaryPreviewPane: Pane1 } = loadBinaryPreviewPane(h1.reactShim, 'en');
    const pdfPagesV1 = [
      { pageNumber: 1, text: 'Intro page' },
      { pageNumber: 2, text: 'Middle page' },
      { pageNumber: 3, text: 'Hot page token=acf_secret_11223344' },
    ];
    let tree = h1.render(() => Pane1({
      path: 'docs/runbook.pdf',
      size: 90_000,
      sessionId: 'sess-doc',
      pages: pdfPagesV1,
      readingStateStorage: storage,
      onQuoteToAgent: (p) => quotedPayloads.push(p),
    }));
    // Navigate to page 3
    h1.byTestId(tree, 'binary-preview-page-select').props.onChange({ target: { value: '3' } });
    tree = h1.render(() => Pane1({
      path: 'docs/runbook.pdf',
      size: 90_000,
      sessionId: 'sess-doc',
      pages: pdfPagesV1,
      readingStateStorage: storage,
      onQuoteToAgent: (p) => quotedPayloads.push(p),
    }));
    assert.equal(h1.byTestId(tree, 'binary-preview-page-select').props.value, 3);
    h1.unmount();

    // Simulate file hot reload (brand-new component mount with updated content!)
    const h2 = createHooksHarness();
    const { BinaryPreviewPane: Pane2 } = loadBinaryPreviewPane(h2.reactShim, 'en');
    const pdfPagesV2 = [
      { pageNumber: 1, text: 'Intro page (reloaded)' },
      { pageNumber: 2, text: 'Middle page (reloaded)' },
      { pageNumber: 3, text: 'Reloaded page 3 token=acf_secret_99887766' },
    ];
    const reloadedTree = h2.render(() => Pane2({
      path: 'docs/runbook.pdf',
      size: 91_200,
      sessionId: 'sess-doc',
      pages: pdfPagesV2,
      readingStateStorage: storage,
      onQuoteToAgent: (p) => quotedPayloads.push(p),
    }));
    assert.equal(h2.byTestId(reloadedTree, 'binary-preview-page-select').props.value, 3);
    assert.ok(h2.textOf(h2.byTestId(reloadedTree, 'binary-preview-doc-text')).includes('Reloaded page 3'));
    assert.ok(h2.byTestId(reloadedTree, 'binary-preview-reading-restored'));

    // Click Quote Excerpt -> dispatches redacted page 3 excerpt
    h2.byTestId(reloadedTree, 'binary-preview-quote-excerpt').props.onClick();
    assert.equal(quotedPayloads.length, 2);
    assert.equal(quotedPayloads[1].kind, 'binary-document-excerpt');
    assert.equal(quotedPayloads[1].page, 3);
    assert.ok(quotedPayloads[1].bytes <= 4096);
    assert.ok(!quotedPayloads[1].promptText.includes('acf_secret_99887766'));
    assert.ok(quotedPayloads[1].promptText.includes('[REDACTED]'));
    h2.unmount();
  }
});

// ============================================================================
// SECTION 4: Static Design System, Motion & Security Guard Assertions
// ============================================================================

await check('Static guards: zero transition-all, reduced-motion, zero antd, zero eslint-disable in renderer, offline-only', () => {
  const ownedSources = [
    'src/main/local-agent/terminal-block-index.ts',
    'src/renderer/hooks/useSmoothStream.ts',
    'src/renderer/local-agent/components/BinaryPreviewPane.tsx',
  ];
  for (const rel of ownedSources) {
    const src = fs.readFileSync(path.join(DESKTOP_ROOT, rel), 'utf8');
    assert.ok(!/\btransition-all\b/.test(src), `${rel} must not use transition-all`);
    assert.ok(!/transition\s*:\s*all\b/i.test(src), `${rel} must not use transition: all`);
    assert.ok(!/from\s+['"](?:antd|@ant-design\/)/.test(src), `${rel} must not import antd`);
    assert.ok(!/\bfetch\s*\(/.test(src), `${rel} must remain strictly offline (no fetch)`);
    assert.ok(!/\bXMLHttpRequest\b/.test(src), `${rel} must remain strictly offline (no XHR)`);
    if (rel.startsWith('src/renderer/')) {
      assert.ok(!/eslint-disable/.test(src), `${rel} must not contain eslint-disable (renderer noInlineConfig)`);
    }
  }

  const paneSrc = fs.readFileSync(
    path.join(DESKTOP_ROOT, 'src/renderer/local-agent/components/BinaryPreviewPane.tsx'),
    'utf8',
  );
  assert.ok(paneSrc.includes('motion-reduce:transition-none'), 'BinaryPreviewPane must include motion-reduce fallback');
  assert.ok(!/\bbg-white\b|\bbg-black\b|\btext-white\b|\btext-black\b/.test(paneSrc), 'BinaryPreviewPane must use semantic tokens');

  const hookSrc = fs.readFileSync(
    path.join(DESKTOP_ROOT, 'src/renderer/hooks/useSmoothStream.ts'),
    'utf8',
  );
  assert.ok(hookSrc.includes('prefers-reduced-motion: reduce'), 'useSmoothStream must honor prefers-reduced-motion');

  // W58 P2-2: zero ref mutations during render body of useSmoothStream, and unconditional hook call in ConversationStep
  const hookFnStart = hookSrc.indexOf('export function useSmoothStream(');
  const firstEffectIdx = hookSrc.indexOf('useEffect(', hookFnStart);
  assert.ok(hookFnStart >= 0 && firstEffectIdx > hookFnStart);
  const preEffectBody = hookSrc.slice(hookFnStart, firstEffectIdx);
  assert.ok(!/\.current\s*=/.test(preEffectBody), 'useSmoothStream must not mutate refs during render');
  const secondEffectIdx = hookSrc.indexOf('useEffect(', firstEffectIdx + 10);
  const betweenEffectsBody = hookSrc.slice(
    hookSrc.indexOf('}, [respectReducedMotion]);', firstEffectIdx),
    secondEffectIdx,
  );
  assert.ok(!/\.current\s*=/.test(betweenEffectsBody), 'useSmoothStream must not mutate refs in render body');

  const convStepSrc = fs.readFileSync(
    path.join(DESKTOP_ROOT, 'src/renderer/local-agent/components/ConversationStep.tsx'),
    'utf8',
  );
  const smoothCompStart = convStepSrc.indexOf('function SmoothStreamingMessageText(');
  const smoothCompEnd = convStepSrc.indexOf('\n}\n', smoothCompStart);
  const smoothCompBody = convStepSrc.slice(smoothCompStart, smoothCompEnd);
  assert.ok(
    smoothCompBody.includes("hook: SmoothStreamModule['useSmoothStream']") &&
      smoothCompBody.includes('hook(text, { streaming: true })') &&
      !/hook\s*\?\s*hook\(/.test(smoothCompBody),
    'ConversationStep SmoothStreamingMessageText must accept non-nullable hook and call it unconditionally',
  );

  // W58 P2-1: WorkbenchConversation must append (not overwrite) quotes from binary & terminal-block sources
  const wbConvSrc = fs.readFileSync(
    path.join(DESKTOP_ROOT, 'src/renderer/local-agent/components/WorkbenchConversation.tsx'),
    'utf8',
  );
  const shouldAppendStart = wbConvSrc.indexOf('const shouldAppend =');
  const shouldAppendEnd = wbConvSrc.indexOf('if (shouldAppend)', shouldAppendStart);
  const shouldAppendBlock = wbConvSrc.slice(shouldAppendStart, shouldAppendEnd);
  for (const source of ['binary-csv-rows', 'binary-document-excerpt', 'terminal-block']) {
    assert.ok(
      shouldAppendBlock.includes(`'${source}'`),
      `WorkbenchConversation shouldAppend must include '${source}' so drafts are not overwritten`,
    );
  }
});

console.log(`\nPASS: ${passed} checks passed in desktop-osc133-and-preview.selftest.mjs`);
