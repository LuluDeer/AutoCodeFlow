/**
 * Wave 51 — Enterprise CLI commands & bug-fix regression tests:
 *   1. `acf trigger <triggerId> [message]` + stdin `-` + `--idempotency-key` + `--spool` & `acf trigger flush`
 *   2. `acf maintenance list | active | calendar [--days 14]`
 *   3. `acf delivery summary [--hours 24] | failures | endpoints | replay <ids...> [--dry-run]`
 *   4. `acf policy explain [--tool ...] [--command ...] [--path ...] [--host ...] [--employee ...]`
 *   5. `acf agent open <sessionId> [--desktop|--web]`
 *   6. `sse.ts` error scrubbing (SSE `ticket=`, URL userinfo, Bearer, `acf_`)
 *   7. `employee.ts` next-step hint includes `"<message>"`
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { Command } from 'commander';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

const { oraInstances, axiosPostMock, axiosGetMock, clientPostMock, configState } = vi.hoisted(() => ({
  oraInstances: [] as Array<{
    start: Mock;
    succeed: Mock;
    warn: Mock;
    fail: Mock;
    stop: Mock;
  }>,
  axiosPostMock: vi.fn(),
  axiosGetMock: vi.fn(),
  clientPostMock: vi.fn(),
  configState: { apiUrl: 'http://localhost:3105' },
}));

vi.mock('axios', () => ({
  default: {
    post: axiosPostMock,
    get: axiosGetMock,
    isAxiosError: (e: unknown) =>
      !!e && typeof e === 'object' && (e as { isAxiosError?: boolean }).isAxiosError === true,
  },
}));

vi.mock('ora', () => ({
  default: () => {
    const o = {
      start: vi.fn(),
      succeed: vi.fn(),
      warn: vi.fn(),
      fail: vi.fn(),
      stop: vi.fn(),
    };
    o.start.mockImplementation(() => o);
    oraInstances.push(o);
    return o;
  },
}));

vi.mock('cli-table3', () => ({
  default: class MockTable {
    rows: unknown[][] = [];
    constructor(public options: unknown) {}
    push(row: unknown[]) {
      this.rows.push(row);
    }
    toString() {
      return `table(${this.rows.length}): ${JSON.stringify(this.rows)}`;
    }
  },
}));

vi.mock('chalk', () => ({
  default: {
    green: (s: unknown) => String(s),
    gray: (s: unknown) => String(s),
    red: (s: unknown) => String(s),
    yellow: (s: unknown) => String(s),
    cyan: (s: unknown) => String(s),
    bold: (s: unknown) => String(s),
  },
}));

vi.mock('../client.js', () => ({
  get: vi.fn(),
  post: vi.fn(),
  getClient: () => ({ post: clientPostMock }),
  normalizeApiBase: (url: string) => {
    const clean = url.replace(/\/+$/, '');
    return clean.endsWith('/api') ? clean : `${clean}/api`;
  },
  unwrap: <T>(raw: unknown): T => {
    if (raw && typeof raw === 'object' && 'data' in (raw as Record<string, unknown>)) {
      const env = raw as { code?: unknown; data?: unknown };
      if (typeof env.code === 'number') return env.data as T;
    }
    return raw as T;
  },
  formatApiError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  classifyApiError: (e: unknown) => {
    if (e && typeof e === 'object' && (e as { code?: string }).code === 'ECONNREFUSED') {
      return 'network';
    }
    if (
      e &&
      typeof e === 'object' &&
      (e as { isAxiosError?: boolean; response?: { status?: number } }).isAxiosError &&
      (e as { response?: { status?: number } }).response?.status === 401
    ) {
      return 'auth';
    }
    return 'unknown';
  },
}));

vi.mock('../config.js', () => ({
  getApiUrl: () => configState.apiUrl,
  getApiKey: () => '',
  getToken: () => 'cli-jwt-token',
  getRefreshToken: () => '',
}));

import { get, post } from '../client.js';
import { triggerCommand } from '../commands/trigger.js';
import { maintenanceCommand } from '../commands/maintenance.js';
import { deliveryCommand } from '../commands/delivery.js';
import { policyCommand } from '../commands/policy.js';
import { agentCommand, buildSessionHandoffUrls } from '../commands/agent.js';
import { employeeCommand } from '../commands/employee.js';
import { streamAgentSession } from '../sse.js';

const mockedGet = vi.mocked(get);
const mockedPost = vi.mocked(post);

function applySilentOverride(cmd: Command): void {
  cmd.exitOverride();
  cmd.configureOutput({
    writeOut: () => {},
    writeErr: () => {},
    outputError: () => {},
  });
  for (const sub of cmd.commands) applySilentOverride(sub);
}

async function runCmd(cmd: Command, argv: string[]): Promise<void> {
  const root = new Command();
  root.addCommand(cmd);
  applySilentOverride(root);
  await root.parseAsync(['node', 'acf', ...argv], { from: 'node' });
}

function captureLogs(): string[] {
  const out: string[] = [];
  vi.spyOn(console, 'log').mockImplementation(((...args: unknown[]) => {
    out.push(args.map((x) => String(x)).join(' '));
  }) as never);
  return out;
}

beforeEach(() => {
  vi.clearAllMocks();
  oraInstances.length = 0;
  configState.apiUrl = 'http://localhost:3105';
  process.exitCode = undefined;
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// 1. acf trigger & durable offline spool
// ---------------------------------------------------------------------------
describe('acf trigger + offline spool + flush', () => {
  it('fires POST /api/inbound-triggers/:id/ingest with HMAC signature, idempotency key & encoded triggerId', async () => {
    axiosPostMock.mockResolvedValueOnce({
      data: { code: 202, message: 'success', data: { status: 'accepted', deliveryId: 'key-1', sessionId: 'sess-1' } },
    });
    const logs = captureLogs();

    await runCmd(triggerCommand(), [
      'trigger',
      'trg/alpha',
      'deploy release v2',
      '--idempotency-key',
      'key-1',
      '--secret',
      'whsec_test_123',
      '--json',
    ]);

    expect(axiosPostMock).toHaveBeenCalledTimes(1);
    const [url, rawBody, cfg] = axiosPostMock.mock.calls[0] as [
      string,
      string,
      { headers: Record<string, string> },
    ];
    expect(url).toBe('http://localhost:3105/api/inbound-triggers/trg%2Falpha/ingest');
    expect(JSON.parse(rawBody)).toEqual({ message: 'deploy release v2', source: 'acf-cli' });
    expect(cfg.headers['X-ACF-Delivery-Id']).toBe('key-1');
    expect(cfg.headers['Idempotency-Key']).toBe('key-1');
    expect(cfg.headers['X-ACF-Signature']).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(JSON.parse(logs[0]!)).toMatchObject({ status: 'accepted', sessionId: 'sess-1' });
  });

  it('spools durably to inbox/ when offline (--spool), never writes secret to disk, and drains via flush', async () => {
    const tmpSpool = await fs.mkdtemp(path.join(os.tmpdir(), 'acf-trigger-spool-'));
    try {
      const netErr = Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:3105'), {
        code: 'ECONNREFUSED',
      });
      axiosPostMock.mockRejectedValueOnce(netErr);
      const spoolLogs = captureLogs();

      await runCmd(triggerCommand(), [
        'trigger',
        'trg-offline',
        '{"event":"release","env":"prod"}',
        '--idempotency-key',
        'idem-offline-1',
        '--secret',
        'SUPER_SECRET_SHOULD_NOT_BE_ON_DISK',
        '--spool',
        '--spool-dir',
        tmpSpool,
        '--json',
      ]);

      const queued = JSON.parse(spoolLogs[0]!);
      expect(queued).toMatchObject({
        ok: true,
        spooled: true,
        triggerId: 'trg-offline',
        idempotencyKey: 'idem-offline-1',
      });

      const inboxFiles = await fs.readdir(path.join(tmpSpool, 'inbox'));
      expect(inboxFiles).toHaveLength(1);
      const onDisk = await fs.readFile(path.join(tmpSpool, 'inbox', inboxFiles[0]!), 'utf-8');
      expect(onDisk).not.toContain('SUPER_SECRET_SHOULD_NOT_BE_ON_DISK');
      expect(JSON.parse(onDisk)).toMatchObject({
        triggerId: 'trg-offline',
        idempotencyKey: 'idem-offline-1',
        payload: { event: 'release', env: 'prod' },
      });

      // Now connectivity returns → acf trigger flush drains inbox cleanly.
      axiosPostMock.mockResolvedValueOnce({
        data: { code: 202, message: 'success', data: { status: 'accepted', deliveryId: 'idem-offline-1' } },
      });
      const flushLogs = captureLogs();
      await runCmd(triggerCommand(), [
        'trigger',
        'flush',
        '--spool-dir',
        tmpSpool,
        '--secret',
        'SUPER_SECRET_SHOULD_NOT_BE_ON_DISK',
        '--json',
      ]);

      const flushed = JSON.parse(flushLogs[0]!);
      expect(flushed).toMatchObject({
        scanned: 1,
        delivered: 1,
        requeued: 0,
        movedToFailed: 0,
      });
      expect(await fs.readdir(path.join(tmpSpool, 'inbox'))).toEqual([]);
      expect(process.exitCode).toBeUndefined();
    } finally {
      await fs.rm(tmpSpool, { recursive: true, force: true });
    }
  });

  it('routes Bearer-JWT trigger & flush through getClient() preserving rawBody via transformRequest', async () => {
    clientPostMock.mockResolvedValueOnce({
      data: { code: 202, message: 'success', data: { status: 'accepted', deliveryId: 'jwt-key-1' } },
    });
    const logs = captureLogs();

    await runCmd(triggerCommand(), [
      'trigger',
      'trg-jwt',
      '{"hello":"world"}',
      '--idempotency-key',
      'jwt-key-1',
      '--json',
    ]);

    expect(axiosPostMock).not.toHaveBeenCalled();
    expect(clientPostMock).toHaveBeenCalledTimes(1);
    const [reqPath, rawBody, cfg] = clientPostMock.mock.calls[0] as [
      string,
      string,
      { headers: Record<string, string>; transformRequest: Array<(d: unknown) => unknown> },
    ];
    expect(reqPath).toBe('/inbound-triggers/trg-jwt/ingest');
    expect(rawBody).toBe('{"hello":"world"}');
    expect(cfg.headers['Authorization']).toBeUndefined();
    expect(cfg.transformRequest[0]!('exact-raw-bytes')).toBe('exact-raw-bytes');
    expect(JSON.parse(logs[0]!)).toMatchObject({ status: 'accepted', deliveryId: 'jwt-key-1' });
  });

  it('moves non-retryable 400 spool entries from inbox/ to failed/ and exits 1', async () => {
    const tmpSpool = await fs.mkdtemp(path.join(os.tmpdir(), 'acf-trigger-fail-'));
    try {
      captureLogs();
      await runCmd(triggerCommand(), [
        'trigger',
        'trg-bad',
        'hello',
        '--queue-only',
        '--spool-dir',
        tmpSpool,
        '--json',
      ]);

      const badReq = Object.assign(new Error('Request failed with status code 400'), {
        isAxiosError: true,
        response: { status: 400 },
      });
      clientPostMock.mockRejectedValueOnce(badReq);

      const flushLogs = captureLogs();
      await runCmd(triggerCommand(), [
        'trigger',
        'flush',
        '--spool-dir',
        tmpSpool,
        '--json',
      ]);

      const summary = JSON.parse(flushLogs[0]!);
      expect(summary).toMatchObject({ scanned: 1, delivered: 0, movedToFailed: 1 });
      expect(await fs.readdir(path.join(tmpSpool, 'inbox'))).toEqual([]);
      expect(await fs.readdir(path.join(tmpSpool, 'failed'))).toHaveLength(1);
      expect(process.exitCode).toBe(1);
    } finally {
      await fs.rm(tmpSpool, { recursive: true, force: true });
    }
  });

  it('on unrecoverable 401 during flush: aborts with EXIT_CODES.AUTH (3) leaving all inbox/ items intact (never poisons failed/)', async () => {
    const tmpSpool = await fs.mkdtemp(path.join(os.tmpdir(), 'acf-trigger-401-'));
    try {
      captureLogs();
      await runCmd(triggerCommand(), [
        'trigger',
        'trg-a',
        'first message',
        '--queue-only',
        '--spool-dir',
        tmpSpool,
        '--json',
      ]);
      await runCmd(triggerCommand(), [
        'trigger',
        'trg-b',
        'second message',
        '--queue-only',
        '--spool-dir',
        tmpSpool,
        '--json',
      ]);
      expect(await fs.readdir(path.join(tmpSpool, 'inbox'))).toHaveLength(2);

      const authErr = Object.assign(new Error('Request failed with status code 401'), {
        isAxiosError: true,
        response: { status: 401 },
      });
      clientPostMock.mockRejectedValueOnce(authErr);

      await expect(
        runCmd(triggerCommand(), [
          'trigger',
          'flush',
          '--spool-dir',
          tmpSpool,
          '--json',
        ]),
      ).rejects.toThrow('process.exit(3)');

      // Aborted immediately after first 401: second entry was not even attempted,
      // and BOTH entries remain safely in inbox/ with zero files in failed/.
      expect(clientPostMock).toHaveBeenCalledTimes(1);
      expect(await fs.readdir(path.join(tmpSpool, 'inbox'))).toHaveLength(2);
      expect(await fs.readdir(path.join(tmpSpool, 'failed'))).toEqual([]);
    } finally {
      await fs.rm(tmpSpool, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// 2. acf maintenance
// ---------------------------------------------------------------------------
describe('acf maintenance', () => {
  it('list calls GET /maintenance-windows with filters', async () => {
    mockedGet.mockResolvedValueOnce({
      items: [
        {
          id: 'mw-1',
          name: 'Q4 Close Freeze',
          mode: 'freeze_block',
          scheduleType: 'one_time',
          enabled: true,
          timezone: 'UTC',
          startsAt: '2026-12-31T00:00:00.000Z',
          endsAt: '2027-01-01T00:00:00.000Z',
          projectId: null,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 50,
    });
    const logs = captureLogs();

    await runCmd(maintenanceCommand(), [
      'maintenance',
      'list',
      '--mode',
      'freeze_block',
      '--enabled',
    ]);

    expect(mockedGet).toHaveBeenCalledWith('/maintenance-windows', {
      projectId: undefined,
      includeGlobal: undefined,
      mode: 'freeze_block',
      scheduleType: undefined,
      enabled: true,
      search: undefined,
      page: 1,
      pageSize: 50,
    });
    expect(logs.join('\n')).toContain('Q4 Close Freeze');
  });

  it('active calls GET /maintenance-windows/active with project & tags', async () => {
    mockedGet.mockResolvedValueOnce({
      evaluatedAt: '2026-12-26T20:00:00.000Z',
      projectId: 'proj-1',
      tags: ['prod', 'billing'],
      active: true,
      effectiveMode: 'freeze_block',
      blocked: true,
      requiresApproval: false,
      allowEmergencyOverride: false,
      nextClearAt: '2026-12-27T00:00:00.000Z',
      matchedWindows: [],
    });
    const logs = captureLogs();

    await runCmd(maintenanceCommand(), [
      'maintenance',
      'active',
      '--project',
      'proj-1',
      '--tags',
      'prod, billing',
      '--json',
    ]);

    expect(mockedGet).toHaveBeenCalledWith('/maintenance-windows/active', {
      projectId: 'proj-1',
      tags: 'prod,billing',
      at: undefined,
    });
    expect(JSON.parse(logs[0]!)).toMatchObject({ active: true, blocked: true });
  });

  it('calendar --days 14 computes ISO start/end 14 days apart matching MaintenanceCalendarQueryDto', async () => {
    mockedGet.mockResolvedValueOnce({
      rangeStart: '2026-12-26T00:00:00.000Z',
      rangeEnd: '2027-01-09T00:00:00.000Z',
      rangeDays: 14,
      projectId: null,
      summary: {
        totalWindows: 1,
        totalOccurrences: 2,
        totalScheduledTasksScanned: 10,
        collidingTaskCount: 1,
        totalCollidingExecutions: 3,
        blockedExecutions: 3,
        approvalRequiredExecutions: 0,
        advisoryExecutions: 0,
        truncatedTasks: false,
      },
      windows: [],
      collidingTasks: [],
      dailyBuckets: [
        {
          date: '2026-12-31',
          activeWindowCount: 1,
          collidingTaskCount: 1,
          collidingExecutionCount: 3,
          modes: ['freeze_block'],
        },
      ],
    });
    const logs = captureLogs();

    await runCmd(maintenanceCommand(), [
      'maintenance',
      'calendar',
      '--days',
      '14',
      '--start',
      '2026-12-26T00:00:00.000Z',
    ]);

    expect(mockedGet).toHaveBeenCalledWith('/maintenance-windows/calendar', {
      start: '2026-12-26T00:00:00.000Z',
      end: '2027-01-09T00:00:00.000Z',
      projectId: undefined,
      includeDisabled: undefined,
    });
    expect(logs.join('\n')).toContain('2026-12-31');
  });
});

// ---------------------------------------------------------------------------
// 3. acf delivery
// ---------------------------------------------------------------------------
describe('acf delivery', () => {
  it('summary --hours 48 calls GET /delivery-diagnostics/summary with windowHours=48', async () => {
    mockedGet.mockResolvedValueOnce({
      generatedAt: '2026-12-26T20:00:00.000Z',
      windowHours: 48,
      degraded: false,
      degradedSources: [],
      totals: {
        attempted: 100,
        succeeded: 98,
        failed: 2,
        successRate: 98,
        inFlightPending: 1,
        inFlightRetrying: 0,
      },
      latencyMs: { p50: 120, p95: 450, sampleCount: 100, basis: 'http_only' },
      deadLetterBacklog: {
        total: 2,
        eventSubscriptionDeadLetters: 2,
        eventOutboxDeadLetters: 0,
        a2aDeadDeliveries: 0,
        oldestDeadLetterAt: null,
      },
      bySource: [],
      topFailingEndpoints: [],
    });
    const logs = captureLogs();

    await runCmd(deliveryCommand(), ['delivery', 'summary', '--hours', '48']);

    expect(mockedGet).toHaveBeenCalledWith('/delivery-diagnostics/summary', {
      windowHours: 48,
    });
    expect(logs.join('\n')).toContain('98.0%');
  });

  it('failures and endpoints scrub credentials in output', async () => {
    mockedGet.mockResolvedValueOnce({
      items: [
        {
          id: 'dlq-1',
          source: 'event_subscription',
          replayable: true,
          targetId: 'sub-1',
          channel: 'webhook',
          endpoint: 'https://bot:pw999@hooks.example.com/ev',
          eventType: 'task.failed',
          statusCode: 502,
          errorCategory: 'server_error',
          error: '502 Bearer LEAK_TOK',
          attempts: 3,
          durationMs: 300,
          failedAt: '2026-12-26T19:00:00.000Z',
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
      totalPages: 1,
      windowHours: 24,
      degraded: false,
      degradedSources: [],
    });
    const failLogs = captureLogs();
    await runCmd(deliveryCommand(), ['delivery', 'failures', '--json']);
    const failParsed = JSON.parse(failLogs[0]!);
    expect(failParsed.items[0].endpoint).toBe('https://[redacted]@hooks.example.com/ev');
    expect(failParsed.items[0].error).toBe('502 Bearer [redacted]');

    mockedGet.mockResolvedValueOnce({
      generatedAt: '2026-12-26T20:00:00.000Z',
      windowHours: 24,
      degraded: false,
      degradedSources: [],
      summary: { total: 1, healthy: 0, degraded: 0, failing: 1 },
      items: [
        {
          source: 'event_subscription',
          targetId: 'sub-1',
          channel: 'webhook',
          endpoint: 'https://u:pass@hooks.example.com/ev',
          enabled: true,
          status: 'failing',
          recommendedAction: 'failing',
          recommendation: 'Inspect endpoint',
          successRate: 25,
          deliveredInWindow: 1,
          failedInWindow: 3,
          deadLetterCount: 3,
          consecutiveFailures: 3,
          p95LatencyMs: 600,
          lastFailureAt: null,
          lastError: 'acf_secretKey12345',
          lastErrorCategory: 'server_error',
        },
      ],
    });
    const epLogs = captureLogs();
    await runCmd(deliveryCommand(), ['delivery', 'endpoints', '--status', 'failing', '--json']);
    const epParsed = JSON.parse(epLogs[0]!);
    expect(epParsed.items[0].endpoint).toBe('https://[redacted]@hooks.example.com/ev');
    expect(epParsed.items[0].lastError).toBe('[redacted]');
  });

  it('replay <ids...> --dry-run posts to /delivery-diagnostics/replay', async () => {
    mockedPost.mockResolvedValueOnce({
      dryRun: true,
      requested: 2,
      attempted: 0,
      succeeded: 0,
      failed: 0,
      notFound: 0,
      skipped: 0,
      results: [
        {
          deliveryId: '11111111-2222-4333-8444-555555555555',
          subscriptionId: 'sub-1',
          eventType: 'task.failed',
          endpoint: 'https://hooks.example.com/ev',
          subscriptionEnabled: true,
          status: 'would_replay',
          error: null,
          warnings: [],
        },
      ],
    });
    const logs = captureLogs();

    await runCmd(deliveryCommand(), [
      'delivery',
      'replay',
      '11111111-2222-4333-8444-555555555555',
      '22222222-2222-4333-8444-555555555555',
      '--dry-run',
      '--reason',
      'check targets',
      '--json',
    ]);

    expect(mockedPost).toHaveBeenCalledWith('/delivery-diagnostics/replay', {
      deliveryIds: [
        '11111111-2222-4333-8444-555555555555',
        '22222222-2222-4333-8444-555555555555',
      ],
      dryRun: true,
      reason: 'check targets',
    });
    expect(JSON.parse(logs[0]!)).toMatchObject({ dryRun: true, requested: 2 });
    expect(process.exitCode).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 4. acf policy explain
// ---------------------------------------------------------------------------
describe('acf policy explain', () => {
  it('maps --tool/--command/--path/--host/--employee to PolicyExplainRequestDto', async () => {
    mockedPost.mockResolvedValueOnce({
      effectiveVerdict: 'deny',
      decidingLayer: 'sandbox_policy',
      summary: 'Blocked by sandbox command denylist',
      trace: [
        {
          layerKey: 'sandbox_policy',
          precedence: 4,
          layerName: 'Sandbox Policy',
          verdict: 'deny',
          applicable: true,
          decided: true,
          reason: 'Command matched denylist',
          matchedRule: 'deny:rm',
          fixItRoute: '/sandbox-policies',
        },
      ],
      fixItHints: [
        {
          label: 'Adjust Sandbox Policy',
          route: '/sandbox-policies',
          detail: 'Review blocked command patterns',
        },
      ],
      evaluatedAt: '2026-12-26T20:00:00.000Z',
    });
    const logs = captureLogs();

    await runCmd(policyCommand(), [
      'policy',
      'explain',
      '--tool',
      'shell_exec',
      '--command',
      'rm -rf /tmp/x',
      '--path',
      '/etc/passwd',
      '--host',
      'api.github.com',
      '--employee',
      'emp-1',
      '--fail-on-deny',
    ]);

    expect(mockedPost).toHaveBeenCalledWith('/governance/policy-explain', {
      toolName: 'shell_exec',
      command: 'rm -rf /tmp/x',
      filePath: '/etc/passwd',
      targetHost: 'api.github.com',
      employeeId: 'emp-1',
    });
    const out = logs.join('\n');
    expect(out).toContain('sandbox_policy');
    expect(out).toContain('Adjust Sandbox Policy');
    expect(process.exitCode).toBe(1);
  });

  it('rejects empty explain invocation with exit code 2', async () => {
    await expect(
      runCmd(policyCommand(), ['policy', 'explain']),
    ).rejects.toThrow('process.exit(2)');
    expect(mockedPost).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 5. acf agent open
// ---------------------------------------------------------------------------
describe('acf agent open', () => {
  it('builds desktop & web handoff URLs, strips API URL userinfo, and encodes sessionId', () => {
    configState.apiUrl = 'https://admin:s3cret@acf.example.com/api';
    const urls = buildSessionHandoffUrls('sess-123', { employeeId: 'emp-9' });
    expect(urls.desktopUrl).toBe('autocodeflow://employee-session/sess-123?employee=emp-9');
    expect(urls.webUrl).toBe('https://acf.example.com/workbench?session=sess-123&employee=emp-9');
    expect(urls.webUrl).not.toContain('s3cret');
  });

  it('--desktop --json and --web --json emit clean handoff payloads without spawning OS opener', async () => {
    const desktopLogs = captureLogs();
    await runCmd(agentCommand(), ['agent', 'open', 'sess-1', '--desktop', '--json']);
    expect(JSON.parse(desktopLogs[0]!)).toMatchObject({
      sessionId: 'sess-1',
      target: 'desktop',
      url: 'autocodeflow://employee-session/sess-1',
      launched: false,
    });

    const webLogs = captureLogs();
    await runCmd(agentCommand(), ['agent', 'open', 'sess-1', '--web', '--json']);
    expect(JSON.parse(webLogs[0]!)).toMatchObject({
      sessionId: 'sess-1',
      target: 'web',
      url: 'http://localhost:3105/workbench?session=sess-1',
      launched: false,
    });
  });

  it('rejects passing both --desktop and --web with exit code 2', async () => {
    await expect(
      runCmd(agentCommand(), ['agent', 'open', 'sess-1', '--desktop', '--web']),
    ).rejects.toThrow('process.exit(2)');
  });
});

// ---------------------------------------------------------------------------
// 6. sse.ts ticket & credential scrubbing
// ---------------------------------------------------------------------------
describe('sse.ts error credential scrubbing', () => {
  it('scrubs ticket=, URL userinfo, Bearer, and acf_ tokens before emitting NDJSON and onError', async () => {
    axiosGetMock.mockRejectedValueOnce(
      new Error(
        'connect ECONNREFUSED https://u:pw@acf.internal/api/agent/sessions/s1/stream?ticket=TK-LIVE-777&fromSeq=0 Bearer TOK_XYZ acf_key12345678',
      ),
    );
    const frames: Array<Record<string, unknown>> = [];
    const errors: Error[] = [];

    await streamAgentSession(
      { post: async () => ({ ticket: 'TK-LIVE-777' }) },
      's1',
      {
        onFrame: (f) => frames.push(f),
        onError: (e) => errors.push(e),
      },
    );

    const errFrame = frames.find((f) => f.type === 'error');
    expect(errFrame).toBeTruthy();
    const frameMsg = String(errFrame!.message);
    for (const msg of [frameMsg, errors[0]!.message]) {
      expect(msg).not.toContain('TK-LIVE-777');
      expect(msg).not.toContain('u:pw@');
      expect(msg).not.toContain('TOK_XYZ');
      expect(msg).not.toContain('acf_key12345678');
      expect(msg).toContain('ticket=[redacted]');
      expect(msg).toContain('https://[redacted]@acf.internal');
      expect(msg).toContain('Bearer [redacted]');
    }
  });
});

// ---------------------------------------------------------------------------
// 7. employee.ts next-step hint UX fix
// ---------------------------------------------------------------------------
describe('employee ask next-step hint', () => {
  it('includes sample "<message>" argument on both new-session and --session paths', async () => {
    mockedPost.mockResolvedValueOnce({
      sessionId: 'sess-new',
      status: 'running',
      employee: { id: 'emp-1', name: 'Ops Bot' },
    });
    const newLogs = captureLogs();
    await runCmd(employeeCommand(), ['employee', 'ask', 'emp-1', 'check alerts']);
    expect(newLogs.join('\n')).toContain(
      'acf employee ask emp-1 --session sess-new --stream "<message>"',
    );

    mockedPost.mockResolvedValueOnce({
      sessionId: 'sess-existing',
      action: 'enqueued',
      status: 'running',
    });
    const existingLogs = captureLogs();
    await runCmd(employeeCommand(), [
      'employee',
      'ask',
      'emp-1',
      '--session',
      'sess-existing',
      'follow up',
    ]);
    expect(existingLogs.join('\n')).toContain(
      'acf employee ask emp-1 --session sess-existing --stream "<message>"',
    );
  });
});
