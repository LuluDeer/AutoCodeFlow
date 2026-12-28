/**
 * Desktop Interactive Diff Hunk Action Bar + Terminal Send-to-Agent Bridge Selftest
 *
 * Covers:
 *  1. `git-hunk-parser.ts` unit & security boundary tests (splitting, line counts,
 *     64 KB cap, path traversal, binary/new/deleted/rename/symlink/truncation, smuggling,
 *     citation chip `filePath:Lstart-Lend` & local secret redaction).
 *  2. End-to-end real Git repo integration: `git diff` -> `parseGitDiffHunks` ->
 *     main-process `validateGitHunkPatch` -> `gitWriteFromIpc` (`stageHunk`,
 *     `unstageHunk`, `revertHunk`) + `executeGitHunkAction` payload contract.
 *  3. `TerminalSendToAgentBar.tsx` pure extraction tests via real `smart-error-detector.ts`
 *     (last-error preference, ANSI stripping, tail fallback, local secret redaction,
 *     strict <= 4 KB UTF-8 cap on ASCII & CJK inputs).
 *  4. SSR (`react-dom/server`) render smoke + interactive state machine tests
 *     (2-click inline revert confirm + Escape cancel, stage/unstage, quote chip,
 *     terminal send error/tail & selection quote with mousedown preservation, ZH/EN).
 *  5. CSS / Design System / A11y / Security static guard assertions.
 *
 * Run via:
 *   node apps/executor-desktop/tests/desktop-hunk-terminal-bridge.selftest.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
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
    if (spec.startsWith('node:') || spec === 'fs' || spec === 'path' || spec === 'os' || spec === 'crypto' || spec === 'child_process') {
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

/** Minimal synchronous hook harness for testing interactive event handlers without jsdom. */
function createInteractiveHarness() {
  const states = [];
  const refs = [];
  let stateCursor = 0;
  let refCursor = 0;
  let rerenderCount = 0;

  const reactShim = {
    __esModule: true,
    createElement(type, props, ...children) {
      const flat = children.flat(Infinity).filter(
        (v) => v !== null && v !== undefined && v !== false && v !== true,
      );
      return {
        type: typeof type === 'function' ? (type.name || 'Component') : String(type),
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
    useMemo(factory) {
      return factory();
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
    }
    return out;
  }

  function byTestId(tree, testId) {
    return walk(tree).filter((n) => n?.props?.['data-testid'] === testId);
  }

  return {
    reactShim,
    render,
    byTestId,
    getRerenderCount: () => rerenderCount,
  };
}

function createLucideNodeStub(reactShim) {
  return new Proxy({}, {
    get(_target, prop) {
      return function Icon(props) {
        return reactShim.createElement('svg', { 'data-icon': String(prop), ...(props || {}) });
      };
    },
  });
}

// Load real renderer pure modules once for unit suites
const smartErrorDetector = loadTs('src/renderer/utils/smart-error-detector.ts');
const gitDiff = loadTs('src/renderer/local-agent/git-diff.ts');
const terminalClipboard = loadTs('src/renderer/local-agent/terminal-clipboard.ts');
const hunkParser = loadTs('src/renderer/local-agent/git-hunk-parser.ts', {
  '../utils/smart-error-detector': smartErrorDetector,
});

// ── Suite 1: git-hunk-parser.ts unit & security boundaries ───────────────────

async function testGitHunkParser() {
  // 1.1 Multi-hunk parsing + headerLineIndex parity with parseGitDiff
  const multiDiff = [
    'diff --git a/src/app.ts b/src/app.ts',
    'index 1111111..2222222 100644',
    '--- a/src/app.ts',
    '+++ b/src/app.ts',
    '@@ -2,3 +2,4 @@ export function init() {',
    ' const a = 1;',
    '-const b = 2;',
    '+const b = 20;',
    '+const c = 30;',
    ' return a + b;',
    '@@ -18,2 +19,2 @@ export function done() {',
    '-return false;',
    '+return true;',
    ' }',
    '',
  ].join('\n');

  const parsed = hunkParser.parseGitDiffHunks('src/app.ts', multiDiff);
  const diffViewParsed = gitDiff.parseGitDiff({ path: 'src/app.ts', diff: multiDiff });

  assert.equal(parsed.pathValid, true);
  assert.equal(parsed.binary, false);
  assert.equal(parsed.hunks.length, 2);
  assert.equal(parsed.hunkByHeaderLine.size, 2);

  const [h0, h1] = parsed.hunks;
  assert.equal(h0.index, 0);
  assert.equal(h0.headerLineIndex, 4);
  assert.equal(diffViewParsed.lines[h0.headerLineIndex].kind, 'hunk');
  assert.equal(parsed.hunkByHeaderLine.get(4), h0);
  assert.equal(h0.oldStart, 2);
  assert.equal(h0.oldCount, 3);
  assert.equal(h0.newStart, 2);
  assert.equal(h0.newCount, 4);
  assert.equal(h0.added, 2);
  assert.equal(h0.removed, 1);
  assert.equal(h0.citation, 'src/app.ts:L2-L5');
  assert.equal(h0.heading, 'export function init() {');
  assert.equal(h0.patchable, true);
  assert.ok(h0.patch.startsWith('--- a/src/app.ts\n+++ b/src/app.ts\n@@ -2,3 +2,4 @@ export function init() {\n'));
  assert.ok(h0.patch.endsWith('\n'));
  assert.ok(h0.patchBytes <= hunkParser.GIT_HUNK_PATCH_MAX_BYTES);

  assert.equal(h1.index, 1);
  assert.equal(h1.headerLineIndex, 10);
  assert.equal(diffViewParsed.lines[h1.headerLineIndex].kind, 'hunk');
  assert.equal(h1.citation, 'src/app.ts:L19-L20');
  assert.equal(h1.patchable, true);
  assert.ok(!h1.patch.includes('const b = 20'), 'hunk 1 patch must not include hunk 0 lines');

  // 1.2 Omitted ,1 count + pure deletion + no-newline marker + CRLF + hunk-only diff
  const edgeDiff = [
    '@@ -5 +5 @@',
    '-old5',
    '+new5',
    '\\ No newline at end of file',
    '@@ -10,3 +10,0 @@',
    '-delA',
    '-delB',
    '-delC',
    '',
  ].join('\r\n');
  const edgeParsed = hunkParser.parseGitDiffHunks('pkg/util.ts', edgeDiff);
  assert.equal(edgeParsed.hunks.length, 2);
  assert.equal(edgeParsed.hunks[0].patchable, true);
  assert.equal(edgeParsed.hunks[0].header, '@@ -5,1 +5,1 @@');
  assert.equal(edgeParsed.hunks[0].citation, 'pkg/util.ts:L5-L5');
  assert.ok(edgeParsed.hunks[0].patch.includes('\\ No newline at end of file'));
  assert.equal(edgeParsed.hunks[1].patchable, true);
  assert.equal(edgeParsed.hunks[1].citation, 'pkg/util.ts:L10-L12', 'pure deletion cites oldStart..oldEnd');

  // 1.3 > 64 KB hunk rejected fail-closed
  const hugeLine = 'a'.repeat(hunkParser.GIT_HUNK_PATCH_MAX_BYTES + 128);
  const hugeDiff = `--- a/big.txt\n+++ b/big.txt\n@@ -1,1 +1,1 @@\n-old\n+${hugeLine}\n`;
  const hugeParsed = hunkParser.parseGitDiffHunks('big.txt', hugeDiff);
  assert.equal(hugeParsed.hunks.length, 1);
  assert.equal(hugeParsed.hunks[0].patchable, false);
  assert.equal(hugeParsed.hunks[0].patch, null);
  assert.equal(hugeParsed.hunks[0].unpatchableReason, 'patch_too_large');
  assert.ok(hugeParsed.hunks[0].patchBytes > hunkParser.GIT_HUNK_PATCH_MAX_BYTES);

  // 1.4 Path traversal, absolute path, Windows separator, .git, URL rejected
  for (const badPath of ['../escape.ts', '/etc/passwd', 'src\\win.ts', '.git/config', 'https://evil.test/a.ts', '']) {
    assert.equal(hunkParser.isValidGitHunkRelPath(badPath), false, `must reject path: ${badPath}`);
    const badRes = hunkParser.parseGitDiffHunks(badPath, '@@ -1,1 +1,1 @@\n-a\n+b\n');
    assert.equal(badRes.pathValid, false);
    assert.equal(badRes.hunks[0].patchable, false);
    assert.equal(badRes.hunks[0].unpatchableReason, 'invalid_path');
  }

  // 1.5 Binary, new/deleted file, symlink/rename/mode, NUL byte, truncation, multi-file smuggling
  const binRes = hunkParser.parseGitDiffHunks('img.png', 'Binary files a/img.png and b/img.png differ\n');
  assert.equal(binRes.binary, true);
  assert.equal(binRes.fileUnpatchableReason, 'binary_diff');
  assert.equal(binRes.hunks.length, 0);

  const newFileDiff = [
    'diff --git a/new.ts b/new.ts',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/new.ts',
    '@@ -0,0 +1,2 @@',
    '+export const x = 1;',
    '+export const y = 2;',
  ].join('\n');
  const newFileRes = hunkParser.parseGitDiffHunks('new.ts', newFileDiff);
  assert.equal(newFileRes.hunks.length, 1);
  assert.equal(newFileRes.hunks[0].patchable, false);
  assert.equal(newFileRes.hunks[0].unpatchableReason, 'new_or_deleted_file');
  // Quote still works for text hunks of new files!
  const newFileQuote = hunkParser.buildHunkQuotePayload(newFileRes.hunks[0], { locale: 'en' });
  assert.equal(newFileQuote.chipLabel, 'new.ts:L1-L2');
  assert.ok(newFileQuote.promptText.includes('new.ts:L1-L2'));

  const symlinkDiff = [
    'diff --git a/link.txt b/link.txt',
    'index 1111111..2222222 120000',
    '--- a/link.txt',
    '+++ b/link.txt',
    '@@ -1,1 +1,1 @@',
    '-a',
    '+/etc/passwd',
  ].join('\n');
  const symRes = hunkParser.parseGitDiffHunks('link.txt', symlinkDiff);
  assert.equal(symRes.hunks[0].patchable, false);
  assert.equal(symRes.hunks[0].unpatchableReason, 'rename_or_mode_change');

  const nulRes = hunkParser.parseGitDiffHunks('a.ts', '@@ -1,1 +1,1 @@\n-a\n+b\u0000c\n');
  assert.equal(nulRes.hunks[0].patchable, false);
  assert.equal(nulRes.hunks[0].unpatchableReason, 'null_byte');

  const truncDiff = '--- a/a.ts\n+++ b/a.ts\n@@ -1,4 +1,4 @@\n line1\n-line2\n';
  const truncRes = hunkParser.parseGitDiffHunks('a.ts', truncDiff, { truncated: true });
  assert.equal(truncRes.hunks[0].patchable, false);
  assert.equal(truncRes.hunks[0].unpatchableReason, 'truncated_diff');

  // Multi-file smuggling with diff --git stops before second file
  const smuggle1 = `${multiDiff}diff --git a/evil.ts b/evil.ts\n--- a/evil.ts\n+++ b/evil.ts\n@@ -1,1 +1,1 @@\n-ok\n+pwned\n`;
  const smuggle1Res = hunkParser.parseGitDiffHunks('src/app.ts', smuggle1);
  assert.equal(smuggle1Res.hunks.length, 2, 'must ignore hunks from second file');

  // Headerless second-file smuggling after hunk fails closed
  const smuggle2 = '--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n-old\n+new\n--- a/b.ts\n+++ b/b.ts\n@@ -1,1 +1,1 @@\n-x\n+y\n';
  const smuggle2Res = hunkParser.parseGitDiffHunks('a.ts', smuggle2);
  assert.equal(smuggle2Res.hunks.length, 1);
  assert.equal(smuggle2Res.hunks[0].patchable, false);
  assert.equal(smuggle2Res.hunks[0].unpatchableReason, 'malformed_hunk');

  // Mismatched header path fails closed
  const mismatchRes = hunkParser.parseGitDiffHunks('b.ts', '--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n-a\n+b\n');
  assert.equal(mismatchRes.hunks[0].patchable, false);
  assert.equal(mismatchRes.hunks[0].unpatchableReason, 'invalid_path');

  // 1.6 buildHunkQuotePayload bounds <= 4000 chars and redacts secrets locally
  const secretDiff = [
    '--- a/src/auth.ts',
    '+++ b/src/auth.ts',
    '@@ -10,2 +10,3 @@',
    ' const url = "https://api.example.com";',
    '-const token = "old";',
    '+const token = "sk-live-secret-1234567890abcdef";',
    '+const db = "postgres://admin:SuperPass123@db.internal:5432/app";',
  ].join('\n');
  const secretHunk = hunkParser.parseGitDiffHunks('src/auth.ts', secretDiff).hunks[0];
  const quote = hunkParser.buildHunkQuotePayload(secretHunk, { locale: 'zh' });
  assert.equal(quote.chipLabel, 'src/auth.ts:L10-L12');
  assert.ok(quote.redactionCount >= 2, `expected >=2 redactions, got ${quote.redactionCount}`);
  assert.ok(!quote.promptText.includes('sk-live-secret-1234567890abcdef'));
  assert.ok(!quote.promptText.includes('SuperPass123'));
  assert.ok(quote.promptText.includes('[REDACTED]'));
  assert.ok(quote.promptText.length <= hunkParser.HUNK_QUOTE_MAX_CHARS);

  const bigQuote = hunkParser.buildHunkQuotePayload(hugeParsed.hunks[0], { locale: 'en' });
  assert.equal(bigQuote.truncated, true);
  assert.ok(bigQuote.promptText.length <= hunkParser.HUNK_QUOTE_MAX_CHARS);
}

// ── Suite 2: Real Git Repo Integration (parseGitDiffHunks -> git-write.ts) ───

async function testRealGitHunkEndToEnd() {
  const mainGitWrite = loadTs('src/main/local-agent/git-write.ts');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-hunk-bridge-e2e-'));
  try {
    const repo = path.join(base, 'repo');
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });

    const git = (args) => execFileSync('git', args, {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const initialLines = Array.from({ length: 22 }, (_, i) => `export const line${String(i + 1).padStart(2, '0')} = ${i + 1};`);
    fs.writeFileSync(path.join(repo, 'src', 'demo.ts'), `${initialLines.join('\n')}\n`, 'utf8');

    git(['init', '-q']);
    git(['config', 'user.name', 'Bridge E2E']);
    git(['config', 'user.email', 'bridge@example.invalid']);
    git(['config', 'commit.gpgsign', 'false']);
    git(['add', '--', 'src/demo.ts']);
    git(['commit', '-q', '-m', 'init']);

    // Edit two separated lines -> two independent hunks in real `git diff`
    const modified = [...initialLines];
    modified[1] = 'export const line02 = 200;';
    modified[18] = 'export const line19 = 1900;';
    fs.writeFileSync(path.join(repo, 'src', 'demo.ts'), `${modified.join('\n')}\n`, 'utf8');

    const realDiff = git(['diff', '--', 'src/demo.ts']);
    const parsedFile = hunkParser.parseGitDiffHunks('src/demo.ts', realDiff);
    assert.equal(parsedFile.hunks.length, 2, 'real git diff must split into 2 hunks');
    assert.equal(parsedFile.hunks[0].patchable, true);
    assert.equal(parsedFile.hunks[1].patchable, true);

    // Every patch produced by renderer parser must pass main-process validateGitHunkPatch
    for (const h of parsedFile.hunks) {
      const validated = mainGitWrite.validateGitHunkPatch(h.patch, 'src/demo.ts');
      assert.ok(validated.includes('--- a/src/demo.ts'));
      assert.ok(validated.includes('+++ b/src/demo.ts'));
    }

    const audits = [];
    const deps = {
      resolveWorkspaceRoot: async () => repo,
      recordAudit: async (_sid, audit) => {
        audits.push(audit);
        return { stepId: `step-${audits.length}`, seq: audits.length };
      },
      isWriteEnabled: () => true,
      log: () => undefined,
    };

    // Load GitHunkActionBar pure executor and pipe directly into main-process gitWriteFromIpc!
    const hunkBarMod = loadTs('src/renderer/local-agent/components/GitHunkActionBar.tsx', {
      '../../i18n': { getRendererLocale: () => 'zh' },
      '../../ui': createUiStub(React),
      '../../components/shell/desktop-workstation-events': { requestWorkbenchPrefill: () => undefined },
      '../git-hunk-parser': hunkParser,
    }, true);

    const bridgePayloads = [];
    const realBridge = async (req) => {
      bridgePayloads.push(req);
      try {
        const data = await mainGitWrite.gitWriteFromIpc(req, deps);
        return { ok: true, data };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    };

    // 2.1 Stage hunk 0 only
    const stageRes = await hunkBarMod.executeGitHunkAction({
      sessionId: 'sess-e2e',
      action: 'stageHunk',
      hunk: parsedFile.hunks[0],
      bridge: realBridge,
      locale: 'zh',
    });
    assert.equal(stageRes.ok, true);
    assert.deepEqual(Object.keys(bridgePayloads[0]).sort(), ['action', 'patch', 'path', 'sessionId']);
    const stagedDiff = git(['diff', '--cached', '--', 'src/demo.ts']);
    assert.ok(stagedDiff.includes('line02 = 200'), 'hunk 0 must be staged');
    assert.ok(!stagedDiff.includes('line19 = 1900'), 'hunk 1 must stay unstaged');

    // 2.2 Unstage hunk 0 via parsed staged diff
    const parsedStaged = hunkParser.parseGitDiffHunks('src/demo.ts', stagedDiff);
    assert.equal(parsedStaged.hunks.length, 1);
    const unstageRes = await hunkBarMod.executeGitHunkAction({
      sessionId: 'sess-e2e',
      action: 'unstageHunk',
      hunk: parsedStaged.hunks[0],
      bridge: realBridge,
      locale: 'en',
    });
    assert.equal(unstageRes.ok, true);
    assert.equal(git(['diff', '--cached', '--', 'src/demo.ts']).trim(), '', 'index must be clean after unstageHunk');

    // 2.3 Revert hunk 1 only
    const revertRes = await hunkBarMod.executeGitHunkAction({
      sessionId: 'sess-e2e',
      action: 'revertHunk',
      hunk: parsedFile.hunks[1],
      bridge: realBridge,
      locale: 'zh',
    });
    assert.equal(revertRes.ok, true);
    const diskContent = fs.readFileSync(path.join(repo, 'src', 'demo.ts'), 'utf8');
    assert.ok(diskContent.includes('line02 = 200;'), 'hunk 0 must remain modified on disk');
    assert.ok(diskContent.includes('line19 = 19;') && !diskContent.includes('line19 = 1900;'), 'hunk 1 must be reverted');
    assert.deepEqual(audits.map((a) => a.action), ['stageHunk', 'unstageHunk', 'revertHunk']);

    // 2.4 Guard rejections before IPC is ever invoked
    const beforeCalls = bridgePayloads.length;
    const noSession = await hunkBarMod.executeGitHunkAction({
      sessionId: '   ',
      action: 'stageHunk',
      hunk: parsedFile.hunks[0],
      bridge: realBridge,
    });
    assert.equal(noSession.ok, false);
    const noBridge = await hunkBarMod.executeGitHunkAction({
      sessionId: 'sess-e2e',
      action: 'stageHunk',
      hunk: parsedFile.hunks[0],
      bridge: null,
    });
    assert.equal(noBridge.ok, false);
    const unpatchable = await hunkBarMod.executeGitHunkAction({
      sessionId: 'sess-e2e',
      action: 'stageHunk',
      hunk: { ...parsedFile.hunks[0], patchable: false, patch: null, unpatchableReason: 'patch_too_large' },
      bridge: realBridge,
    });
    assert.equal(unpatchable.ok, false);
    assert.equal(bridgePayloads.length, beforeCalls, 'rejected guards must not invoke IPC bridge');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

// ── Suite 3: TerminalSendToAgentBar pure extraction & <= 4 KB bounds ─────────

async function testTerminalExtractionAndBounds() {
  const termMod = loadTs('src/renderer/local-agent/components/TerminalSendToAgentBar.tsx', {
    '../../i18n': { getRendererLocale: () => 'zh' },
    '../../ui': createUiStub(React),
    '../../components/shell/desktop-workstation-events': { requestWorkbenchPrefill: () => undefined },
    '../../utils/smart-error-detector': smartErrorDetector,
    '../terminal-clipboard': terminalClipboard,
    '../git-hunk-parser': hunkParser,
  }, true);

  // 3.1 ANSI control stripping
  const stripped = termMod.stripTerminalControlSequences('\u001b[31mERROR\u001b[0m: fail\u0000\r\nnext');
  assert.equal(stripped, 'ERROR: fail\nnext');

  // 3.2 Prefers latest command's error over older command's error & redacts secrets
  const lines = [
    { id: '1', kind: 'input', text: '$ kubectl get pods' },
    { id: '2', kind: 'output', text: 'api-0   0/1   CrashLoopBackOff   5   2m' },
    { id: '3', kind: 'input', text: '$ npm run typecheck' },
    { id: '4', kind: 'output', text: '\u001b[31msrc/auth.ts(42,7): error TS2322: Type \'string\' is not assignable to type \'number\'.\u001b[0m' },
    { id: '5', kind: 'output', text: 'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0In0.sig12345678' },
  ];
  const errPayload = termMod.extractTerminalErrorOrTail(lines, { locale: 'en', tabLabel: 'Terminal 1' });
  assert.ok(errPayload, 'must extract error payload');
  assert.equal(errPayload.kind, 'terminal-error');
  assert.equal(errPayload.detection.category, 'typescript', 'must pick latest command TS error over older K8s error');
  assert.ok(errPayload.redactionCount >= 1, 'must redact Bearer/JWT secret locally');
  assert.ok(!errPayload.promptText.includes('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'));
  assert.ok(errPayload.promptText.includes('[REDACTED]'));
  assert.ok(!errPayload.promptText.includes('\u001b['), 'must strip ANSI escapes');
  assert.ok(errPayload.bytes <= termMod.TERMINAL_QUOTE_MAX_BYTES);
  assert.equal(errPayload.bytes, hunkParser.utf8ByteLength(errPayload.promptText));

  // 3.3 Tail fallback when no structured error exists + secret redaction
  const normalLines = [
    { id: '1', kind: 'input', text: '$ echo status' },
    { id: '2', kind: 'output', text: 'service started on port 3000' },
    { id: '3', kind: 'output', text: 'DATABASE_URL=postgres://root:TopSecret99@localhost:5432/acf' },
    { id: '4', kind: 'output', text: 'ready in 142ms' },
  ];
  const tailPayload = termMod.extractTerminalErrorOrTail(normalLines, { locale: 'zh', tabLabel: '终端 1' });
  assert.ok(tailPayload);
  assert.equal(tailPayload.kind, 'terminal-tail');
  assert.equal(tailPayload.detection, null);
  assert.ok(tailPayload.redactionCount >= 1);
  assert.ok(!tailPayload.promptText.includes('TopSecret99'));
  assert.ok(tailPayload.promptText.includes('ready in 142ms'));
  assert.ok(tailPayload.bytes <= termMod.TERMINAL_QUOTE_MAX_BYTES);

  // 3.4 Empty lines -> null
  assert.equal(termMod.extractTerminalErrorOrTail([]), null);
  assert.equal(termMod.extractTerminalErrorOrTail([{ text: '   \u001b[0m  ' }]), null);

  // 3.5 Strict <= 4 KB UTF-8 cap on huge ASCII and multi-byte CJK tail & selection
  const hugeAsciiLines = Array.from({ length: 120 }, (_, i) => ({
    id: String(i),
    kind: 'output',
    text: `line-${i}: ${'x'.repeat(200)}`,
  }));
  const hugeTail = termMod.extractTerminalErrorOrTail(hugeAsciiLines, { locale: 'en' });
  assert.ok(hugeTail);
  assert.equal(hugeTail.truncated, true);
  assert.ok(hugeTail.bytes <= termMod.TERMINAL_QUOTE_MAX_BYTES, `huge ASCII tail ${hugeTail.bytes} > 4096`);
  assert.ok(hugeTail.promptText.endsWith('\n```'), 'code fence must remain properly closed');
  assert.ok(hugeTail.promptText.includes('line-119:'), 'tail truncation must preserve newest output');

  const hugeCjkSelection = '中文终端报错日志输出行，包含多字节字符与关键信息。'.repeat(250);
  const cjkQuote = termMod.buildTerminalSelectionQuote(hugeCjkSelection, { locale: 'zh', tabLabel: '终端 2' });
  assert.ok(cjkQuote);
  assert.equal(cjkQuote.kind, 'terminal-selection');
  assert.equal(cjkQuote.truncated, true);
  assert.ok(cjkQuote.bytes <= termMod.TERMINAL_QUOTE_MAX_BYTES, `CJK selection ${cjkQuote.bytes} > 4096`);
  assert.equal(cjkQuote.bytes, hunkParser.utf8ByteLength(cjkQuote.promptText));
  assert.ok(cjkQuote.promptText.endsWith('\n```'), 'CJK selection fence must stay closed');

  // 3.6 Selection redacts credentials & rejects empty/ANSI-only selection
  assert.equal(termMod.buildTerminalSelectionQuote('   \u001b[32m  \u001b[0m  '), null);
  const selSecret = termMod.buildTerminalSelectionQuote(
    '\u001b[33mexport API_KEY=sk-proj-verysecret1234567890\u001b[0m\nfailed to connect',
    { locale: 'en' },
  );
  assert.ok(selSecret);
  assert.ok(selSecret.redactionCount >= 1);
  assert.ok(!selSecret.promptText.includes('sk-proj-verysecret1234567890'));
  assert.ok(selSecret.promptText.includes('[REDACTED]'));
  assert.ok(selSecret.bytes <= termMod.TERMINAL_QUOTE_MAX_BYTES);
}

// ── Suite 4: SSR Render Smoke + Interactive State Machines ───────────────────

async function testSsrAndInteractions() {
  const sampleDiff = '--- a/src/demo.ts\n+++ b/src/demo.ts\n@@ -2,2 +2,3 @@\n const a = 1;\n-const b = 2;\n+const b = 3;\n+const c = 4;\n';
  const sampleHunk = hunkParser.parseGitDiffHunks('src/demo.ts', sampleDiff).hunks[0];
  const unpatchableHunk = { ...sampleHunk, patchable: false, patch: null, unpatchableReason: 'patch_too_large' };

  const prefills = [];
  const hunkBarModSsr = loadTs('src/renderer/local-agent/components/GitHunkActionBar.tsx', {
    '../../i18n': { getRendererLocale: () => 'zh' },
    '../../ui': createUiStub(React),
    '../../components/shell/desktop-workstation-events': {
      requestWorkbenchPrefill: (d) => prefills.push(d),
    },
    '../git-hunk-parser': hunkParser,
  }, true);

  // 4.1 SSR render smoke (GitHunkActionBar + HunkSnippetChip in ZH & EN, unstaged/staged/combined/unpatchable)
  const stubBridge = async () => ({ ok: true, data: { action: 'stageHunk', summary: 'ok', auditStepId: 's1', auditOk: true } });

  const zhUnstagedHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(hunkBarModSsr.GitHunkActionBar, {
      sessionId: 's1',
      hunk: sampleHunk,
      source: 'unstaged',
      gitWriteBridge: stubBridge,
      locale: 'zh',
    }),
  );
  assert.ok(zhUnstagedHtml.includes('data-testid="git-hunk-stage-btn"'));
  assert.ok(zhUnstagedHtml.includes('data-testid="git-hunk-revert-btn"'));
  assert.ok(zhUnstagedHtml.includes('data-testid="git-hunk-quote-btn"'));
  assert.ok(!zhUnstagedHtml.includes('data-testid="git-hunk-unstage-btn"'));
  assert.ok(zhUnstagedHtml.includes('src/demo.ts:L2-L4'));

  const enStagedHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(hunkBarModSsr.GitHunkActionBar, {
      sessionId: 's1',
      hunk: sampleHunk,
      source: 'staged',
      gitWriteBridge: stubBridge,
      locale: 'en',
    }),
  );
  assert.ok(enStagedHtml.includes('Unstage Hunk'));
  assert.ok(enStagedHtml.includes('Quote to Agent'));
  assert.ok(!enStagedHtml.includes('data-testid="git-hunk-stage-btn"'));
  assert.ok(!enStagedHtml.includes('data-testid="git-hunk-revert-btn"'));

  const unpatchableHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(hunkBarModSsr.GitHunkActionBar, {
      sessionId: 's1',
      hunk: unpatchableHunk,
      source: 'combined',
      gitWriteBridge: stubBridge,
      locale: 'en',
    }),
  );
  assert.ok(unpatchableHtml.includes('data-patchable="false"'));
  assert.ok(unpatchableHtml.includes('64 KB'));
  assert.ok(unpatchableHtml.includes('data-testid="git-hunk-quote-btn"'));

  const chipHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(hunkBarModSsr.HunkSnippetChip, {
      chipLabel: 'src/demo.ts:L2-L4',
      onRemove: () => undefined,
      locale: 'en',
    }),
  );
  assert.ok(chipHtml.includes('src/demo.ts:L2-L4'));
  assert.ok(chipHtml.includes('data-testid="git-hunk-snippet-chip-remove"'));

  // 4.2 Interactive 2-click inline revert confirm + Escape cancel + Stage + Quote
  const harness = createInteractiveHarness();
  const hunkBarModInteractive = loadTs('src/renderer/local-agent/components/GitHunkActionBar.tsx', {
    react: harness.reactShim,
    'lucide-react': createLucideNodeStub(harness.reactShim),
    '../../i18n': { getRendererLocale: () => 'en' },
    '../../ui': createUiStub(harness.reactShim),
    '../../components/shell/desktop-workstation-events': {
      requestWorkbenchPrefill: (d) => prefills.push(d),
    },
    '../git-hunk-parser': hunkParser,
  }, true);

  const bridgeCalls = [];
  const mutatedEvents = [];
  const quotedPayloads = [];
  const baseBarProps = {
    sessionId: 'sess-ui',
    hunk: sampleHunk,
    source: 'combined',
    gitWriteBridge: async (req) => {
      bridgeCalls.push(req);
      return { ok: true, data: { action: req.action, paths: [req.path], summary: 'ok', auditStepId: 'st-9', auditOk: true } };
    },
    onMutated: (ev) => mutatedEvents.push(ev),
    onQuoteToAgent: (p) => quotedPayloads.push(p),
    locale: 'en',
  };

  let tree = harness.render(hunkBarModInteractive.GitHunkActionBar, baseBarProps);
  assert.equal(harness.byTestId(tree, 'git-hunk-revert-confirm-group').length, 0);

  // Click 1 on Revert -> shows inline confirm, ZERO bridge calls
  harness.byTestId(tree, 'git-hunk-revert-btn')[0].props.onClick({ stopPropagation() {} });
  assert.equal(bridgeCalls.length, 0, 'first revert click must NOT invoke gitWrite');
  tree = harness.render(hunkBarModInteractive.GitHunkActionBar, baseBarProps);
  assert.equal(harness.byTestId(tree, 'git-hunk-revert-confirm-group').length, 1);

  // Press Escape -> cancels inline confirm, ZERO bridge calls
  harness.byTestId(tree, 'git-hunk-action-bar')[0].props.onKeyDown({ key: 'Escape', stopPropagation() {} });
  tree = harness.render(hunkBarModInteractive.GitHunkActionBar, baseBarProps);
  assert.equal(harness.byTestId(tree, 'git-hunk-revert-confirm-group').length, 0);
  assert.equal(bridgeCalls.length, 0);

  // Click 1 -> Click 2 (Confirm Revert) -> executes revertHunk with exact 4-key payload
  harness.byTestId(tree, 'git-hunk-revert-btn')[0].props.onClick({ stopPropagation() {} });
  tree = harness.render(hunkBarModInteractive.GitHunkActionBar, baseBarProps);
  harness.byTestId(tree, 'git-hunk-revert-confirm-btn')[0].props.onClick({ stopPropagation() {} });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(bridgeCalls.length, 1);
  assert.equal(bridgeCalls[0].action, 'revertHunk');
  assert.equal(bridgeCalls[0].path, 'src/demo.ts');
  assert.deepEqual(Object.keys(bridgeCalls[0]).sort(), ['action', 'patch', 'path', 'sessionId']);
  assert.equal(mutatedEvents.length, 1);

  // Click Stage Hunk & Unstage Hunk
  tree = harness.render(hunkBarModInteractive.GitHunkActionBar, baseBarProps);
  harness.byTestId(tree, 'git-hunk-stage-btn')[0].props.onClick({ stopPropagation() {} });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(bridgeCalls[1].action, 'stageHunk');

  tree = harness.render(hunkBarModInteractive.GitHunkActionBar, baseBarProps);
  harness.byTestId(tree, 'git-hunk-unstage-btn')[0].props.onClick({ stopPropagation() {} });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(bridgeCalls[2].action, 'unstageHunk');

  // Click Quote to Agent -> attaches `filePath:Lstart-Lend` chip & displays feedback chip
  tree = harness.render(hunkBarModInteractive.GitHunkActionBar, baseBarProps);
  harness.byTestId(tree, 'git-hunk-quote-btn')[0].props.onClick({ stopPropagation() {} });
  assert.equal(quotedPayloads.length, 1);
  assert.equal(quotedPayloads[0].chipLabel, 'src/demo.ts:L2-L4');
  tree = harness.render(hunkBarModInteractive.GitHunkActionBar, baseBarProps);
  assert.equal(harness.byTestId(tree, 'git-hunk-quoted-chip').length, 1);

  // 4.3 SSR render smoke for TerminalSendToAgentBar (ZH error, EN tail, >4KB selection)
  const termModSsr = loadTs('src/renderer/local-agent/components/TerminalSendToAgentBar.tsx', {
    '../../i18n': { getRendererLocale: () => 'zh' },
    '../../ui': createUiStub(React),
    '../../components/shell/desktop-workstation-events': {
      requestWorkbenchPrefill: (d) => prefills.push(d),
    },
    '../../utils/smart-error-detector': smartErrorDetector,
    '../terminal-clipboard': terminalClipboard,
    '../git-hunk-parser': hunkParser,
  }, true);

  const errLines = [
    { id: '1', kind: 'input', text: '$ node server.js' },
    { id: '2', kind: 'output', text: 'TypeError: Cannot read properties of undefined (reading \'token\')' },
    { id: '3', kind: 'output', text: '    at handleReq (/app/src/server.ts:88:14)' },
  ];
  const termErrHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(termModSsr.TerminalSendToAgentBar, {
      lines: errLines,
      selectionText: 'x'.repeat(5000),
      tabLabel: 'Terminal 1',
      locale: 'zh',
    }),
  );
  assert.ok(termErrHtml.includes('data-testid="terminal-send-to-agent-bar"'));
  assert.ok(termErrHtml.includes('data-mode="error"'));
  assert.ok(termErrHtml.includes('data-testid="terminal-detected-error-badge"'));
  assert.ok(termErrHtml.includes('发送最近报错给 Agent'));
  assert.ok(termErrHtml.includes('引用选区给 Agent'));
  assert.ok(termErrHtml.includes('≤4 KB'));

  const termEmptyHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(termModSsr.TerminalSendToAgentBar, {
      lines: [],
      selectionText: '',
      locale: 'en',
    }),
  );
  assert.ok(termEmptyHtml.includes('data-mode="empty"'));
  assert.ok(termEmptyHtml.includes('Send Tail to Agent'));

  // 4.4 Interactive TerminalSendToAgentBar handlers + mousedown selection preservation
  const termHarness = createInteractiveHarness();
  const termModInteractive = loadTs('src/renderer/local-agent/components/TerminalSendToAgentBar.tsx', {
    react: termHarness.reactShim,
    'lucide-react': createLucideNodeStub(termHarness.reactShim),
    '../../i18n': { getRendererLocale: () => 'en' },
    '../../ui': createUiStub(termHarness.reactShim),
    '../../components/shell/desktop-workstation-events': {
      requestWorkbenchPrefill: (d) => prefills.push(d),
    },
    '../../utils/smart-error-detector': smartErrorDetector,
    '../terminal-clipboard': terminalClipboard,
    '../git-hunk-parser': hunkParser,
  }, true);

  const sentPayloads = [];
  const termProps = {
    lines: errLines,
    selectionText: 'selected terminal error line\nAPI_KEY=sk-test-abcdef1234567890',
    tabLabel: 'Terminal 1',
    onSendToAgent: (payload) => sentPayloads.push(payload),
    locale: 'en',
  };
  let termTree = termHarness.render(termModInteractive.TerminalSendToAgentBar, termProps);

  // Clicking Send Last Error delivers detected runtime_stack payload <= 4 KB
  termHarness.byTestId(termTree, 'terminal-send-error-btn')[0].props.onClick();
  assert.equal(sentPayloads.length, 1);
  assert.equal(sentPayloads[0].kind, 'terminal-error');
  assert.equal(sentPayloads[0].detection.category, 'runtime_stack');
  assert.ok(sentPayloads[0].bytes <= termModInteractive.TERMINAL_QUOTE_MAX_BYTES);

  // MouseDown on Quote Selection prevents clearing DOM selection
  let mouseDownPrevented = false;
  termTree = termHarness.render(termModInteractive.TerminalSendToAgentBar, termProps);
  const quoteBtn = termHarness.byTestId(termTree, 'terminal-quote-selection-btn')[0];
  quoteBtn.props.onMouseDown({ preventDefault() { mouseDownPrevented = true; } });
  assert.equal(mouseDownPrevented, true, 'mousedown on quote selection must preventDefault');
  quoteBtn.props.onClick();
  assert.equal(sentPayloads.length, 2);
  assert.equal(sentPayloads[1].kind, 'terminal-selection');
  assert.ok(!sentPayloads[1].promptText.includes('sk-test-abcdef1234567890'));
  assert.ok(sentPayloads[1].bytes <= termModInteractive.TERMINAL_QUOTE_MAX_BYTES);
}

// ── Suite 5: CSS / Design System / A11y / Security Static Guards ─────────────

async function testCssA11ySecurityGuards() {
  const files = [
    'src/renderer/local-agent/git-hunk-parser.ts',
    'src/renderer/local-agent/components/GitHunkActionBar.tsx',
    'src/renderer/local-agent/components/TerminalSendToAgentBar.tsx',
  ];

  for (const rel of files) {
    const src = fs.readFileSync(path.join(DESKTOP_ROOT, rel), 'utf8');
    assert.ok(!/\btransition-all\b/.test(src), `${rel}: forbidden transition-all`);
    assert.ok(!/transition\s*:\s*all\b/i.test(src), `${rel}: forbidden CSS transition: all`);
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(src), `${rel}: forbidden raw hex color`);
    assert.ok(!/\brgba?\s*\(/.test(src), `${rel}: forbidden raw rgb()/rgba() color`);
    assert.ok(!/from\s+['"](?:antd|@ant-design\/)/.test(src), `${rel}: forbidden antd import`);
    assert.ok(!/dangerouslySetInnerHTML/.test(src), `${rel}: forbidden dangerouslySetInnerHTML`);
    assert.ok(!/\b(?:window\.)?confirm\s*\(/.test(src), `${rel}: forbidden blocking confirm()`);
    assert.ok(!/\beval\s*\(|\bnew\s+Function\b/.test(src), `${rel}: forbidden dynamic code eval`);
    assert.ok(!/eslint-disable/.test(src), `${rel}: forbidden inline eslint-disable`);
  }

  for (const comp of [
    'src/renderer/local-agent/components/GitHunkActionBar.tsx',
    'src/renderer/local-agent/components/TerminalSendToAgentBar.tsx',
  ]) {
    const src = fs.readFileSync(path.join(DESKTOP_ROOT, comp), 'utf8');
    assert.ok(src.includes('motion-reduce:transition-none'), `${comp}: must honor prefers-reduced-motion`);
    assert.ok(src.includes('role="toolbar"'), `${comp}: must expose role="toolbar"`);
    assert.ok(src.includes('aria-label='), `${comp}: must expose aria-label`);
    assert.ok(src.includes('aria-live="polite"'), `${comp}: must expose aria-live status region`);
    assert.ok(src.includes('focus-visible:ring-focus-ring'), `${comp}: must include AA focus-visible ring`);
    assert.ok(src.includes('getRendererLocale'), `${comp}: must resolve locale via getRendererLocale()`);
  }

  // Exact ZH/EN bilingual key parity
  const hunkBarMod = loadTs('src/renderer/local-agent/components/GitHunkActionBar.tsx', {
    '../../i18n': { getRendererLocale: () => 'zh' },
    '../../ui': createUiStub(React),
    '../../components/shell/desktop-workstation-events': { requestWorkbenchPrefill: () => undefined },
    '../git-hunk-parser': hunkParser,
  }, true);
  assert.deepEqual(
    Object.keys(hunkBarMod.GIT_HUNK_ACTION_BAR_TEXTS.zh).sort(),
    Object.keys(hunkBarMod.GIT_HUNK_ACTION_BAR_TEXTS.en).sort(),
    'GitHunkActionBar ZH/EN keys must match',
  );
  assert.deepEqual(
    Object.keys(hunkBarMod.GIT_HUNK_ACTION_BAR_TEXTS.zh.reasons).sort(),
    Object.keys(hunkBarMod.GIT_HUNK_ACTION_BAR_TEXTS.en.reasons).sort(),
    'GitHunkActionBar unpatchable reason ZH/EN keys must match',
  );

  const termBarMod = loadTs('src/renderer/local-agent/components/TerminalSendToAgentBar.tsx', {
    '../../i18n': { getRendererLocale: () => 'zh' },
    '../../ui': createUiStub(React),
    '../../components/shell/desktop-workstation-events': { requestWorkbenchPrefill: () => undefined },
    '../../utils/smart-error-detector': smartErrorDetector,
    '../terminal-clipboard': terminalClipboard,
    '../git-hunk-parser': hunkParser,
  }, true);
  assert.deepEqual(
    Object.keys(termBarMod.TERMINAL_SEND_TO_AGENT_TEXTS.zh).sort(),
    Object.keys(termBarMod.TERMINAL_SEND_TO_AGENT_TEXTS.en).sort(),
    'TerminalSendToAgentBar ZH/EN keys must match',
  );

  // [P2-4] DiffPreviewPane defaults allowHunkMutations=false (historical snapshots hide Stage/Revert controls)
  const diffPreviewMod = loadTs('src/renderer/local-agent/components/DiffPreviewPane.tsx', {
    '../../ui': createUiStub(React),
    '../diff-find': {
      collectDiffFindMatches: () => [],
      nextDiffFindIndex: () => -1,
      normalizeDiffFindQuery: (q) => String(q ?? ''),
    },
    '../diff-find-texts': { diffFindT: (k) => k },
    '../diff-split': {
      buildDiffSplitRows: () => [],
      readStoredDiffViewMode: () => 'unified',
      sliceDiffSplitText: (_k, text) => ({ text, marks: [] }),
      writeStoredDiffViewMode: () => undefined,
    },
    '../diff-split-texts': { diffSplitT: (k) => k },
    '../diff-preview-texts': { tDiffPreview: (k) => k },
    '../git-hunk-parser': hunkParser,
    './GitHunkActionBar': hunkBarMod,
    './MarkdownProse': { copyTextToClipboard: async () => true },
  }, true);

  const sampleDiff = [
    'diff --git a/src/demo.ts b/src/demo.ts',
    '--- a/src/demo.ts',
    '+++ b/src/demo.ts',
    '@@ -1,2 +1,2 @@',
    '-const oldVal = 1;',
    '+const newVal = 2;',
    ' export const keep = true;',
  ].join('\n');

  const historicalHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(diffPreviewMod.DiffPreviewPane, {
      entries: [{ path: 'src/demo.ts', diff: sampleDiff }],
      sessionId: 'sess-1',
    }),
  );
  assert.ok(
    !historicalHtml.includes('data-testid="git-hunk-action-bar"'),
    '[P2-4] DiffPreviewPane must hide GitHunkActionBar mutation controls by default on historical turn diffs',
  );

  const mutableHtml = ReactDOMServer.renderToStaticMarkup(
    React.createElement(diffPreviewMod.DiffPreviewPane, {
      entries: [{ path: 'src/demo.ts', diff: sampleDiff }],
      sessionId: 'sess-1',
      allowHunkMutations: true,
    }),
  );
  assert.ok(
    mutableHtml.includes('data-testid="git-hunk-action-bar"'),
    '[P2-4] DiffPreviewPane must render GitHunkActionBar when allowHunkMutations=true',
  );

  const inspectorFilesSrc = fs.readFileSync(
    path.join(DESKTOP_ROOT, 'src/renderer/local-agent/components/InspectorFilesContent.tsx'),
    'utf8',
  );
  assert.ok(
    inspectorFilesSrc.includes('allowHunkMutations={false}'),
    '[P2-4] InspectorFilesContent historical diff view must explicitly pass allowHunkMutations={false}',
  );
}

async function main() {
  console.log('desktop-hunk-terminal-bridge selftest');
  await check('1. git-hunk-parser unit + security boundary checks', testGitHunkParser);
  await check('2. real git repo e2e: parseGitDiffHunks -> validateGitHunkPatch -> gitWriteFromIpc', testRealGitHunkEndToEnd);
  await check('3. TerminalSendToAgentBar extraction + smart-error-detector + <= 4 KB UTF-8 bounds', testTerminalExtractionAndBounds);
  await check('4. SSR render smoke + interactive 2-click revert / quote / terminal send flows', testSsrAndInteractions);
  await check('5. CSS / Design System / A11y / Security / ZH-EN parity static guards', testCssA11ySecurityGuards);
  console.log(`\ndesktop-hunk-terminal-bridge selftest: ${passed}/5 suites passed`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
