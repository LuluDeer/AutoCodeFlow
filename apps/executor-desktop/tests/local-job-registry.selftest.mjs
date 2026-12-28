#!/usr/bin/env node
/**
 * AutoCodeFlow Desktop — Detachable Local Background Job Registry (`local.job_*`)
 * & Live Background Jobs Drawer Selftest (pure Node ESM, zero Electron, zero network).
 *
 * Covers:
 *  1. Pure-Node hygiene (zero top-level Electron imports in `job-registry.ts`).
 *  2. Injectable `spawnFn` & `killProcessGroupFn` unit tests:
 *     - Per-session concurrency cap (`MAX_CONCURRENT_JOBS_PER_SESSION = 4`) & session isolation
 *     - 256 KiB bounded output ring buffer, cursor-based incremental reads, UTF-8 boundary safety
 *     - Secret redaction on every output chunk, cross-chunk boundary, snapshot args & safe env
 *     - Workspace containment on `cwd` (traversal, absolute escape, symlink escape, system root)
 *     - Process-group termination (`stopJob`, SIGTERM → SIGKILL escalation, `disposeSession`, `disposeAll`)
 *     - `onActiveCountChanged(count)` hook transitions + listener isolation (QuitGuard / PowerHoldManager)
 *  3. Real `node -e` child-process smoke tests (real spawn, real stdout/stderr redaction,
 *     real OS process-group termination verified via `ESRCH`).
 *  4. Renderer `LocalBackgroundJobsPill` & `LocalBackgroundJobsDrawer` SSR & pure-helper checks
 *     (bilingual `zh`/`en`, non-blocking drawer semantics, design-system compliance).
 *
 * Run:
 *   node apps/executor-desktop/tests/local-job-registry.selftest.mjs
 */

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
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

const JOB_REGISTRY_TS_PATH = path.join(DESKTOP_ROOT, 'src/main/local-agent/job-registry.ts');
const WORKSPACE_POLICY_TS_PATH = path.join(
  DESKTOP_ROOT,
  'src/main/local-agent/workspace-root-policy.ts',
);
const DRAWER_TSX_PATH = path.join(
  DESKTOP_ROOT,
  'src/renderer/local-agent/components/LocalBackgroundJobsDrawer.tsx',
);

let passed = 0;
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

function loadTsModule(filePath, mocks = {}) {
  const source = fs.readFileSync(filePath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    fileName: filePath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;

  const mod = { exports: {} };
  const customRequire = (spec) => {
    if (Object.prototype.hasOwnProperty.call(mocks, spec)) return mocks[spec];
    if (spec.startsWith('node:') || ['fs', 'path', 'os', 'crypto', 'child_process', 'events'].includes(spec)) {
      return requireFromDesktop(spec);
    }
    throw new Error(`Unmocked require "${spec}" while loading ${path.basename(filePath)}`);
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
    Button: ({ children, variant, size, loading: _loading, asChild: _asChild, ...rest }) =>
      React.createElement(
        'button',
        { 'data-ui': 'button', 'data-variant': variant, 'data-size': size, ...rest },
        children,
      ),
    shouldDismissOnEscape: (event, open) =>
      Boolean(open && event && event.key === 'Escape' && !event.defaultPrevented && !event.isComposing),
  };
}

function loadDrawerModule(locale = 'zh') {
  const source = fs.readFileSync(DRAWER_TSX_PATH, 'utf8');
  const transpiled = ts.transpileModule(source, {
    fileName: DRAWER_TSX_PATH,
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
    '../../i18n': {
      getRendererLocale: () => locale,
    },
    '../../ui': makeUiStub(),
  };

  const mod = { exports: {} };
  new Function('exports', 'module', 'require', transpiled)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`Unmocked require "${spec}" in LocalBackgroundJobsDrawer.tsx`);
  });
  return mod.exports;
}

class FakeChildStream extends EventEmitter {
  constructor() {
    super();
    this.readable = true;
    this.readableEnded = false;
  }
  pushText(text) {
    this.emit('data', Buffer.from(text, 'utf8'));
  }
  endStream() {
    this.readable = false;
    this.readableEnded = true;
    this.emit('end');
    this.emit('close');
  }
}

class FakeChildProcess extends EventEmitter {
  constructor(pid) {
    super();
    this.pid = pid;
    this.exitCode = null;
    this.signalCode = null;
    this.stdout = new FakeChildStream();
    this.stderr = new FakeChildStream();
    this.killCalls = [];
  }
  kill(signal = 'SIGTERM') {
    this.killCalls.push(signal);
    return true;
  }
  finish(code = 0, signal = null) {
    this.exitCode = code;
    this.signalCode = signal;
    this.stdout.endStream();
    this.stderr.endStream();
    this.emit('exit', code, signal);
    this.emit('close', code, signal);
  }
}

function waitForCondition(predicate, timeoutMs = 5_000, intervalMs = 25) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      try {
        if (predicate()) {
          resolve();
          return;
        }
      } catch (err) {
        reject(err);
        return;
      }
      if (Date.now() - start >= timeoutMs) {
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for condition`));
        return;
      }
      setTimeout(tick, intervalMs);
    };
    tick();
  });
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code !== 'ESRCH';
  }
}

const workspaceRootPolicy = loadTsModule(WORKSPACE_POLICY_TS_PATH);
const jobRegistryMod = loadTsModule(JOB_REGISTRY_TS_PATH, {
  './workspace-root-policy': workspaceRootPolicy,
});

const {
  BoundedOutputRingBuffer,
  LOCAL_JOB_TOOL_NAMES,
  LocalJobRegistry,
  LocalJobRegistryError,
  MAX_CONCURRENT_JOBS_PER_SESSION,
  MAX_OUTPUT_BUFFER_BYTES,
  buildSafeJobEnv,
  resolveContainedJobCwd,
  sanitizeJobOutputChunk,
} = jobRegistryMod;

async function main() { // ALLOW: Wave 44–58 功能与测试集中本文件（main@L245 函数体 713 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
  console.log('\n=== local-job-registry & LocalBackgroundJobsDrawer selftest ===');

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-local-jobs-'));
  const workspaceDir = path.join(tempRoot, 'workspace');
  const subDir = path.join(workspaceDir, 'packages', 'web');
  const outsideDir = path.join(tempRoot, 'outside');
  fs.mkdirSync(subDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  const escapeSymlink = path.join(workspaceDir, 'link-outside');
  fs.symlinkSync(outsideDir, escapeSymlink, 'dir');

  try {
    // ── 1. Module Hygiene & Constants ────────────────────────────────────────

    await check('job-registry.ts has zero top-level Electron imports and exports expected constants', () => {
      const source = fs.readFileSync(JOB_REGISTRY_TS_PATH, 'utf8');
      assert.ok(!/from\s+['"]electron['"]/.test(source), 'must not import electron');
      assert.ok(!/require\s*\(\s*['"]electron['"]\s*\)/.test(source), 'must not require electron');
      assert.equal(MAX_CONCURRENT_JOBS_PER_SESSION, 4);
      assert.equal(MAX_OUTPUT_BUFFER_BYTES, 256 * 1024);
      assert.deepEqual([...LOCAL_JOB_TOOL_NAMES], [
        'local.job_start',
        'local.job_status',
        'local.job_list',
        'local.job_read_output',
        'local.job_stop',
      ]);
    });

    // ── 2. Concurrency Cap & Session Isolation ───────────────────────────────

    await check('enforces MAX_CONCURRENT_JOBS_PER_SESSION=4 per session and isolates sessions', () => {
      let nextPid = 41000;
      let clock = 1_700_000_000_000;
      const children = new Map();
      const spawnCalls = [];

      const registry = new LocalJobRegistry({
        now: () => (clock += 100),
        platform: 'darwin',
        spawnFn: (command, args, options) => {
          spawnCalls.push({ command, args, options });
          const child = new FakeChildProcess(nextPid++);
          children.set(child.pid, child);
          return child;
        },
        killProcessGroupFn: () => {},
      });

      const sessionAJobs = [];
      for (let i = 0; i < 4; i += 1) {
        sessionAJobs.push(
          registry.startJob({
            sessionId: 'sess-A',
            workspaceRoot: workspaceDir,
            command: 'node',
            args: ['dev.js', `--port=${3000 + i}`],
            label: `Dev Server ${i + 1}`,
          }),
        );
      }

      assert.equal(registry.getActiveJobCount('sess-A'), 4);
      assert.equal(registry.getActiveJobCount(), 4);
      assert.equal(spawnCalls[0].options.shell, false, 'shell must always be false');
      assert.equal(spawnCalls[0].options.detached, true, 'POSIX jobs must spawn detached');

      assert.throws(
        () =>
          registry.startJob({
            sessionId: 'sess-A',
            workspaceRoot: workspaceDir,
            command: 'node',
            args: ['fifth.js'],
          }),
        (err) => err instanceof LocalJobRegistryError && err.code === 'CONCURRENCY_LIMIT_EXCEEDED',
      );

      // Session B is independent and still allowed up to 4 concurrent jobs.
      const sessionBJob = registry.startJob({
        sessionId: 'sess-B',
        workspaceRoot: workspaceDir,
        command: 'npm',
        args: ['run', 'watch'],
      });
      assert.equal(registry.getActiveJobCount('sess-B'), 1);
      assert.equal(registry.getActiveJobCount(), 5);
      assert.equal(registry.listJobs('sess-A').length, 4);
      assert.equal(registry.listJobs('sess-B').length, 1);

      // Finishing one job in sess-A frees a slot immediately.
      children.get(sessionAJobs[0].pid).finish(0, null);
      assert.equal(registry.getActiveJobCount('sess-A'), 3);
      assert.equal(registry.getJobStatus(sessionAJobs[0].jobId).status, 'completed');

      const replacement = registry.startJob({
        sessionId: 'sess-A',
        workspaceRoot: workspaceDir,
        command: 'node',
        args: ['replacement.js'],
      });
      assert.equal(replacement.status, 'running');
      assert.equal(registry.getActiveJobCount('sess-A'), 4);

      // Clean up.
      registry.disposeAll();
      assert.equal(registry.getActiveJobCount(), 0);
      assert.equal(registry.getJobStatus(sessionBJob.jobId).status, 'stopped');
    });

    // ── 3. Bounded 256 KiB Ring Buffer & Cursor-Based Incremental Reads ─────

    await check('enforces 256 KiB ring buffer cap with monotonic cursors and UTF-8 boundary safety', () => {
      const child = new FakeChildProcess(50001);
      const registry = new LocalJobRegistry({
        spawnFn: () => child,
        killProcessGroupFn: () => {},
      });

      const job = registry.startJob({
        sessionId: 'sess-ring',
        workspaceRoot: workspaceDir,
        command: 'node',
        args: ['stream.js'],
      });

      // Incremental streaming reads before overflow
      child.stdout.pushText('line-1: boot\n');
      const r1 = registry.readJobOutput(job.jobId, 0);
      assert.equal(r1.chunk, 'line-1: boot\n');
      assert.equal(r1.fromCursor, 0);
      assert.equal(r1.nextCursor, Buffer.byteLength('line-1: boot\n'));
      assert.equal(r1.droppedBeforeCursor, false);
      assert.equal(r1.eof, false);

      child.stderr.pushText('line-2: warn\n');
      const r2 = registry.readOutput(job.jobId, r1.nextCursor);
      assert.equal(r2.chunk, 'line-2: warn\n');
      assert.equal(r2.fromCursor, r1.nextCursor);

      // Empty incremental poll when no new output arrived
      const r3 = registry.readJobOutput(job.jobId, r2.nextCursor);
      assert.equal(r3.chunk, '');
      assert.equal(r3.nextCursor, r2.nextCursor);
      assert.equal(r3.eof, false);

      // Exceed 256 KiB ring buffer with 300 KiB payload including multi-byte UTF-8 CJK characters.
      const unit = '日志行-中文🚀-0123456789abcdef\n';
      const unitBytes = Buffer.byteLength(unit, 'utf8');
      const repeats = Math.ceil((300 * 1024) / unitBytes);
      const bigPayload = unit.repeat(repeats);
      const tailMarker = 'FINAL_MARKER_OK\n';
      child.stdout.pushText(bigPayload);
      child.stdout.pushText(tailMarker);

      const snap = registry.getJobStatus(job.jobId);
      assert.equal(snap.outputTruncated, true);
      assert.ok(snap.outputStartCursor > 0, 'earliest cursor must advance past evicted bytes');
      assert.ok(
        snap.outputTotalBytes - snap.outputStartCursor <= MAX_OUTPUT_BUFFER_BYTES,
        'retained bytes must never exceed 256 KiB',
      );

      // Stale cursor detects eviction and jumps cleanly to earliestCursor without UTF-8 corruption.
      let cursor = r2.nextCursor;
      let collected = '';
      let firstDropFlag = null;
      for (let i = 0; i < 16; i += 1) {
        const res = registry.readJobOutput(job.jobId, cursor, 48 * 1024);
        if (firstDropFlag === null) firstDropFlag = res.droppedBeforeCursor;
        collected += res.chunk;
        cursor = res.nextCursor;
        if (!res.hasMore) break;
      }

      assert.equal(firstDropFlag, true, 'stale cursor must report droppedBeforeCursor=true');
      assert.ok(collected.endsWith(tailMarker), 'latest ring-buffer bytes must remain intact');
      assert.ok(!collected.includes('\uFFFD'), 'UTF-8 multibyte boundaries must never produce U+FFFD');

      child.finish(0, null);
      const finalRead = registry.readJobOutput(job.jobId, cursor);
      assert.equal(finalRead.chunk, '');
      assert.equal(finalRead.eof, true);
    });

    await check('BoundedOutputRingBuffer preserves multi-byte UTF-8 across tiny 5-byte cursor reads', () => {
      const ring = new BoundedOutputRingBuffer(64);
      const text = '你好世界🚀测试结束';
      ring.append(text);
      let cursor = 0;
      let assembled = '';
      for (let i = 0; i < 20; i += 1) {
        const slice = ring.read(cursor, 5);
        assembled += slice.text;
        cursor = slice.nextCursor;
        if (!slice.hasMore) break;
      }
      assert.equal(assembled, text);
      assert.ok(!assembled.includes('\uFFFD'));
    });

    // ── 4. Secret Redaction & Environment Isolation ──────────────────────────

    await check('redacts secrets in stdout/stderr chunks, split chunks, snapshot args, and safe env', () => {
      const child = new FakeChildProcess(50002);
      const spawnSeen = [];
      const registry = new LocalJobRegistry({
        knownSecrets: ['super-custom-vault-value-99'],
        spawnFn: (cmd, args, opts) => {
          spawnSeen.push({ cmd, args, opts });
          return child;
        },
        killProcessGroupFn: () => {},
      });

      const job = registry.startJob({
        sessionId: 'sess-sec',
        workspaceRoot: workspaceDir,
        command: 'node',
        args: ['sync.js', '--token=sk-proj-abc1234567890xyz'],
        env: {
          SAFE_FLAG: '1',
          LD_PRELOAD: '/tmp/evil.so',
          NODE_OPTIONS: '--require=/tmp/hook.js',
          OPENAI_API_KEY: 'sk-should-be-blocked-123456',
        },
      });

      // Spawn receives real args, snapshot redacts secrets in args.
      assert.equal(spawnSeen[0].args[1], '--token=sk-proj-abc1234567890xyz');
      assert.ok(!job.args.join(' ').includes('sk-proj-abc1234567890xyz'));
      assert.ok(job.args.join(' ').includes('[REDACTED]'));

      // Isolated env keeps SAFE_FLAG and strips dangerous / secret keys.
      assert.equal(spawnSeen[0].opts.env.SAFE_FLAG, '1');
      assert.equal(spawnSeen[0].opts.env.LD_PRELOAD, undefined);
      assert.equal(spawnSeen[0].opts.env.NODE_OPTIONS, undefined);
      assert.equal(spawnSeen[0].opts.env.OPENAI_API_KEY, undefined);

      // Direct secret patterns in output
      child.stdout.pushText(
        [
          'openai=sk-ant-secretvalue123456789',
          'gh=ghp_1234567890abcdefghij',
          'aws=AKIAIOSFODNN7EXAMPLE',
          'auth=Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig12345',
          'db=postgres://admin:SuperPass99@db.internal:5432/app',
          'custom=super-custom-vault-value-99',
          '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
          'normal log line: server listening on http://127.0.0.1:5173',
        ].join('\n') + '\n',
      );

      // Split secret across two chunks to test defense-in-depth read redaction
      child.stdout.pushText('Authorization: Bearer secretTok');
      child.stdout.pushText('enAcrossChunks999\n');

      const out = registry.readJobOutput(job.jobId, 0);
      for (const leaked of [
        'sk-ant-secretvalue123456789',
        'ghp_1234567890abcdefghij',
        'AKIAIOSFODNN7EXAMPLE',
        'eyJhbGciOiJIUzI1NiJ9',
        'SuperPass99',
        'super-custom-vault-value-99',
        'MIIEpAIBAAKCAQEA',
        'secretTokenAcrossChunks999',
      ]) {
        assert.ok(!out.chunk.includes(leaked), `secret must be redacted: ${leaked}`);
      }
      assert.ok(out.chunk.includes('server listening on http://127.0.0.1:5173'));
      assert.ok(out.chunk.includes('[REDACTED]'));

      // Direct env helper check against host secrets
      const safeEnv = buildSafeJobEnv(undefined, {
        PATH: '/usr/bin',
        HOME: '/home/dev',
        ACF_ADMIN_TOKEN: 'leaked-host-token',
        AWS_SECRET_ACCESS_KEY: 'leaked-aws',
      });
      assert.equal(safeEnv.ACF_ADMIN_TOKEN, undefined);
      assert.equal(safeEnv.AWS_SECRET_ACCESS_KEY, undefined);
      assert.equal(safeEnv.PATH, '/usr/bin');

      // Direct sanitizer sanity check
      assert.equal(sanitizeJobOutputChunk('password=mySecretValue123'), 'password=[REDACTED]');

      child.finish(0, null);
    });

    // ── 5. Workspace Containment on `cwd` ────────────────────────────────────

    await check('enforces workspace containment on cwd (relative, absolute, traversal, symlink, system root)', () => {
      const rootRes = resolveContainedJobCwd(workspaceDir);
      assert.equal(rootRes.cwdRelative, '.');

      const subRes = resolveContainedJobCwd(workspaceDir, 'packages/web');
      assert.equal(subRes.cwdRelative, 'packages/web');
      assert.equal(subRes.cwd, fs.realpathSync(subDir));

      const absSubRes = resolveContainedJobCwd(workspaceDir, subDir);
      assert.equal(absSubRes.cwdRelative, 'packages/web');

      // Parent traversal escape
      assert.throws(
        () => resolveContainedJobCwd(workspaceDir, '../outside'),
        (err) =>
          err instanceof LocalJobRegistryError && err.code === 'WORKSPACE_CONTAINMENT_VIOLATION',
      );

      // Absolute path outside workspace
      assert.throws(
        () => resolveContainedJobCwd(workspaceDir, outsideDir),
        (err) =>
          err instanceof LocalJobRegistryError && err.code === 'WORKSPACE_CONTAINMENT_VIOLATION',
      );

      // Symlink inside workspace escaping outside
      assert.throws(
        () => resolveContainedJobCwd(workspaceDir, 'link-outside'),
        (err) =>
          err instanceof LocalJobRegistryError && err.code === 'WORKSPACE_CONTAINMENT_VIOLATION',
      );

      // System root rejected
      assert.throws(
        () => resolveContainedJobCwd('/'),
        (err) =>
          err instanceof LocalJobRegistryError && err.code === 'WORKSPACE_CONTAINMENT_VIOLATION',
      );
    });

    // ── 6. Process-Group Termination, Escalation & onActiveCountChanged ──────

    await check('stopJob escalates SIGTERM → SIGKILL, disposes cleanly, and emits onActiveCountChanged', async () => {
      let nextPid = 60000;
      const children = [];
      const killEvents = [];
      const activeCounts = [];

      const registry = new LocalJobRegistry({
        stopGraceMs: 40,
        spawnFn: () => {
          const child = new FakeChildProcess(nextPid++);
          children.push(child);
          return child;
        },
        killProcessGroupFn: (child, signal) => {
          killEvents.push({ pid: child.pid, signal });
        },
        onActiveCountChanged: (count) => {
          activeCounts.push(count);
        },
      });

      // Second listener intentionally throws to verify isolation.
      const unsubThrowing = registry.onActiveCountChanged(() => {
        throw new Error('listener boom');
      });

      const j1 = registry.startJob({
        sessionId: 'sess-life',
        workspaceRoot: workspaceDir,
        command: 'node',
        args: ['a.js'],
      });
      const j2 = registry.startJob({
        sessionId: 'sess-life',
        workspaceRoot: workspaceDir,
        command: 'node',
        args: ['b.js'],
      });
      const j3 = registry.startJob({
        sessionId: 'sess-other',
        workspaceRoot: workspaceDir,
        command: 'node',
        args: ['c.js'],
      });

      assert.deepEqual(activeCounts, [1, 2, 3]);

      // Stop j1 gracefully; child ignores SIGTERM so SIGKILL escalation must fire after graceMs.
      const stopRes = registry.stopJob(j1.jobId);
      assert.equal(stopRes.stopped, true);
      assert.equal(stopRes.signalSent, 'SIGTERM');
      assert.equal(stopRes.status, 'stopped');
      assert.deepEqual(activeCounts, [1, 2, 3, 2]);

      await waitForCondition(
        () => killEvents.some((ev) => ev.pid === j1.pid && ev.signal === 'SIGKILL'),
        1_000,
      );
      assert.deepEqual(
        killEvents.filter((ev) => ev.pid === j1.pid).map((ev) => ev.signal),
        ['SIGTERM', 'SIGKILL'],
      );

      // Stopping an already-stopped job is idempotent.
      const stopAgain = registry.stopJob(j1.jobId);
      assert.equal(stopAgain.stopped, false);
      assert.equal(stopAgain.alreadyTerminal, true);

      // disposeSession('sess-life') stops j2 and removes sess-life records, keeping sess-other alive.
      const disposedSess = registry.disposeSession('sess-life', { force: true });
      assert.equal(disposedSess.stoppedCount, 1);
      assert.equal(disposedSess.removedCount, 2);
      assert.equal(registry.listJobs('sess-life').length, 0);
      assert.equal(registry.getActiveJobCount(), 1);
      assert.equal(registry.getJobStatus(j3.jobId).status, 'running');

      // disposeAll force-kills remaining sess-other job.
      unsubThrowing();
      const disposedAll = registry.disposeAll();
      assert.equal(disposedAll.stoppedCount, 1);
      assert.equal(registry.getActiveJobCount(), 0);
      assert.deepEqual(activeCounts, [1, 2, 3, 2, 1, 0]);
    });

    // ── 7. Real `node -e` Child-Process Smoke Tests ──────────────────────────

    await check('real child-process smoke: captures redacted stdout/stderr and completes cleanly', async () => {
      const counts = [];
      const registry = new LocalJobRegistry({
        onActiveCountChanged: (c) => counts.push(c),
      });

      const job = registry.startJob({
        sessionId: 'sess-real-1',
        workspaceRoot: workspaceDir,
        cwd: 'packages/web',
        command: process.execPath,
        args: [
          '-e',
          'console.log("cwd=" + process.cwd()); console.log("token=sk-live-realchild987654321"); console.error("warn: ready");',
        ],
        label: 'Real Echo Smoke',
      });

      assert.equal(job.cwdRelative, 'packages/web');
      assert.ok(typeof job.pid === 'number' && job.pid > 0);

      await waitForCondition(() => registry.getJobStatus(job.jobId)?.status !== 'running', 5_000);
      const finalSnap = registry.getJobStatus(job.jobId);
      assert.equal(finalSnap.status, 'completed');
      assert.equal(finalSnap.exitCode, 0);

      const out = registry.readJobOutput(job.jobId, 0);
      assert.equal(out.eof, true);
      assert.ok(out.chunk.includes('warn: ready'));
      assert.ok(out.chunk.includes('[REDACTED]'));
      assert.ok(!out.chunk.includes('sk-live-realchild987654321'));
      assert.deepEqual(counts, [1, 0]);
    });

    await check('real child-process smoke: stopJob terminates long-running OS process group cleanly', async () => {
      const registry = new LocalJobRegistry({ stopGraceMs: 250 });

      const job = registry.startJob({
        sessionId: 'sess-real-2',
        workspaceRoot: workspaceDir,
        command: process.execPath,
        args: [
          '-e',
          'console.log("BG_READY"); setInterval(() => { console.log("tick"); }, 500);',
        ],
        label: 'Real Long-Running Job',
      });

      assert.ok(typeof job.pid === 'number' && job.pid > 0);

      await waitForCondition(
        () => registry.readJobOutput(job.jobId, 0).chunk.includes('BG_READY'),
        5_000,
      );
      assert.equal(registry.getActiveJobCount(), 1);

      const stopRes = registry.stopJob(job.jobId);
      assert.equal(stopRes.stopped, true);
      assert.equal(registry.getActiveJobCount(), 0);

      await waitForCondition(() => !pidAlive(job.pid), 5_000);
      assert.equal(pidAlive(job.pid), false, 'real child process must be dead after stopJob');
    });

    // ── 8. Renderer Component & Design-System Compliance Checks ──────────────

    await check('LocalBackgroundJobsDrawer.tsx complies with design-system & motion-reduce guardrails', () => {
      const tsx = fs.readFileSync(DRAWER_TSX_PATH, 'utf8');
      assert.ok(!/\btransition-all\b/.test(tsx), 'must never use transition-all');
      assert.ok(!/from\s+['"](?:antd|@ant-design\/)/.test(tsx), 'must never import AntD');
      assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(tsx), 'must not contain hardcoded hex colors');
      assert.ok(tsx.includes('motion-reduce:transition-none'), 'must honor prefers-reduced-motion');
      assert.ok(tsx.includes('motion-reduce:animate-none'), 'pulse dot must honor prefers-reduced-motion');
      assert.ok(tsx.includes('will-change-transform'), 'pulse dot must be GPU-composited');
      assert.ok(tsx.includes('role="complementary"'), 'drawer must be non-blocking complementary landmark');
      assert.ok(!tsx.includes('aria-modal="true"'), 'non-blocking drawer must not set aria-modal=true');
    });

    await check('LocalBackgroundJobsDrawer pure helpers format elapsed/bytes and merge incremental output', () => {
      const mod = loadDrawerModule('en');
      assert.equal(mod.formatJobElapsedMs(450, 'en'), '<1s');
      assert.equal(mod.formatJobElapsedMs(12_000, 'en'), '12s');
      assert.equal(mod.formatJobElapsedMs(84_000, 'en'), '1m 24s');
      assert.equal(mod.formatJobElapsedMs(3_720_000, 'zh'), '1时02分');
      assert.equal(mod.formatJobByteCount(512), '512 B');
      assert.equal(mod.formatJobByteCount(4096), '4.0 KiB');

      const s1 = mod.mergeIncrementalJobOutput(undefined, {
        jobId: 'j1',
        sessionId: 's1',
        status: 'running',
        chunk: 'first\n',
        fromCursor: 0,
        nextCursor: 6,
        earliestCursor: 0,
        totalBytes: 6,
        droppedBeforeCursor: false,
        hasMore: false,
        eof: false,
      });
      assert.equal(s1.text, 'first\n');
      assert.equal(s1.cursor, 6);

      const s2 = mod.mergeIncrementalJobOutput(s1, {
        jobId: 'j1',
        sessionId: 's1',
        status: 'running',
        chunk: 'second\n',
        fromCursor: 6,
        nextCursor: 13,
        earliestCursor: 0,
        totalBytes: 13,
        droppedBeforeCursor: false,
        hasMore: false,
        eof: false,
      });
      assert.equal(s2.text, 'first\nsecond\n');
      assert.equal(s2.cursor, 13);

      // When ring buffer evicted earlier bytes, reset cleanly to new window
      const s3 = mod.mergeIncrementalJobOutput(s2, {
        jobId: 'j1',
        sessionId: 's1',
        status: 'completed',
        chunk: 'newest-tail\n',
        fromCursor: 1000,
        nextCursor: 1012,
        earliestCursor: 1000,
        totalBytes: 1012,
        droppedBeforeCursor: true,
        hasMore: false,
        eof: true,
      });
      assert.equal(s3.text, 'newest-tail\n');
      assert.equal(s3.droppedBeforeCursor, true);
      assert.equal(s3.eof, true);
    });

    await check('LocalBackgroundJobsPill & LocalBackgroundJobsDrawer render cleanly in EN & ZH SSR', () => {
      const now = 1_700_000_050_000;
      const sampleJobs = [
        {
          jobId: 'job_run_1',
          sessionId: 's1',
          label: 'Vite Dev Server',
          command: 'npm',
          args: ['run', 'dev'],
          cwdRelative: 'apps/web',
          status: 'running',
          pid: 12345,
          startedAt: now - 15_000,
          startedAtIso: new Date(now - 15_000).toISOString(),
          endedAt: null,
          endedAtIso: null,
          elapsedMs: 15_000,
          exitCode: null,
          signal: null,
          errorMessage: null,
          outputTotalBytes: 2048,
          outputStartCursor: 0,
          outputTruncated: true,
        },
        {
          jobId: 'job_done_2',
          sessionId: 's1',
          label: 'Typecheck',
          command: 'npx',
          args: ['tsc', '--noEmit'],
          cwdRelative: '.',
          status: 'completed',
          pid: 12346,
          startedAt: now - 30_000,
          startedAtIso: new Date(now - 30_000).toISOString(),
          endedAt: now - 22_000,
          endedAtIso: new Date(now - 22_000).toISOString(),
          elapsedMs: 8_000,
          exitCode: 0,
          signal: null,
          errorMessage: null,
          outputTotalBytes: 320,
          outputStartCursor: 0,
          outputTruncated: false,
        },
        {
          jobId: 'job_fail_3',
          sessionId: 's1',
          label: 'Unit Tests',
          command: 'npm',
          args: ['test'],
          cwdRelative: '.',
          status: 'failed',
          pid: 12347,
          startedAt: now - 60_000,
          startedAtIso: new Date(now - 60_000).toISOString(),
          endedAt: now - 55_000,
          endedAtIso: new Date(now - 55_000).toISOString(),
          elapsedMs: 5_000,
          exitCode: 1,
          signal: null,
          errorMessage: 'Process exited with code 1',
          outputTotalBytes: 512,
          outputStartCursor: 0,
          outputTruncated: false,
        },
      ];

      // English pill + drawer
      const enMod = loadDrawerModule('en');
      const hiddenPillHtml = ReactDOMServer.renderToStaticMarkup(
        React.createElement(enMod.LocalBackgroundJobsPill, {
          runningCount: 0,
          totalCount: 0,
          onClick: () => {},
        }),
      );
      assert.equal(hiddenPillHtml, '');

      const enPillHtml = ReactDOMServer.renderToStaticMarkup(
        React.createElement(enMod.LocalBackgroundJobsPill, {
          runningCount: 2,
          totalCount: 3,
          open: false,
          drawerId: 'jobs-drawer',
          onClick: () => {},
        }),
      );
      assert.ok(enPillHtml.includes('2 jobs running'));
      assert.ok(enPillHtml.includes('data-slot="job-pulse-dot"'));
      assert.ok(enPillHtml.includes('animate-ping'));

      const closedDrawerHtml = ReactDOMServer.renderToStaticMarkup(
        React.createElement(enMod.LocalBackgroundJobsDrawer, {
          open: false,
          onOpenChange: () => {},
          jobs: sampleJobs,
        }),
      );
      assert.equal(closedDrawerHtml, '');

      const enDrawerHtml = ReactDOMServer.renderToStaticMarkup(
        React.createElement(enMod.LocalBackgroundJobsDrawer, {
          open: true,
          onOpenChange: () => {},
          jobs: sampleJobs,
          initialSelectedJobId: 'job_run_1',
          initialOutputs: { job_run_1: 'VITE ready in 210 ms\nLocal: http://localhost:5173/\n' },
          onStopJob: () => ({ stopped: true }),
          locale: 'en',
        }),
      );
      assert.ok(enDrawerHtml.includes('Background Jobs'));
      assert.ok(enDrawerHtml.includes('Vite Dev Server'));
      assert.ok(enDrawerHtml.includes('exit 0'));
      assert.ok(enDrawerHtml.includes('exit 1'));
      assert.ok(enDrawerHtml.includes('VITE ready in 210 ms'));
      assert.ok(enDrawerHtml.includes('256 KiB ring buffer'));
      assert.ok(enDrawerHtml.includes('Copy output'));
      assert.ok(enDrawerHtml.includes('Stop'));

      // Chinese pill + drawer
      const zhMod = loadDrawerModule('zh');
      const zhPillHtml = ReactDOMServer.renderToStaticMarkup(
        React.createElement(zhMod.LocalBackgroundJobsPill, {
          runningCount: 2,
          totalCount: 3,
          onClick: () => {},
        }),
      );
      assert.ok(zhPillHtml.includes('2 个后台任务运行中'));

      const zhDrawerHtml = ReactDOMServer.renderToStaticMarkup(
        React.createElement(zhMod.LocalBackgroundJobsDrawer, {
          open: true,
          onOpenChange: () => {},
          jobs: sampleJobs,
          initialSelectedJobId: 'job_fail_3',
          onStopJob: () => ({ stopped: true }),
          locale: 'zh',
        }),
      );
      assert.ok(zhDrawerHtml.includes('后台任务'));
      assert.ok(zhDrawerHtml.includes('实时输出尾览'));
      assert.ok(zhDrawerHtml.includes('退出码 1'));
      assert.ok(zhDrawerHtml.includes('Process exited with code 1'));
    });

    console.log(`\nAll ${passed} checks passed.\n`);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nSelftest failed:', err);
  process.exitCode = 1;
});
