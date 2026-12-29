/**
 * Real child-process integration tests for Wave 55 FIX-CLI-1 (4 audited P0/P1 bugs):
 *   1. [P0] `acf exec watch` & `acf exec tail` must NOT exit 0 on first poll (`timer.unref()` removed)
 *   2. [P0] Cross-origin switch (`acf profile use`, `acf config set-url`) clears disk JWT + refreshToken
 *   3. [P1] Explicit CLI `--profile <name>` overrides `ACF_API_URL` env var & exits 2 if unknown
 *   4. [P1] `acf exec watch` honors `page.nextCursor` / `page.lineNumbers` on sparse log cursors
 * Also exercises `acf run` exit codes and cancellation of an in-flight HTTP poll.
 *
 * Spawns the real compiled `dist/index.js` binary with Node (no mocks, no tsx loader handles)
 * against real loopback `http.createServer` instances on `127.0.0.1:0` and an isolated `ACF_CONFIG_DIR`.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const PKG_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST_ENTRY = path.join(PKG_DIR, 'dist', 'index.js');

interface ChildRunResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

function startCliChild(
  args: string[],
  envOverrides: Record<string, string | undefined>,
  { timeoutMs = 15_000, inheritEnv = true } = {},
) {
  const childEnv: NodeJS.ProcessEnv = inheritEnv ? { ...process.env } : {};
  // Strip ambient ACF_* vars (Windows environment names are case-insensitive).
  for (const key of Object.keys(childEnv)) {
    if (key.toUpperCase().startsWith('ACF_')) delete childEnv[key];
  }
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete childEnv[k];
    else childEnv[k] = v;
  }

  const child = spawn(process.execPath, [DIST_ENTRY, ...args], {
    cwd: PKG_DIR,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const killIfRunning = () => {
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }
  };

  const result = new Promise<ChildRunResult>((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
    });

    let watchdogFired = false;
    let childError: Error | undefined;
    const killTimer = setTimeout(() => {
      watchdogFired = true;
      killIfRunning();
    }, timeoutMs);

    child.on('error', (err) => {
      childError = err;
    });
    child.once('close', (code, signal) => {
      clearTimeout(killTimer);
      if (watchdogFired) {
        reject(new Error(
          `CLI child timed out after ${timeoutMs}ms: acf ${args.join(' ')}\nstdout=${stdout}\nstderr=${stderr}`,
        ));
      } else if (childError) {
        reject(childError);
      } else {
        resolve({ code, signal, stdout, stderr });
      }
    });
  });

  return {
    child,
    result,
    stop: async () => {
      killIfRunning();
      // Always reap the child before removing its config or closing the fixture.
      await result.catch(() => undefined);
    },
  };
}

function runCliChild(
  args: string[],
  envOverrides: Record<string, string | undefined>,
): Promise<ChildRunResult> {
  return startCliChild(args, envOverrides).result;
}

async function startHttpServer(
  handler: http.RequestListener,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  server.keepAliveTimeout = 5_000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral loopback port');
  }
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

function sendJson(res: http.ServerResponse, statusCode: number, data: unknown): void {
  const body = JSON.stringify({ code: 0, message: 'success', data });
  res.writeHead(statusCode, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
    connection: 'keep-alive',
  });
  res.end(body);
}

beforeAll(() => {
  const watchedSrcFiles = [
    'src/index.ts',
    'src/config.ts',
    'src/client.ts',
    'src/commands/exec-watch.ts',
    'src/commands/exec.ts',
    'src/commands/profile.ts',
    'src/commands/run.ts',
  ].map((rel) => path.join(PKG_DIR, rel));

  const distMtime = fs.existsSync(DIST_ENTRY) ? fs.statSync(DIST_ENTRY).mtimeMs : 0;
  const maxSrcMtime = Math.max(...watchedSrcFiles.map((p) => fs.statSync(p).mtimeMs));
  if (!fs.existsSync(DIST_ENTRY) || distMtime < maxSrcMtime) {
    execFileSync('npm', ['run', 'build'], {
      cwd: PKG_DIR,
      stdio: 'ignore',
      shell: process.platform === 'win32',
    });
  }
});

describe('Wave 55 FIX-CLI-1 real child-process integration', () => {
  it('Bug #1 (exec watch): stays alive across polling sleep and exits 1 when Poll 2 returns failed', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-cli-w55-watch-'));
    let execPolls = 0;

    const srv = await startHttpServer((req, res) => {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (reqUrl.pathname === '/api/tasks/executions/exec-poll-1') {
        execPolls++;
        if (execPolls === 1) {
          sendJson(res, 200, { id: 'exec-poll-1', status: 'running' });
        } else {
          sendJson(res, 200, {
            id: 'exec-poll-1',
            status: 'failed',
            exitCode: 1,
            errorMessage: 'worker exited non-zero',
          });
        }
        return;
      }
      if (reqUrl.pathname === '/api/tasks/executions/exec-poll-1/logs') {
        sendJson(res, 200, { lines: [], lineNumbers: [], nextCursor: 0, hasMore: false });
        return;
      }
      res.writeHead(404).end();
    });

    try {
      const result = await runCliChild(
        ['exec', 'watch', 'exec-poll-1', '--interval', '500'],
        {
          ACF_CONFIG_DIR: tmpDir,
          ACF_API_URL: srv.url,
          ACF_API_KEY: 'acf_testkey_integration_0001',
        },
      );
      // With the old timer.unref() bug, node exited 0 after poll 1!
      expect(result.code).toBe(1);
      expect(execPolls).toBeGreaterThanOrEqual(2);
      expect(result.stderr).toContain('failed');
    } finally {
      await srv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Bug #1 (exec tail polling fallback): stays alive across polling sleep under ACF_API_KEY and exits 1 on failed', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-cli-w55-tail-'));
    let execPolls = 0;
    const seenFromLines: number[] = [];

    const srv = await startHttpServer((req, res) => {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (reqUrl.pathname === '/api/tasks/executions/exec-tail-1') {
        execPolls++;
        // Initial fetch (poll 1) + first loop check (poll 2) = running; poll 3 = failed
        if (execPolls <= 2) {
          sendJson(res, 200, { id: 'exec-tail-1', taskId: 'task-1', status: 'running' });
        } else {
          sendJson(res, 200, {
            id: 'exec-tail-1',
            taskId: 'task-1',
            status: 'failed',
            exitCode: 1,
            errorMessage: 'tail failure',
          });
        }
        return;
      }
      if (reqUrl.pathname === '/api/tasks/executions/exec-tail-1/logs') {
        const fromLine = Number(reqUrl.searchParams.get('fromLine') ?? '0');
        seenFromLines.push(fromLine);
        if (fromLine === 0) {
          sendJson(res, 200, {
            lines: ['tail-line-1'],
            lineNumbers: [0],
            nextCursor: 1,
            hasMore: false,
          });
        } else if (fromLine === 1 && execPolls >= 2) {
          sendJson(res, 200, {
            lines: ['tail-line-2'],
            lineNumbers: [1],
            nextCursor: 2,
            hasMore: false,
          });
        } else {
          sendJson(res, 200, { lines: [], lineNumbers: [], nextCursor: fromLine, hasMore: false });
        }
        return;
      }
      res.writeHead(404).end();
    });

    try {
      const result = await runCliChild(['exec', 'tail', 'exec-tail-1'], {
        ACF_CONFIG_DIR: tmpDir,
        ACF_API_URL: srv.url,
        ACF_API_KEY: 'acf_testkey_integration_0002',
      });
      // With the old t.unref() bug, node exited 0 on first sleepMs()!
      expect(result.code).toBe(1);
      expect(execPolls).toBeGreaterThanOrEqual(3);
      expect(result.stdout).toBe('tail-line-1\ntail-line-2\n');
      expect(seenFromLines[0]).toBe(0);
      expect(seenFromLines).toContain(1);
    } finally {
      await srv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Bug #2: switching origins via `acf profile use` clears disk JWT + refreshToken; same-origin `config set-url` preserves auth', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-cli-w55-origin-'));
    const configPath = path.join(tmpDir, 'config.json');

    try {
      // Seed config.json on origin A with both JWT access token and refreshToken
      fs.writeFileSync(
        configPath,
        JSON.stringify({
          apiUrl: 'https://origin-a.example.com',
          token: 'jwt-secret-origin-a',
          refreshToken: 'refresh-secret-origin-a',
        }),
        { mode: 0o600 },
      );

      // Same-origin path update via `acf config set-url` must preserve JWT + refreshToken
      const sameOriginRes = await runCliChild(
        ['config', 'set-url', 'https://origin-a.example.com/api/v2'],
        { ACF_CONFIG_DIR: tmpDir },
      );
      expect(sameOriginRes.code).toBe(0);
      expect(sameOriginRes.stderr).not.toContain('origin changed');
      const afterSame = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(afterSame).toMatchObject({
        apiUrl: 'https://origin-a.example.com/api/v2',
        token: 'jwt-secret-origin-a',
        refreshToken: 'refresh-secret-origin-a',
      });

      // Add profile B pointing to a DIFFERENT origin and switch to it with `acf profile use`
      const addRes = await runCliChild(
        ['profile', 'add', 'env-b', '--url', 'https://origin-b.example.com', '--json'],
        { ACF_CONFIG_DIR: tmpDir },
      );
      expect(addRes.code).toBe(0);

      const useRes = await runCliChild(['profile', 'use', 'env-b', '--json'], {
        ACF_CONFIG_DIR: tmpDir,
      });
      expect(useRes.code).toBe(0);
      expect(JSON.parse(useRes.stdout).activeProfile).toBe('env-b');
      expect(useRes.stderr).toContain('origin changed');
      expect(useRes.stderr).toContain('acf login');

      const afterSwitch = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      expect(afterSwitch).toMatchObject({
        apiUrl: 'https://origin-b.example.com',
        token: '',
        refreshToken: '',
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Bug #3: explicit `--profile staging` overrides ACF_API_URL env var and `--profile nonexistent` exits 2 without hitting prod', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-cli-w55-profile-'));
    let prodHits = 0;
    let stagingHits = 0;

    const prodSrv = await startHttpServer((req, res) => {
      prodHits++;
      sendJson(res, 200, { checkedAt: '2026-12-27T00:00:00.000Z', env: 'prod', path: req.url });
    });
    const stagingSrv = await startHttpServer((req, res) => {
      stagingHits++;
      sendJson(res, 200, { checkedAt: '2026-12-27T00:00:00.000Z', env: 'staging', path: req.url });
    });

    try {
      const addRes = await runCliChild(
        ['profile', 'add', 'staging', '--url', stagingSrv.url, '--json'],
        { ACF_CONFIG_DIR: tmpDir },
      );
      expect(addRes.code).toBe(0);

      // 1) Explicit --profile staging MUST override ACF_API_URL=prodSrv.url
      const okRes = await runCliChild(['--profile', 'staging', 'whoami', '--json'], {
        ACF_CONFIG_DIR: tmpDir,
        ACF_API_URL: prodSrv.url,
        ACF_API_KEY: 'acf_testkey_integration_0003',
      });
      expect(okRes.code).toBe(0);
      expect(stagingHits).toBe(1);
      expect(prodHits).toBe(0);
      expect(JSON.parse(okRes.stdout).apiUrl).toBe(stagingSrv.url);

      // 2) Explicit --profile nonexistent MUST exit 2 and NEVER hit prod
      const badRes = await runCliChild(['--profile', 'nonexistent', 'whoami', '--json'], {
        ACF_CONFIG_DIR: tmpDir,
        ACF_API_URL: prodSrv.url,
        ACF_API_KEY: 'acf_testkey_integration_0003',
      });
      expect(badRes.code).toBe(2);
      expect(prodHits).toBe(0);
      expect(badRes.stderr).toContain('nonexistent');
    } finally {
      await prodSrv.close();
      await stagingSrv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Bug #4: `acf exec watch` advances cursor via sparse `nextCursor`/`lineNumbers` with zero duplicate lines', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-cli-w55-cursor-'));
    let execPolls = 0;
    const seenFromLines: number[] = [];

    const srv = await startHttpServer((req, res) => {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (reqUrl.pathname === '/api/tasks/executions/exec-sparse-live') {
        execPolls++;
        sendJson(res, 200, {
          id: 'exec-sparse-live',
          status: execPolls === 1 ? 'running' : 'success',
          durationMs: 750,
        });
        return;
      }
      if (reqUrl.pathname === '/api/tasks/executions/exec-sparse-live/logs') {
        const fromLine = Number(reqUrl.searchParams.get('fromLine') ?? '0');
        seenFromLines.push(fromLine);
        if (fromLine === 0) {
          sendJson(res, 200, {
            lines: ['gap-0', 'gap-1', 'gap-50', 'gap-51'],
            lineNumbers: [0, 1, 50, 51],
            nextCursor: 52,
            hasMore: false,
          });
        } else if (fromLine === 52) {
          sendJson(res, 200, {
            lines: ['gap-52'],
            lineNumbers: [52],
            nextCursor: 53,
            hasMore: false,
          });
        } else {
          sendJson(res, 200, { lines: [], lineNumbers: [], nextCursor: fromLine, hasMore: false });
        }
        return;
      }
      res.writeHead(404).end();
    });

    try {
      const result = await runCliChild(
        ['exec', 'watch', 'exec-sparse-live', '--interval', '500'],
        {
          ACF_CONFIG_DIR: tmpDir,
          ACF_API_URL: srv.url,
          ACF_API_KEY: 'acf_testkey_integration_0004',
        },
      );
      expect(result.code).toBe(0);
      expect(seenFromLines).toEqual([0, 52]);
      expect(result.stdout).toBe('gap-0\ngap-1\ngap-50\ngap-51\ngap-52\n');
    } finally {
      await srv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

type RunWaitScenario = 'completed' | 'timeout' | 'SIGINT' | 'SIGTERM';

async function checkRunWait(scenario: RunWaitScenario): Promise<void> {
  const sop = {
    id: '11111111-1111-4111-8111-111111111111',
    slug: 'local-sop',
    title: 'Local SOP',
    currentVersion: '1.0.0',
  };
  const executorId = '22222222-2222-4222-8222-222222222222';
  const executionId = '33333333-3333-4333-8333-333333333333';
  const assignment = { id: executionId, sopId: sop.id, targetExecutorId: executorId, status: 'assigned' };
  const sopRoute = `GET /api/sop/${sop.id}`;
  const assignRoute = `POST /api/sop/${sop.id}/assign`;
  const pollRoute = `GET /api/sop/assignments/${executionId}`;
  const routes: string[] = [];
  const assignBodies: string[] = [];
  let sawAuthorization = false;

  const completed = scenario === 'completed';
  const timedOut = scenario === 'timeout';
  const signal = scenario === 'SIGINT' || scenario === 'SIGTERM' ? scenario : undefined;
  const timeoutSec = timedOut ? 2 : 60;
  const exitCode = completed ? 0 : timedOut ? 3 : 130;
  const promptAbortMs = 5_000; // Well below both the transport and signal cases' CLI deadlines.

  let markPollStarted!: (at: number) => void;
  const pollStarted = new Promise<number>((resolve) => { markPollStarted = resolve; });
  let markPollDisconnected!: () => void;
  const pollDisconnected = new Promise<void>((resolve) => { markPollDisconnected = resolve; });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-cli-run-wait-'));
  let srv: Awaited<ReturnType<typeof startHttpServer>> | undefined;
  let cli: ReturnType<typeof startCliChild> | undefined;
  try {
    srv = await startHttpServer((req, res) => {
      const route = `${req.method} ${req.url}`;
      routes.push(route);
      sawAuthorization ||= req.headers.authorization !== undefined;
      if (route === sopRoute) {
        sendJson(res, 200, sop);
      } else if (route === assignRoute) {
        let body = '';
        req.setEncoding('utf8').on('data', (chunk: string) => { body += chunk; });
        req.once('end', () => {
          assignBodies.push(body);
          sendJson(res, 200, assignment);
        });
      } else if (route === pollRoute) {
        if (completed) {
          sendJson(res, 200, { assignment: { ...assignment, status: 'completed' }, clarifications: [] });
        } else {
          // Never respond. Arm the peer-close listener before allowing a signal.
          req.socket.once('close', markPollDisconnected);
          markPollStarted(performance.now());
        }
      } else {
        res.writeHead(404).end();
      }
    });

    cli = startCliChild([
      '--api-url', srv.url, 'run', sop.id, '--executor', executorId,
      '--timeout', String(timeoutSec), '--interval', '200', '--json',
    ], {
      ACF_CONFIG_DIR: tmpDir,
      ACF_API_URL: srv.url,
      HOME: tmpDir,
      XDG_CONFIG_HOME: tmpDir,
      USERPROFILE: tmpDir,
      APPDATA: tmpDir,
      LOCALAPPDATA: tmpDir,
      NO_COLOR: '1',
      ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot ?? process.env.SYSTEMROOT } : {}),
    }, { inheritEnv: false }); // No inherited tokens, proxy settings, or NODE_OPTIONS preloads.

    let result: ChildRunResult;
    if (completed) {
      result = await cli.result;
    } else {
      const pollStartedAt = await Promise.race([
        pollStarted,
        cli.result.then(({ code, signal, stdout, stderr }) => {
          throw new Error(`CLI exited before reaching the hung GET (code=${code}, signal=${signal})\nstdout=${stdout}\nstderr=${stderr}`);
        }),
      ]);
      const abortMeasuredFrom = signal ? performance.now() : pollStartedAt;
      if (signal) expect(cli.child.kill(signal), `deliver ${signal} to the polling child`).toBe(true);

      const deadline = new AbortController();
      try {
        [result] = await Promise.race([
          Promise.all([cli.result, pollDisconnected]),
          delay(promptAbortMs, undefined, { signal: deadline.signal }).then(() => {
            throw new Error(`${scenario}: CLI did not exit and close the hung poll within ${promptAbortMs}ms`);
          }),
        ]);
      } finally {
        deadline.abort();
      }
      // Check both events before teardown, which itself would close the socket.
      expect(performance.now() - abortMeasuredFrom).toBeLessThan(promptAbortMs);
    }

    expect(result).toMatchObject({ code: exitCode, signal: null, stderr: '' });
    expect(routes).toEqual([sopRoute, assignRoute, pollRoute]);
    expect(sawAuthorization).toBe(false);
    expect(assignBodies.map((body) => JSON.parse(body))).toEqual([{ executorId }]);
    // Parse all of stdout: an extra summary or any log contamination must fail.
    const summary = JSON.parse(result.stdout);
    expect(summary).toMatchObject({
      ok: completed,
      exitCode,
      executionId,
      sopId: sop.id,
      executorId,
      status: completed ? 'completed' : 'assigned',
      waited: true,
      timedOut,
      failureReason: completed ? null : expect.stringMatching(
        timedOut ? new RegExp(`timed out after ${timeoutSec}s`, 'i') : /interrupted/i,
      ),
    });
    // The CLI's measured run duration excludes Node startup and module loading.
    if (timedOut) expect(summary.durationMs).toBeGreaterThanOrEqual(timeoutSec * 1_000 - 200);
  } finally {
    try {
      await cli?.stop();
    } finally {
      try {
        await srv?.close();
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }
  }
}

describe('acf run real child-process wait cancellation', () => {
  // Leave room for startup, the shorter post-GET bound, and failure cleanup.
  const testTimeoutMs = 25_000;
  it('exits normally when the assignment poll returns completed', () => checkRunWait('completed'), testTimeoutMs);
  it('exits 3 and disconnects an in-flight poll at the CLI deadline', () => checkRunWait('timeout'), testTimeoutMs);

  // On Windows child.kill terminates the process instead of delivering a catchable POSIX signal.
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    it.skipIf(process.platform === 'win32')(
      `exits 130 and disconnects an in-flight poll after real ${signal} (POSIX only)`,
      () => checkRunWait(signal),
      testTimeoutMs,
    );
  }
});
