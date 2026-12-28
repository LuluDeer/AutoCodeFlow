// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 969 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 44 · CLI-1: Enterprise ops & high-frequency employee workflow commands.
 *
 * Covers:
 *   1. acf presence
 *   2. acf agent export <sessionId> [--format md|html|json] [-o <file>]
 *   3. acf agent kill-switch status | pause | resume
 *   4. acf subscriptions health [id] | replay-all <id>
 *   5. acf snippets list | render <id> [--var key=val ...]
 *   6. acf mcp probe [serverId] | tools [-q <query>]
 *   7. acf evidence list | create | verify <id>
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { Command, CommanderError } from 'commander';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

const { oraInstances } = vi.hoisted(() => ({
  oraInstances: [] as Array<{
    start: Mock;
    succeed: Mock;
    warn: Mock;
    fail: Mock;
    stop: Mock;
    text: string;
  }>,
}));

function lastSpinner() {
  const s = oraInstances.at(-1);
  expect(s, 'expected ora spinner to be instantiated').toBeTruthy();
  return s!;
}

vi.mock('ora', () => ({
  default: () => {
    const o = {
      start: vi.fn(),
      succeed: vi.fn(),
      warn: vi.fn(),
      fail: vi.fn(),
      stop: vi.fn(),
      text: '',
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
  getRaw: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
  resetClient: vi.fn(),
  formatApiError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  classifyApiError: () => 'unknown',
  ANALYZE_TIMEOUT_MS: 120_000,
  UPLOAD_TIMEOUT_MS: 300_000,
}));

vi.mock('../config.js', () => ({
  getApiUrl: () => 'http://localhost:3105',
  getApiKey: () => '',
  getToken: () => '',
  getRefreshToken: () => '',
  setApiUrl: vi.fn(),
  setToken: vi.fn(),
  setRefreshToken: vi.fn(),
  clearAuth: vi.fn(),
  showConfig: vi.fn(),
}));

import { get, post } from '../client.js';
import { presenceCommand } from '../commands/presence.js';
import { agentCommand } from '../commands/agent.js';
import { subscriptionsCommand } from '../commands/subscriptions.js';
import { snippetsCommand } from '../commands/snippets.js';
import { mcpCommand } from '../commands/mcp.js';
import { evidenceCommand } from '../commands/evidence.js';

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

function captureConsoleLog(): string[] {
  const out: string[] = [];
  vi.spyOn(console, 'log').mockImplementation(((...args: unknown[]) => {
    out.push(args.map((x) => String(x)).join(' '));
  }) as never);
  return out;
}

function captureStdoutWrite(): string[] {
  const chunks: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
    chunks.push(String(chunk));
    return true;
  }) as never);
  return chunks;
}

function captureStderrWrite(): string[] {
  const chunks: string[] = [];
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
    chunks.push(String(chunk));
    return true;
  }) as never);
  return chunks;
}

beforeEach(() => {
  vi.clearAllMocks();
  oraInstances.length = 0;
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
// 1. acf presence
// ---------------------------------------------------------------------------
describe('acf presence', () => {
  const sampleOverview = {
    executors: {
      online: 3,
      offline: 1,
      busy: 2,
      total: 4,
      heartbeatThresholdSeconds: 90,
      personalNodes: [
        {
          id: 'node-1',
          source: 'node',
          name: 'macbook-pro',
          deviceFingerprint: 'fp-1234567890ab',
          ownerUserId: 1,
          executorId: 'exec-1',
          capabilityProfile: 'personal',
          status: 'online',
          online: true,
          busy: true,
          runningTaskCount: 1,
          clientVersion: '2.7.0',
          lastHeartbeatAt: '2026-12-26T18:00:00.000Z',
        },
      ],
    },
    employees: [
      {
        employeeId: 'emp-1',
        name: 'Ops Guardian',
        title: 'SRE',
        avatar: null,
        employeeStatus: 'published',
        state: 'waiting_approval',
        activeSessionCount: 1,
        waitingApprovalCount: 2,
        lastActivityAt: '2026-12-26T18:05:00.000Z',
        boundNodeOnline: true,
      },
      {
        employeeId: 'emp-2',
        name: 'QA Bot',
        title: null,
        avatar: null,
        employeeStatus: 'published',
        state: 'idle',
        activeSessionCount: 0,
        waitingApprovalCount: 0,
        lastActivityAt: null,
        boundNodeOnline: null,
      },
    ],
    activeSessions: [
      {
        sessionId: 'sess-1',
        title: 'Investigate alert',
        kind: 'employee',
        status: 'waiting_input',
        waitingKind: 'approval',
        waitingFor: 'Approve deploy',
        pendingApprovalCount: 1,
        employeeId: 'emp-1',
        employeeName: 'Ops Guardian',
        startedAt: '2026-12-26T18:01:00.000Z',
        updatedAt: '2026-12-26T18:05:00.000Z',
      },
    ],
    checkedAt: '2026-12-26T18:10:00.000Z',
    degraded: true,
    degradedSections: ['duty_runs'],
  };

  it('calls GET /presence/overview and renders summary + tables + degraded banner', async () => {
    mockedGet.mockResolvedValueOnce(sampleOverview);
    const logs = captureConsoleLog();

    await runCmd(presenceCommand(), ['presence']);

    expect(mockedGet).toHaveBeenCalledWith('/presence/overview');
    const out = logs.join('\n');
    expect(out).toContain('3 online');
    expect(out).toContain('1 offline');
    expect(out).toContain('Degraded sections: duty_runs');
    expect(out).toContain('macbook-pro');
    expect(out).toContain('Ops Guardian (SRE)');
    expect(out).toContain('waiting_approval');
    expect(out).toContain('sess-1');
  });

  it('emits raw JSON on --json', async () => {
    mockedGet.mockResolvedValueOnce(sampleOverview);
    const logs = captureConsoleLog();

    await runCmd(presenceCommand(), ['presence', '--json']);

    expect(logs).toHaveLength(1);
    expect(JSON.parse(logs[0]!)).toEqual(sampleOverview);
  });
});

// ---------------------------------------------------------------------------
// 2. acf agent export
// ---------------------------------------------------------------------------
describe('acf agent export', () => {
  it('defaults to md and prints markdown content to stdout', async () => {
    mockedGet.mockResolvedValueOnce({
      filename: 'session-s1.md',
      contentType: 'text/markdown; charset=utf-8',
      content: '# Session Report\nHello',
      exportedAt: '2026-12-26T18:10:00.000Z',
      stats: { totalSteps: 4, totalToolCalls: 2, totalApprovals: 1 },
    });
    const stdout = captureStdoutWrite();

    await runCmd(agentCommand(), ['agent', 'export', 'sess-1']);

    expect(mockedGet).toHaveBeenCalledWith('/agent/sessions/sess-1/export/markdown');
    expect(stdout.join('')).toBe('# Session Report\nHello\n');
  });

  it('writes HTML report to local file with --format html -o <file>', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'acf-cli-export-'));
    const outFile = path.join(tmpDir, 'report.html');
    try {
      mockedGet.mockResolvedValueOnce({
        filename: 'session-s2.html',
        contentType: 'text/html; charset=utf-8',
        content: '<!doctype html><html><body>OK</body></html>',
        exportedAt: '2026-12-26T18:10:00.000Z',
        stats: { totalSteps: 3, totalToolCalls: 1, totalApprovals: 0 },
      });
      captureConsoleLog();

      await runCmd(agentCommand(), ['agent', 'export', 'sess-2', '--format', 'html', '-o', outFile]);

      expect(mockedGet).toHaveBeenCalledWith('/agent/sessions/sess-2/export/html');
      const written = await fs.readFile(outFile, 'utf-8');
      expect(written).toBe('<!doctype html><html><body>OK</body></html>');
      expect(lastSpinner().succeed).toHaveBeenCalledWith(
        expect.stringContaining(outFile),
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('calls /export for --format json and outputs formatted JSON', async () => {
    const transcript = {
      exportedAt: '2026-12-26T18:10:00.000Z',
      session: { id: 'sess-3', status: 'succeeded' },
      steps: [],
    };
    mockedGet.mockResolvedValueOnce(transcript);
    const logs = captureConsoleLog();

    await runCmd(agentCommand(), ['agent', 'export', 'sess-3', '--format', 'json']);

    expect(mockedGet).toHaveBeenCalledWith('/agent/sessions/sess-3/export');
    expect(JSON.parse(logs.join('\n'))).toEqual(transcript);
  });

  it('rejects unsupported --format at parse stage without calling API', async () => {
    await expect(
      runCmd(agentCommand(), ['agent', 'export', 'sess-1', '--format', 'pdf']),
    ).rejects.toBeInstanceOf(CommanderError);
    expect(mockedGet).not.toHaveBeenCalled();
  });

  it('exits with usage code 2 when output file cannot be written', async () => {
    mockedGet.mockResolvedValueOnce({
      content: '# report',
    });
    const badPath = path.join(os.tmpdir(), 'nonexistent-acf-dir-xyz', 'sub', 'out.md');

    await expect(
      runCmd(agentCommand(), ['agent', 'export', 'sess-1', '-o', badPath]),
    ).rejects.toThrow('process.exit(2)');
  });
});

// ---------------------------------------------------------------------------
// 3. acf agent kill-switch
// ---------------------------------------------------------------------------
describe('acf agent kill-switch', () => {
  const pausedState = {
    global: {
      paused: true,
      reason: 'P0 incident',
      by: 'admin',
      at: '2026-12-26T18:12:00.000Z',
    },
    projects: [
      {
        scopeId: 'proj-alpha',
        paused: false,
        reason: 'recovered',
        by: 'admin',
        at: '2026-12-26T18:15:00.000Z',
      },
    ],
  };

  it('status fetches GET /agent/kill-switch and displays global + projects', async () => {
    mockedGet.mockResolvedValueOnce(pausedState);
    const logs = captureConsoleLog();

    await runCmd(agentCommand(), ['agent', 'kill-switch', 'status']);

    expect(mockedGet).toHaveBeenCalledWith('/agent/kill-switch');
    const out = logs.join('\n');
    expect(out).toContain('PAUSED');
    expect(out).toContain('P0 incident');
    expect(out).toContain('proj-alpha');
  });

  it('pause sends POST /agent/kill-switch for global scope', async () => {
    mockedPost.mockResolvedValueOnce(pausedState);
    captureConsoleLog();

    await runCmd(agentCommand(), [
      'agent',
      'kill-switch',
      'pause',
      '--reason',
      'P0 incident',
    ]);

    expect(mockedPost).toHaveBeenCalledWith('/agent/kill-switch', {
      scope: 'global',
      paused: true,
      reason: 'P0 incident',
    });
  });

  it('pause with --project sends scope=project and scopeId', async () => {
    mockedPost.mockResolvedValueOnce(pausedState);
    const logs = captureConsoleLog();

    await runCmd(agentCommand(), [
      'agent',
      'kill-switch',
      'pause',
      '--reason',
      'deploy freeze',
      '--project',
      'proj-alpha',
      '--json',
    ]);

    expect(mockedPost).toHaveBeenCalledWith('/agent/kill-switch', {
      scope: 'project',
      scopeId: 'proj-alpha',
      paused: true,
      reason: 'deploy freeze',
    });
    expect(JSON.parse(logs[0]!)).toEqual(pausedState);
  });

  it('pause rejects blank --reason with exit code 2 without API call', async () => {
    await expect(
      runCmd(agentCommand(), ['agent', 'kill-switch', 'pause', '--reason', '   ']),
    ).rejects.toThrow('process.exit(2)');
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('resume sends POST /agent/kill-switch/resume with default reason when --reason omitted', async () => {
    const resumedState = {
      global: {
        paused: false,
        reason: 'Resumed via acf CLI',
        by: 'admin',
        at: '2026-12-26T18:20:00.000Z',
      },
      projects: [],
    };
    mockedPost.mockResolvedValueOnce(resumedState);
    captureConsoleLog();

    await runCmd(agentCommand(), ['agent', 'kill-switch', 'resume']);

    expect(mockedPost).toHaveBeenCalledWith('/agent/kill-switch/resume', {
      scope: 'global',
      reason: 'Resumed via acf CLI',
    });
  });

  it('resume with --project and explicit --reason passes both', async () => {
    mockedPost.mockResolvedValueOnce({ global: null, projects: [] });
    captureConsoleLog();

    await runCmd(agentCommand(), [
      'agent',
      'kill-switch',
      'resume',
      '--project',
      'proj-alpha',
      '--reason',
      'mitigated',
    ]);

    expect(mockedPost).toHaveBeenCalledWith('/agent/kill-switch/resume', {
      scope: 'project',
      scopeId: 'proj-alpha',
      reason: 'mitigated',
    });
  });
});

// ---------------------------------------------------------------------------
// 4. acf subscriptions
// ---------------------------------------------------------------------------
describe('acf subscriptions', () => {
  it('health (no id) calls GET /event-subscriptions/health with filters', async () => {
    const payload = {
      summary: {
        totalSubscriptions: 2,
        enabledSubscriptions: 2,
        healthyCount: 1,
        degradedCount: 0,
        failingCount: 1,
        idleCount: 0,
        totalPendingCount: 3,
        totalRetryingCount: 1,
        totalDeadLetterCount: 4,
      },
      items: [
        {
          subscriptionId: 'sub-1',
          url: 'https://hooks.example.com/events',
          enabled: true,
          eventTypes: ['execution.failed'],
          status: 'failing',
          lastDeliveredAt: null,
          lastFailedAt: '2026-12-26T18:00:00.000Z',
          lastError: '502 Bad Gateway',
          pendingCount: 3,
          retryingCount: 1,
          deadLetterCount: 4,
          delivered24h: 1,
          failed24h: 4,
          successRate24h: 20,
          consecutiveFailures: 4,
        },
      ],
    };
    mockedGet.mockResolvedValueOnce(payload);
    const logs = captureConsoleLog();

    await runCmd(subscriptionsCommand(), [
      'subscriptions',
      'health',
      '--status',
      'failing',
      '--event-type',
      'execution.failed',
    ]);

    expect(mockedGet).toHaveBeenCalledWith('/event-subscriptions/health', {
      status: 'failing',
      eventType: 'execution.failed',
    });
    const out = logs.join('\n');
    expect(out).toContain('sub-1');
    expect(out).toContain('1 failing');
  });

  it('health <id> calls GET /event-subscriptions/:id/health', async () => {
    const detail = {
      subscriptionId: 'sub-1',
      url: 'https://hooks.example.com/events',
      enabled: true,
      eventTypes: ['execution.failed'],
      status: 'degraded',
      lastDeliveredAt: '2026-12-26T17:50:00.000Z',
      lastFailedAt: '2026-12-26T18:00:00.000Z',
      lastError: 'timeout',
      pendingCount: 0,
      retryingCount: 1,
      deadLetterCount: 1,
      delivered24h: 9,
      failed24h: 1,
      successRate24h: 90,
      consecutiveFailures: 1,
      recentEvents: [
        {
          id: 'evt-1',
          source: 'dead_letter',
          eventType: 'execution.failed',
          eventId: 'deliv-1',
          outcome: 'dead_letter',
          attempts: 3,
          occurredAt: '2026-12-26T18:00:00.000Z',
          nextAttemptAt: null,
          error: 'timeout',
        },
      ],
    };
    mockedGet.mockResolvedValueOnce(detail);
    const logs = captureConsoleLog();

    await runCmd(subscriptionsCommand(), ['subscriptions', 'health', 'sub-1']);

    expect(mockedGet).toHaveBeenCalledWith('/event-subscriptions/sub-1/health');
    const out = logs.join('\n');
    expect(out).toContain('sub-1');
    expect(out).toContain('90%');
    expect(out).toContain('dead_letter');
  });

  it('health <id> with --status exits with usage code 2', async () => {
    await expect(
      runCmd(subscriptionsCommand(), [
        'subscriptions',
        'health',
        'sub-1',
        '--status',
        'healthy',
      ]),
    ).rejects.toThrow('process.exit(2)');
    expect(mockedGet).not.toHaveBeenCalled();
  });

  it('replay-all posts to /event-subscriptions/:id/dead-letters/replay-all', async () => {
    mockedPost.mockResolvedValueOnce({ attempted: 5, succeeded: 5, failed: 0 });

    await runCmd(subscriptionsCommand(), ['subscriptions', 'replay-all', 'sub-1']);

    expect(mockedPost).toHaveBeenCalledWith(
      '/event-subscriptions/sub-1/dead-letters/replay-all',
    );
    expect(lastSpinner().succeed).toHaveBeenCalledWith(
      expect.stringContaining('5/5'),
    );
    expect(process.exitCode).toBeUndefined();
  });

  it('replay-all sets exitCode=1 when some dead letters fail without polluting --json stderr', async () => {
    mockedPost.mockResolvedValueOnce({ attempted: 4, succeeded: 2, failed: 2 });
    const logs = captureConsoleLog();
    const stderr = captureStderrWrite();

    await runCmd(subscriptionsCommand(), [
      'subscriptions',
      'replay-all',
      'sub-1',
      '--json',
    ]);

    expect(JSON.parse(logs[0]!)).toEqual({ attempted: 4, succeeded: 2, failed: 2 });
    expect(stderr.join('')).toBe('');
    expect(process.exitCode).toBe(1);
  });

  it('BUG-PLAT-13: redacts credentials in url, lastError, and sample error for human & --json', async () => {
    const rawUrl = 'https://alice:s3cret@hooks.example.com/ev?key=acf_1234567890ab';
    const rawErr = 'upstream rejected Bearer RAW_TOK at https://u:p@h/x with acf_live_secret99';
    const detail = {
      subscriptionId: 'sub-sec', url: rawUrl, enabled: true, eventTypes: ['execution.failed'],
      status: 'failing', lastDeliveredAt: null, lastFailedAt: '2026-12-26T18:00:00.000Z',
      lastError: rawErr, pendingCount: 0, retryingCount: 0, deadLetterCount: 1,
      delivered24h: 0, failed24h: 1, successRate24h: 0, consecutiveFailures: 1,
      recentEvents: [{
        id: 'e1', source: 'dead_letter', eventType: 'execution.failed', eventId: null,
        outcome: 'dead_letter', attempts: 3, occurredAt: '2026-12-26T18:00:00.000Z',
        nextAttemptAt: null, error: rawErr,
      }],
    };
    const summary = {
      totalSubscriptions: 1, enabledSubscriptions: 1, healthyCount: 0, degradedCount: 0,
      failingCount: 1, idleCount: 0, totalPendingCount: 0, totalRetryingCount: 0, totalDeadLetterCount: 1,
    };

    mockedGet.mockResolvedValueOnce(detail);
    const jsonLogs = captureConsoleLog();
    await runCmd(subscriptionsCommand(), ['subscriptions', 'health', 'sub-sec', '--json']);
    const parsed = JSON.parse(jsonLogs[0]!);
    expect(parsed.url).toBe('https://[redacted]@hooks.example.com/ev?key=[redacted]');
    expect(parsed.lastError).toBe('upstream rejected Bearer [redacted] at https://[redacted]@h/x with [redacted]');
    expect(parsed.recentEvents[0].error).toBe(parsed.lastError);
    expect(detail.url).toBe(rawUrl);

    mockedGet.mockResolvedValueOnce(detail);
    const humanDetail = captureConsoleLog();
    await runCmd(subscriptionsCommand(), ['subscriptions', 'health', 'sub-sec']);
    mockedGet.mockResolvedValueOnce({ summary, items: [detail] });
    const listJson = captureConsoleLog();
    await runCmd(subscriptionsCommand(), ['subscriptions', 'health', '--json']);
    mockedGet.mockResolvedValueOnce({ summary, items: [detail] });
    const listHuman = captureConsoleLog();
    await runCmd(subscriptionsCommand(), ['subscriptions', 'health']);

    for (const out of [humanDetail.join('\n'), listJson.join('\n'), listHuman.join('\n')]) {
      expect(out).not.toContain('s3cret');
      expect(out).not.toContain('RAW_TOK');
      expect(out).not.toContain('acf_1234567890ab');
      expect(out).not.toContain('acf_live_secret99');
    }
  });
});

// ---------------------------------------------------------------------------
// 5. acf snippets
// ---------------------------------------------------------------------------
describe('acf snippets', () => {
  it('list calls GET /prompt-snippets with scope and query params', async () => {
    mockedGet.mockResolvedValueOnce({
      items: [
        {
          id: 'snip-1',
          ownerUserId: 1,
          scope: 'team',
          title: 'Deploy Checklist',
          description: 'Pre-flight checks',
          content: 'Check {{service}} in {{env}}',
          variables: [
            { name: 'service', required: true },
            { name: 'env', required: false },
          ],
          category: 'ops',
          tags: ['release'],
          employeeId: null,
          slashCommand: '/deploy',
          usageCount: 12,
          isPinned: true,
          createdAt: '2026-12-20T00:00:00.000Z',
          updatedAt: '2026-12-26T00:00:00.000Z',
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    const logs = captureConsoleLog();

    await runCmd(snippetsCommand(), [
      'snippets',
      'list',
      '--scope',
      'team',
      '-q',
      'deploy',
    ]);

    expect(mockedGet).toHaveBeenCalledWith('/prompt-snippets', {
      scope: 'team',
      q: 'deploy',
      category: undefined,
      slash: undefined,
      page: 1,
      pageSize: 20,
    });
    const out = logs.join('\n');
    expect(out).toContain('★ Deploy Checklist');
    expect(out).toContain('service*, env');
  });

  it('list rejects invalid --scope at parse time', async () => {
    await expect(
      runCmd(snippetsCommand(), ['snippets', 'list', '--scope', 'public']),
    ).rejects.toBeInstanceOf(CommanderError);
    expect(mockedGet).not.toHaveBeenCalled();
  });

  it('render collects repeatable --var key=val (preserving "=" in values) and prints rendered text', async () => {
    mockedPost.mockResolvedValueOnce({
      rendered: 'Inspect https://a.com?x=1 in prod',
      missingRequired: ['ticket'],
    });
    const stdout = captureStdoutWrite();
    const stderr = captureStderrWrite();

    await runCmd(snippetsCommand(), [
      'snippets',
      'render',
      'snip-1',
      '--var',
      'env=prod',
      '--var',
      'url=https://a.com?x=1',
    ]);

    expect(mockedPost).toHaveBeenCalledWith('/prompt-snippets/snip-1/render', {
      values: {
        env: 'prod',
        url: 'https://a.com?x=1',
      },
    });
    expect(stdout.join('')).toBe('Inspect https://a.com?x=1 in prod\n');
    expect(stderr.join('')).toContain('Missing required variable(s): ticket');
  });

  it('render rejects malformed --var without "="', async () => {
    await expect(
      runCmd(snippetsCommand(), ['snippets', 'render', 'snip-1', '--var', 'badvar']),
    ).rejects.toBeInstanceOf(CommanderError);
    expect(mockedPost).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 6. acf mcp
// ---------------------------------------------------------------------------
describe('acf mcp', () => {
  it('probe <serverId> calls POST /mcp-servers/:id/probe', async () => {
    mockedPost.mockResolvedValueOnce({
      id: 'srv-1',
      name: 'jira-mcp',
      ok: true,
      status: 'connected',
      latencyMs: 42,
      toolCount: 8,
    });
    const logs = captureConsoleLog();

    await runCmd(mcpCommand(), ['mcp', 'probe', 'srv-1']);

    expect(mockedPost).toHaveBeenCalledWith('/mcp-servers/srv-1/probe');
    expect(lastSpinner().succeed).toHaveBeenCalledWith(
      expect.stringContaining('jira-mcp'),
    );
    expect(logs.join('\n')).toContain('42ms');
    expect(process.exitCode).toBeUndefined();
  });

  it('probe (no serverId) calls POST /mcp-servers/probe-all and flags failures with exitCode=1', async () => {
    mockedPost.mockResolvedValueOnce({
      results: [
        { id: 'srv-1', name: 'jira-mcp', ok: true, status: 'connected', latencyMs: 31, toolCount: 8 },
        { id: 'srv-2', name: 'erp-mcp', ok: false, status: 'error', latencyMs: 5000, error: 'ETIMEDOUT' },
      ],
    });
    const logs = captureConsoleLog();

    await runCmd(mcpCommand(), ['mcp', 'probe']);

    expect(mockedPost).toHaveBeenCalledWith('/mcp-servers/probe-all');
    const out = logs.join('\n');
    expect(out).toContain('jira-mcp');
    expect(out).toContain('erp-mcp');
    expect(out).toContain('1 failed');
    expect(process.exitCode).toBe(1);
  });

  it('tools calls GET /mcp-servers/tools/search with strict McpToolSearchQueryDto params', async () => {
    mockedGet.mockResolvedValueOnce({
      items: [
        {
          serverId: 'srv-1',
          serverName: 'jira-mcp',
          name: 'jira_create_issue',
          description: 'Create a Jira issue',
        },
      ],
      total: 1,
    });
    const logs = captureConsoleLog();

    await runCmd(mcpCommand(), [
      'mcp',
      'tools',
      '-q',
      'jira',
      '--server',
      'srv-1',
      '--limit',
      '25',
      '--read-only',
    ]);

    expect(mockedGet).toHaveBeenCalledWith('/mcp-servers/tools/search', {
      q: 'jira',
      serverId: 'srv-1',
      limit: 25,
      readOnlyOnly: true,
    });
    expect(logs.join('\n')).toContain('jira_create_issue');
  });

  it('tools rejects removed --page and out-of-range --limit at parse stage', async () => {
    await expect(
      runCmd(mcpCommand(), ['mcp', 'tools', '--page', '1']),
    ).rejects.toBeInstanceOf(CommanderError);
    await expect(
      runCmd(mcpCommand(), ['mcp', 'tools', '--limit', '101']),
    ).rejects.toBeInstanceOf(CommanderError);
    expect(mockedGet).not.toHaveBeenCalled();
  });

  it('oauth-status, oauth-start, and oauth-revoke call /mcp-clients/:id/oauth/* with encoded id', async () => {
    mockedGet.mockResolvedValueOnce({
      serverId: 'srv/1',
      serverName: 'github-mcp',
      configured: true,
      authorized: true,
      authRequired: false,
      tokenExpiresAt: '2026-12-27T00:00:00.000Z',
      tokenExpired: false,
      scopes: ['repo:read'],
      fingerprintValid: true,
      hasRefreshToken: true,
      lastRefreshedAt: '2026-12-26T20:00:00.000Z',
      revocationSupported: true,
    });
    const statusLogs = captureConsoleLog();
    await runCmd(mcpCommand(), ['mcp', 'oauth-status', 'srv/1']);
    expect(mockedGet).toHaveBeenCalledWith('/mcp-clients/srv%2F1/oauth/status');
    expect(statusLogs.join('\n')).toContain('github-mcp');
    expect(statusLogs.join('\n')).toContain('authorized');

    mockedPost.mockResolvedValueOnce({
      authorizationUrl: 'https://auth.example.com/authorize?state=st-1',
      state: 'st-1',
      expiresAt: '2026-12-26T21:00:00.000Z',
      redirectUri: 'https://acf.example.com/api/mcp-clients/oauth/callback',
    });
    const startLogs = captureConsoleLog();
    await runCmd(mcpCommand(), [
      'mcp',
      'oauth-start',
      'srv/1',
      '--scopes',
      'repo:read,issues:write',
      '--json',
    ]);
    expect(mockedPost).toHaveBeenCalledWith('/mcp-clients/srv%2F1/oauth/start', {
      scopes: ['repo:read', 'issues:write'],
    });
    expect(JSON.parse(startLogs[0]!)).toMatchObject({ state: 'st-1' });

    // oauth-revoke requires confirmation in non-interactive mode (exit 2 without --yes)
    await expect(
      runCmd(mcpCommand(), ['mcp', 'oauth-revoke', 'srv/1']),
    ).rejects.toThrow('process.exit(2)');
    expect(mockedPost).not.toHaveBeenCalledWith('/mcp-clients/srv%2F1/oauth/revoke');

    mockedPost.mockResolvedValueOnce({
      ok: true,
      serverId: 'srv/1',
      revoked: true,
      remoteRevoked: true,
      authRequired: true,
    });
    const revokeLogs = captureConsoleLog();
    await runCmd(mcpCommand(), ['mcp', 'oauth-revoke', 'srv/1', '--yes', '--json']);
    expect(mockedPost).toHaveBeenCalledWith('/mcp-clients/srv%2F1/oauth/revoke');
    expect(JSON.parse(revokeLogs[0]!)).toMatchObject({ ok: true, revoked: true });
  });

  it('BUG-PLAT-13: redacts url, error, and lastError on single & batch probe (human & --json)', async () => {
    const rawItem = {
      id: 'srv-sec', name: 'secret-mcp', ok: false, status: 'error', latencyMs: 50,
      url: 'https://bot:pw123@mcp.internal:8080/sse?k=acf_9988776655',
      error: '401 Bearer RAW_MCP_TOK from https://u:p@mcp.internal',
      lastError: 'key acf_deadbeef1234 rejected',
    };

    mockedPost.mockResolvedValueOnce(rawItem);
    const jsonLogs = captureConsoleLog();
    await runCmd(mcpCommand(), ['mcp', 'probe', 'srv-sec', '--json']);
    const single = JSON.parse(jsonLogs[0]!);
    expect(single.url).toBe('https://[redacted]@mcp.internal:8080/sse?k=[redacted]');
    expect(single.error).toBe('401 Bearer [redacted] from https://[redacted]@mcp.internal');
    expect(single.lastError).toBe('key [redacted] rejected');
    expect(rawItem.url).toContain('pw123');

    mockedPost.mockResolvedValueOnce(rawItem);
    const singleHuman = captureConsoleLog();
    await runCmd(mcpCommand(), ['mcp', 'probe', 'srv-sec']);
    mockedPost.mockResolvedValueOnce({ results: [rawItem] });
    const batchJson = captureConsoleLog();
    await runCmd(mcpCommand(), ['mcp', 'probe', '--json']);
    mockedPost.mockResolvedValueOnce({ results: [rawItem] });
    const batchHuman = captureConsoleLog();
    await runCmd(mcpCommand(), ['mcp', 'probe']);

    for (const out of [singleHuman.join('\n'), batchJson.join('\n'), batchHuman.join('\n')]) {
      expect(out).not.toContain('pw123');
      expect(out).not.toContain('RAW_MCP_TOK');
      expect(out).not.toContain('acf_9988776655');
      expect(out).not.toContain('acf_deadbeef1234');
    }
  });
});

// ---------------------------------------------------------------------------
// 7. acf evidence
// ---------------------------------------------------------------------------
describe('acf evidence', () => {
  const samplePack = {
    id: 'pack-1',
    title: 'Q4 Audit Pack',
    scopeType: 'employee',
    scopeId: '00000000-0000-0000-0000-000000000001',
    periodStart: '2026-10-01T00:00:00.000Z',
    periodEnd: '2026-12-31T23:59:59.000Z',
    status: 'ready',
    sha256: 'a'.repeat(64),
    sizeBytes: 4096,
    summaryCounts: { sessions: 5, deliverables: 3, approvals: 2, auditEvents: 14 },
    retentionUntil: null,
    sealedAt: null,
    sealedBy: null,
    createdBy: 'admin',
    createdAt: '2026-12-26T18:00:00.000Z',
  };

  it('list calls GET /evidence-packs with mapped query params', async () => {
    mockedGet.mockResolvedValueOnce({
      items: [samplePack],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    const logs = captureConsoleLog();

    await runCmd(evidenceCommand(), [
      'evidence',
      'list',
      '--scope',
      'employee',
      '--status',
      'ready',
      '-q',
      'Q4',
    ]);

    expect(mockedGet).toHaveBeenCalledWith('/evidence-packs', {
      scopeType: 'employee',
      scopeId: undefined,
      status: 'ready',
      keyword: 'Q4',
      page: 1,
      pageSize: 20,
    });
    const out = logs.join('\n');
    expect(out).toContain('Q4 Audit Pack');
    expect(out).toContain('S:5 D:3 A:2 E:14');
  });

  it('create posts to /evidence-packs with mapped DTO fields', async () => {
    mockedPost.mockResolvedValueOnce(samplePack);
    captureConsoleLog();

    await runCmd(evidenceCommand(), [
      'evidence',
      'create',
      '--scope',
      'employee',
      '--scope-id',
      '00000000-0000-0000-0000-000000000001',
      '--title',
      'Q4 Audit Pack',
      '--from',
      '2026-10-01T00:00:00.000Z',
      '--to',
      '2026-12-31T23:59:59.000Z',
      '--retention-days',
      '365',
    ]);

    expect(mockedPost).toHaveBeenCalledWith('/evidence-packs', {
      title: 'Q4 Audit Pack',
      scopeType: 'employee',
      scopeId: '00000000-0000-0000-0000-000000000001',
      periodStart: '2026-10-01T00:00:00.000Z',
      periodEnd: '2026-12-31T23:59:59.000Z',
      retentionDays: 365,
    });
    expect(lastSpinner().succeed).toHaveBeenCalledWith(
      expect.stringContaining('pack-1'),
    );
  });

  it('create rejects --to earlier than --from with exit code 2', async () => {
    await expect(
      runCmd(evidenceCommand(), [
        'evidence',
        'create',
        '--scope',
        'project',
        '--scope-id',
        '00000000-0000-0000-0000-000000000002',
        '--title',
        'Bad Range',
        '--from',
        '2026-12-31T00:00:00.000Z',
        '--to',
        '2026-10-01T00:00:00.000Z',
      ]),
    ).rejects.toThrow('process.exit(2)');
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('verify calls GET /evidence-packs/:id/verify and exits 0 when verified=true', async () => {
    mockedGet.mockResolvedValueOnce({
      id: 'pack-1',
      verified: true,
      expectedSha256: 'a'.repeat(64),
      actualSha256: 'a'.repeat(64),
      sha256Match: true,
      sizeMatch: true,
      expectedSizeBytes: 4096,
      actualSizeBytes: 4096,
      status: 'sealed',
      verifiedAt: '2026-12-26T18:20:00.000Z',
    });
    captureConsoleLog();

    await runCmd(evidenceCommand(), ['evidence', 'verify', 'pack-1']);

    expect(mockedGet).toHaveBeenCalledWith('/evidence-packs/pack-1/verify');
    expect(lastSpinner().succeed).toHaveBeenCalledWith(
      expect.stringContaining('VERIFIED'),
    );
    expect(process.exitCode).toBeUndefined();
  });

  it('verify sets exitCode=1 when verified=false (including --json)', async () => {
    const failedVerify = {
      id: 'pack-1',
      verified: false,
      expectedSha256: 'a'.repeat(64),
      actualSha256: 'b'.repeat(64),
      sha256Match: false,
      sizeMatch: true,
      expectedSizeBytes: 4096,
      actualSizeBytes: 4096,
      status: 'sealed',
      verifiedAt: '2026-12-26T18:20:00.000Z',
    };
    mockedGet.mockResolvedValueOnce(failedVerify);
    const logs = captureConsoleLog();

    await runCmd(evidenceCommand(), ['evidence', 'verify', 'pack-1', '--json']);

    expect(JSON.parse(logs[0]!)).toEqual(failedVerify);
    expect(process.exitCode).toBe(1);
  });
});
