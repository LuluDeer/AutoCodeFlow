// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 958 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 48 · CLI-3: Enterprise Productivity Commands
 *
 * Covers:
 *   1. acf briefing [--hours 24] [--markdown] [--lang zh|en] [--json]
 *   2. acf exec-diff <baseId> <targetId> | --last-success <taskId> <executionId> [--json]
 *   3. acf arena <prompt> --models <m1,m2[,m3]> [--temperature 0.3] [--max-tokens 1024] [--json]
 *   4. acf session-share create <sessionId> | list <sessionId> | revoke <shareId> [--json]
 *   5. acf employee-preflight <employeeId> [--version <id>] [--project <id>] [--strict] [--json]
 *   6. Real command tree wiring (VERSION-HIJACK guard) & VALUE_TAKING_OPTIONS guard
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { Command, CommanderError } from 'commander';

const { oraInstances, classifyState } = vi.hoisted(() => ({
  oraInstances: [] as Array<{
    start: Mock;
    succeed: Mock;
    warn: Mock;
    fail: Mock;
    stop: Mock;
    text: string;
  }>,
  classifyState: { value: 'unknown' as 'auth' | 'network' | 'server' | 'unknown' },
}));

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
  classifyApiError: () => classifyState.value,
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

import { ANALYZE_TIMEOUT_MS, del, get, post } from '../client.js';
import { program } from '../index.js';
import {
  arenaCommand,
  briefingCommand,
  employeePreflightCommand,
  execDiffCommand,
  parseBriefingLang,
  parseModelRefsCsv,
  parseSampleInputsJson,
  parseTemperatureOption,
  preflightExitCode,
  sessionShareCommand,
  type ArenaCompareResponse,
  type CompareLastSuccessResponse,
  type CreateSessionShareResponse,
  type EmployeePreflightResponse,
  type ExecutionDiffResponse,
  type OpsBriefingSummary,
  type RevokeSessionShareResponse,
  type SessionShareListResponse,
} from '../commands/wave48-ops.js';
import { isJsonInvocation } from '../ui.js';

const mockedGet = vi.mocked(get);
const mockedPost = vi.mocked(post);
const mockedDel = vi.mocked(del);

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
  const root = new Command('acf');
  root.addCommand(cmd);
  applySilentOverride(root);
  await root.parseAsync(['node', 'acf', ...argv], { from: 'node' });
}

function captureConsoleLog(): string[] {
  const lines: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    lines.push(args.map((a) => String(a)).join(' '));
  });
  return lines;
}

function captureStdoutWrite(): string[] {
  const chunks: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
    chunks.push(String(chunk));
    return true;
  }) as never);
  return chunks;
}

let savedExitCode: string | number | null | undefined;
let savedArgv: string[];

beforeEach(() => {
  vi.clearAllMocks();
  oraInstances.length = 0;
  classifyState.value = 'unknown';
  savedExitCode = process.exitCode;
  savedArgv = [...process.argv];
  process.exitCode = undefined;
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  process.exitCode = savedExitCode;
  process.argv = savedArgv;
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// 1. acf briefing
// ---------------------------------------------------------------------------
describe('acf briefing', () => {
  const sampleSummary: OpsBriefingSummary = {
    generatedAt: '2026-12-26T18:00:00.000Z',
    windowHours: 24,
    healthScore: 86,
    healthLevel: 'attention',
    executions: {
      total: 120,
      succeeded: 112,
      failed: 6,
      running: 2,
      passRatePct: 94.9,
      topFailingTasks: [
        {
          taskId: 'task-111',
          taskName: 'nightly-billing-sync',
          failCount: 4,
          lastError: 'Upstream auth failed with Bearer secret-token-999',
        },
      ],
    },
    approvals: {
      pendingCount: 3,
      oldestPendingMinutes: 42,
    },
    sessions: {
      totalInWindow: 18,
      runningCount: 2,
      waitingApprovalCount: 3,
      failedCount: 1,
    },
    integrations: {
      unhealthyMcpCount: 1,
      failingSubscriptionsCount: 1,
      deadLetterCount: 5,
      expiringCredentialsCount: 2,
    },
    actionItems: [
      {
        severity: 'medium',
        category: 'credentials',
        titleZh: '2 项外部凭据即将到期',
        titleEn: '2 external credentials expiring soon',
        route: '/my-credentials',
        count: 2,
      },
      {
        severity: 'critical',
        category: 'approvals',
        titleZh: '3 条待审批单最长已等待 42 分钟',
        titleEn: '3 pending approvals waiting up to 42m',
        detailZh: '请及时前往收件箱处理',
        detailEn: 'Review pending approvals in Inbox',
        route: '/inbox',
        count: 3,
      },
    ],
    degradedSections: ['integrations'],
  };

  it('fetches 24h summary, sorts action items by severity, and redacts credentials in error previews', async () => {
    mockedGet.mockResolvedValueOnce(sampleSummary);
    const logs = captureConsoleLog();

    await runCmd(briefingCommand(), ['briefing']);

    expect(mockedGet).toHaveBeenCalledWith('/ops-briefing/summary', { windowHours: 24 });
    const out = logs.join('\n');
    expect(out).toContain('86/100 (attention)');
    expect(out).toContain('94.9%');
    expect(out).toContain('pending=3');
    expect(out).toContain('nightly-billing-sync');
    expect(out).toContain('Degraded sections: integrations');
    // Bearer token must be redacted
    expect(out).not.toContain('secret-token-999');
    expect(out).toContain('[redacted]');
    // critical action item must be printed before medium action item
    expect(out.indexOf('[CRITICAL]')).toBeLessThan(out.indexOf('[MEDIUM]'));
  });

  it('respects --hours and --lang en for summary output', async () => {
    mockedGet.mockResolvedValueOnce({ ...sampleSummary, windowHours: 72 });
    const logs = captureConsoleLog();

    await runCmd(briefingCommand(), ['briefing', '--hours', '72', '--lang', 'en']);

    expect(mockedGet).toHaveBeenCalledWith('/ops-briefing/summary', { windowHours: 72 });
    const out = logs.join('\n');
    expect(out).toContain('3 pending approvals waiting up to 42m');
    expect(out).toContain('Review pending approvals in Inbox');
  });

  it('emits raw JSON summary with --json', async () => {
    mockedGet.mockResolvedValueOnce(sampleSummary);
    const logs = captureConsoleLog();

    await runCmd(briefingCommand(), ['briefing', '--hours', '48', '--json']);

    expect(mockedGet).toHaveBeenCalledWith('/ops-briefing/summary', { windowHours: 48 });
    expect(JSON.parse(logs.join('\n'))).toEqual(sampleSummary);
  });

  it('writes clean pipe-friendly Markdown directly to stdout with --markdown', async () => {
    mockedGet.mockResolvedValueOnce({
      markdown: '# Enterprise Ops Briefing\n\n- Health Score: 92/100',
      generatedAt: '2026-12-26T18:00:00.000Z',
      healthScore: 92,
      windowHours: 24,
      lang: 'en',
      filename: 'ops-briefing-2026-12-26-24h-en.md',
    });
    const logs = captureConsoleLog();
    const stdout = captureStdoutWrite();

    await runCmd(briefingCommand(), ['briefing', '--markdown', '--lang', 'en']);

    expect(mockedGet).toHaveBeenCalledWith('/ops-briefing/markdown', {
      windowHours: 24,
      lang: 'en',
    });
    expect(logs).toEqual([]);
    expect(stdout.join('')).toBe('# Enterprise Ops Briefing\n\n- Health Score: 92/100\n');
  });

  it('emits raw JSON envelope with --markdown --json', async () => {
    const mdPayload = {
      markdown: '# 简报',
      generatedAt: '2026-12-26T18:00:00.000Z',
      healthScore: 95,
      windowHours: 12,
      lang: 'zh',
      filename: 'ops-briefing-12h-zh.md',
    };
    mockedGet.mockResolvedValueOnce(mdPayload);
    const logs = captureConsoleLog();

    await runCmd(briefingCommand(), ['briefing', '--hours', '12', '--markdown', '--json']);

    expect(mockedGet).toHaveBeenCalledWith('/ops-briefing/markdown', {
      windowHours: 12,
      lang: 'zh',
    });
    expect(JSON.parse(logs.join('\n'))).toEqual(mdPayload);
  });

  it.each([
    ['--hours', '0'],
    ['--hours', '169'],
    ['--hours', 'abc'],
    ['--lang', 'jp'],
  ])('rejects invalid %s %s at parse stage', async (flag, value) => {
    await expect(runCmd(briefingCommand(), ['briefing', flag, value])).rejects.toBeInstanceOf(
      CommanderError,
    );
    expect(mockedGet).not.toHaveBeenCalled();
  });

  it('maps auth error to exit code 3 via emitError', async () => {
    classifyState.value = 'auth';
    mockedGet.mockRejectedValueOnce(new Error('Unauthorized'));

    await expect(runCmd(briefingCommand(), ['briefing'])).rejects.toThrow(/process\.exit\(3\)/);
  });
});

// ---------------------------------------------------------------------------
// 2. acf exec-diff
// ---------------------------------------------------------------------------
describe('acf exec-diff', () => {
  const sampleDiff: ExecutionDiffResponse = {
    base: {
      id: 'exec-base-1',
      taskId: 'task-1',
      taskName: 'invoice-export',
      status: 'success',
      exitCode: 0,
      durationMs: 2000,
      executorId: 'ex-1',
      executorAddress: 'node-a:3001',
      triggerType: 'cron',
      taskVersion: 'v1',
      failureReason: null,
      startedAt: '2026-12-26T01:00:00.000Z',
      finishedAt: '2026-12-26T01:00:02.000Z',
      createdAt: '2026-12-26T01:00:00.000Z',
      errorMessage: null,
    },
    target: {
      id: 'exec-target-2',
      taskId: 'task-1',
      taskName: 'invoice-export',
      status: 'failed',
      exitCode: 137,
      durationMs: 5500,
      executorId: 'ex-2',
      executorAddress: 'node-b:3001',
      triggerType: 'cron',
      taskVersion: 'v2',
      failureReason: 'oom_killed',
      startedAt: '2026-12-26T02:00:00.000Z',
      finishedAt: '2026-12-26T02:00:05.500Z',
      createdAt: '2026-12-26T02:00:00.000Z',
      errorMessage: 'Process killed (OOM)',
    },
    deltas: {
      durationDeltaMs: 3500,
      durationDeltaPct: 175.0,
      durationRatio: 2.75,
      statusChanged: true,
      exitCodeChanged: true,
      executorChanged: true,
      taskVersionChanged: true,
      sameTask: true,
    },
    paramDiffs: [
      {
        path: 'BATCH_SIZE',
        kind: 'changed',
        baseValue: 100,
        targetValue: 10000,
        redacted: false,
      },
      {
        path: 'env.API_SECRET',
        kind: 'changed',
        baseValue: '[REDACTED]',
        targetValue: '[REDACTED]',
        redacted: true,
      },
    ],
    logDiff: {
      normalized: true,
      maxLinesApplied: 1500,
      baseTotalLines: 12,
      targetTotalLines: 14,
      baseTruncated: false,
      targetTruncated: false,
      baseLogsPurged: false,
      targetLogsPurged: false,
      addedLines: 2,
      removedLines: 1,
      unchangedCount: 11,
      firstDivergence: {
        baseLineNumber: 10,
        targetLineNumber: 10,
        baseLine: 'Processed 100 rows cleanly',
        targetLine: 'FATAL ERROR: JavaScript heap out of memory',
        contextBefore: [],
        divergedLines: [],
        contextAfter: [],
      },
      hunks: [
        {
          header: '@@ -9,3 +9,4 @@',
          baseStart: 9,
          baseCount: 3,
          targetStart: 9,
          targetCount: 4,
          lines: [
            { type: 'context', baseLineNumber: 9, targetLineNumber: 9, content: 'Loading batch...' },
            { type: 'remove', baseLineNumber: 10, targetLineNumber: null, content: 'Processed 100 rows cleanly' },
            {
              type: 'add',
              baseLineNumber: null,
              targetLineNumber: 10,
              content: 'FATAL ERROR: JavaScript heap out of memory (Authorization: Bearer leak-xyz)',
            },
          ],
        },
      ],
    },
    summaryBullets: [
      {
        code: 'STATUS_REGRESSION',
        category: 'status',
        severity: 'critical',
        zh: '执行状态从 success 退化为 failed（退出码 0 -> 137）',
        en: 'Status regressed from success to failed (exit code 0 -> 137)',
      },
      {
        code: 'NEW_ERROR_KEYWORD_OOM',
        category: 'error_keyword',
        severity: 'warning',
        zh: '目标日志新增 OOM 关键字',
        en: 'Target logs contain new OOM keyword',
      },
    ],
  };

  it('compares baseId and targetId and prints deltas, clues, param diffs, and redacted log hunks', async () => {
    mockedGet.mockResolvedValueOnce(sampleDiff);
    const logs = captureConsoleLog();

    await runCmd(execDiffCommand(), ['exec-diff', 'exec-base-1', 'exec-target-2']);

    expect(mockedGet).toHaveBeenCalledWith('/tasks/executions/compare', {
      baseId: 'exec-base-1',
      targetId: 'exec-target-2',
    });
    const out = logs.join('\n');
    expect(out).toContain('exec-base-1');
    expect(out).toContain('exec-target-2');
    expect(out).toContain('+3500ms (+175.0%, 2.75x)');
    expect(out).toContain('STATUS_REGRESSION');
    expect(out).toContain('BATCH_SIZE');
    expect(out).toContain('[REDACTED]');
    expect(out).toContain('First divergence: base L10 / target L10');
    expect(out).toContain('@@ -9,3 +9,4 @@');
    expect(out).toContain('- Processed 100 rows cleanly');
    expect(out).toContain('+ FATAL ERROR: JavaScript heap out of memory');
    expect(out).not.toContain('leak-xyz');
    expect(out).toContain('[redacted]');
  });

  it('passes diff tuning options (--max-lines, --context, --no-normalize) and English clues', async () => {
    mockedGet.mockResolvedValueOnce(sampleDiff);
    const logs = captureConsoleLog();

    await runCmd(execDiffCommand(), [
      'exec-diff',
      'exec-base-1',
      'exec-target-2',
      '--max-lines',
      '500',
      '--context',
      '5',
      '--no-normalize',
      '--lang',
      'en',
    ]);

    expect(mockedGet).toHaveBeenCalledWith('/tasks/executions/compare', {
      baseId: 'exec-base-1',
      targetId: 'exec-target-2',
      maxLogLines: 500,
      contextLines: 5,
      normalizeLogs: 'false',
    });
    expect(logs.join('\n')).toContain('Status regressed from success to failed');
  });

  it('calls compare-last-success endpoint when --last-success is passed', async () => {
    const resp: CompareLastSuccessResponse = {
      hasBaseline: true,
      ...sampleDiff,
    };
    mockedGet.mockResolvedValueOnce(resp);
    const logs = captureConsoleLog();

    await runCmd(execDiffCommand(), [
      'exec-diff',
      '--last-success',
      'task-1',
      'exec-target-2',
    ]);

    expect(mockedGet).toHaveBeenCalledWith(
      '/tasks/task-1/executions/exec-target-2/compare-last-success',
      {},
    );
    expect(logs.join('\n')).toContain('STATUS_REGRESSION');
  });

  it('handles --last-success gracefully when no baseline exists (hasBaseline=false)', async () => {
    const resp: CompareLastSuccessResponse = {
      hasBaseline: false,
      target: sampleDiff.target,
      message: '该任务此前尚无历史成功执行记录',
      messageEn: 'No prior successful execution baseline found for this task',
    };
    mockedGet.mockResolvedValueOnce(resp);
    const logs = captureConsoleLog();

    await runCmd(execDiffCommand(), [
      'exec-diff',
      '--last-success',
      'task-1',
      'exec-target-2',
      '--lang',
      'en',
    ]);

    const out = logs.join('\n');
    expect(out).toContain('No prior successful execution baseline found for this task');
    expect(out).toContain('exec-target-2');
  });

  it('emits raw JSON diff report with --json', async () => {
    mockedGet.mockResolvedValueOnce(sampleDiff);
    const logs = captureConsoleLog();

    await runCmd(execDiffCommand(), ['exec-diff', 'exec-base-1', 'exec-target-2', '--json']);

    expect(JSON.parse(logs.join('\n'))).toEqual(sampleDiff);
  });

  it('rejects out-of-range --max-lines and --context at parse layer', async () => {
    await expect(
      runCmd(execDiffCommand(), ['exec-diff', 'b1', 't1', '--max-lines', '10']),
    ).rejects.toBeInstanceOf(CommanderError);
    await expect(
      runCmd(execDiffCommand(), ['exec-diff', 'b1', 't1', '--context', '25']),
    ).rejects.toBeInstanceOf(CommanderError);
    expect(mockedGet).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 3. acf arena
// ---------------------------------------------------------------------------
describe('acf arena', () => {
  const sampleArena: ArenaCompareResponse = {
    results: [
      {
        modelRef: 'fast',
        resolvedProvider: 'openai',
        resolvedModel: 'gpt-4o-mini',
        status: 'ok',
        content: 'Use range partitioning by month for 500M log rows.',
        latencyMs: 920,
        ttftMs: 210,
        promptTokens: 120,
        completionTokens: 85,
        estimatedCostMicroUsd: 180,
        finishReason: 'stop',
      },
      {
        modelRef: 'balanced',
        resolvedProvider: 'anthropic',
        resolvedModel: 'claude-sonnet',
        status: 'ok',
        content: 'Native PostgreSQL declarative partitioning beats sharding at 500M rows.',
        latencyMs: 1850,
        ttftMs: 420,
        promptTokens: 120,
        completionTokens: 140,
        estimatedCostMicroUsd: 1240,
        finishReason: 'stop',
      },
      {
        modelRef: 'reasoning',
        status: 'error',
        content: '',
        errorMessage: 'Model timeout after 60000ms',
        latencyMs: 60000,
      },
    ],
    summary: {
      fastestModelRef: 'fast',
      cheapestModelRef: 'fast',
      succeededCount: 2,
      failedCount: 1,
      totalWallMs: 60010,
      sideEffects: {
        toolsDisabled: true,
        sessionMutated: false,
      },
    },
  };

  it('POSTs prompt & deduplicated modelRefs with ANALYZE_TIMEOUT_MS and prints benchmarks + responses', async () => {
    mockedPost.mockResolvedValueOnce(sampleArena);
    const logs = captureConsoleLog();

    await runCmd(arenaCommand(), [
      'arena',
      'Compare Postgres partitioning vs sharding',
      '--models',
      'fast, balanced, reasoning, fast',
      '--temperature',
      '0.3',
      '--max-tokens',
      '1024',
    ]);

    expect(mockedPost).toHaveBeenCalledWith(
      '/agent/arena/compare',
      {
        prompt: 'Compare Postgres partitioning vs sharding',
        modelRefs: ['fast', 'balanced', 'reasoning'],
        temperature: 0.3,
        maxTokens: 1024,
      },
      ANALYZE_TIMEOUT_MS,
    );
    const out = logs.join('\n');
    expect(out).toContain('Fastest: fast');
    expect(out).toContain('Cheapest: fast');
    expect(out).toContain('openai/gpt-4o-mini');
    expect(out).toContain('Use range partitioning by month for 500M log rows.');
    expect(out).toContain('Error: Model timeout after 60000ms');
  });

  it('forwards --system-prompt and --session and emits raw JSON with --json', async () => {
    mockedPost.mockResolvedValueOnce(sampleArena);
    const logs = captureConsoleLog();

    await runCmd(arenaCommand(), [
      'arena',
      'Summarize outage',
      '--models',
      'fast,balanced',
      '--system-prompt',
      'Be concise.',
      '--session',
      '11111111-2222-4333-8444-555555555555',
      '--json',
    ]);

    expect(mockedPost).toHaveBeenCalledWith(
      '/agent/arena/compare',
      {
        prompt: 'Summarize outage',
        modelRefs: ['fast', 'balanced'],
        systemPrompt: 'Be concise.',
        sessionId: '11111111-2222-4333-8444-555555555555',
      },
      ANALYZE_TIMEOUT_MS,
    );
    expect(JSON.parse(logs.join('\n'))).toEqual(sampleArena);
  });

  it.each([
    ['too few models', ['arena', 'hi', '--models', 'fast']],
    ['duplicate collapsing to 1', ['arena', 'hi', '--models', 'fast,fast']],
    ['too many models', ['arena', 'hi', '--models', 'a,b,c,d,e']],
    ['temperature > 2', ['arena', 'hi', '--models', 'a,b', '--temperature', '2.5']],
    ['temperature negative', ['arena', 'hi', '--models', 'a,b', '--temperature', '-0.1']],
    ['max-tokens 0', ['arena', 'hi', '--models', 'a,b', '--max-tokens', '0']],
    ['max-tokens > 8192', ['arena', 'hi', '--models', 'a,b', '--max-tokens', '9000']],
  ])('rejects invalid arena input (%s) at parse stage', async (_label, argv) => {
    await expect(runCmd(arenaCommand(), argv)).rejects.toBeInstanceOf(CommanderError);
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('rejects blank prompt with exit code 2', async () => {
    await expect(
      runCmd(arenaCommand(), ['arena', '   ', '--models', 'fast,balanced']),
    ).rejects.toThrow(/process\.exit\(2\)/);
    expect(mockedPost).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 4. acf session-share create | list | revoke
// ---------------------------------------------------------------------------
describe('acf session-share', () => {
  const sampleCreate: CreateSessionShareResponse = {
    share: {
      id: 'share-uuid-1',
      sessionId: 'sess-uuid-1',
      tokenPrefix: 'acfsh_a1b2c3',
      createdBy: 42,
      title: 'Incident Handover',
      note: 'Sanitized postmortem snapshot',
      visibility: 'private_link',
      status: 'active',
      snapshotSha256: 'deadbeef1234567890',
      expiresAt: '2026-12-27T18:00:00.000Z',
      revokedAt: null,
      viewCount: 0,
      lastViewedAt: null,
      createdAt: '2026-12-26T18:00:00.000Z',
    },
    shareToken: 'acfsh_a1b2c3d4e5f600001111222233334444',
    sharePath: '/shared-sessions/acfsh_a1b2c3d4e5f600001111222233334444',
    snapshotSha256: 'deadbeef1234567890',
  };

  it('create: POSTs /agent/sessions/:sessionId/shares and warns plaintext token is shown ONCE', async () => {
    mockedPost.mockResolvedValueOnce(sampleCreate);
    const logs = captureConsoleLog();

    await runCmd(sessionShareCommand(), [
      'session-share',
      'create',
      'sess-uuid-1',
      '--expires-hours',
      '24',
      '--note',
      'Sanitized postmortem snapshot',
      '--title',
      'Incident Handover',
      '--include-tool-outputs',
      '--visibility',
      'private_link',
    ]);

    expect(mockedPost).toHaveBeenCalledWith('/agent/sessions/sess-uuid-1/shares', {
      expiresInHours: 24,
      note: 'Sanitized postmortem snapshot',
      title: 'Incident Handover',
      includeToolOutputs: true,
      visibility: 'private_link',
    });
    const out = logs.join('\n');
    expect(out).toContain('ONLY ONCE');
    expect(out).toContain('acfsh_a1b2c3d4e5f600001111222233334444');
    expect(out).toContain('deadbeef1234567890');
  });

  it('create --json emits raw JSON payload including shareToken', async () => {
    mockedPost.mockResolvedValueOnce(sampleCreate);
    const logs = captureConsoleLog();

    await runCmd(sessionShareCommand(), ['session-share', 'create', 'sess-uuid-1', '--json']);

    expect(mockedPost).toHaveBeenCalledWith('/agent/sessions/sess-uuid-1/shares', {});
    expect(JSON.parse(logs.join('\n'))).toEqual(sampleCreate);
  });

  it('create rejects out-of-range --expires-hours and invalid --visibility', async () => {
    await expect(
      runCmd(sessionShareCommand(), ['session-share', 'create', 's1', '--expires-hours', '0']),
    ).rejects.toBeInstanceOf(CommanderError);
    await expect(
      runCmd(sessionShareCommand(), ['session-share', 'create', 's1', '--expires-hours', '721']),
    ).rejects.toBeInstanceOf(CommanderError);
    await expect(
      runCmd(sessionShareCommand(), ['session-share', 'create', 's1', '--visibility', 'public']),
    ).rejects.toBeInstanceOf(CommanderError);
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('list: GETs /agent/sessions/:sessionId/shares and renders table or empty notice', async () => {
    const listResp: SessionShareListResponse = {
      sessionId: 'sess-uuid-1',
      items: [sampleCreate.share],
      total: 1,
    };
    mockedGet.mockResolvedValueOnce(listResp);
    const logs = captureConsoleLog();

    await runCmd(sessionShareCommand(), ['session-share', 'list', 'sess-uuid-1']);

    expect(mockedGet).toHaveBeenCalledWith('/agent/sessions/sess-uuid-1/shares');
    const out = logs.join('\n');
    expect(out).toContain('share-uuid-1');
    expect(out).toContain('acfsh_a1b2c3');
    expect(out).toContain('Total: 1');

    // Empty state
    mockedGet.mockResolvedValueOnce({ sessionId: 'sess-uuid-2', items: [], total: 0 });
    const emptyLogs = captureConsoleLog();
    await runCmd(sessionShareCommand(), ['session-share', 'list', 'sess-uuid-2']);
    expect(emptyLogs.join('\n')).toContain('No share links found');
  });

  it('list --json emits raw JSON', async () => {
    const listResp: SessionShareListResponse = {
      sessionId: 'sess-uuid-1',
      items: [sampleCreate.share],
      total: 1,
    };
    mockedGet.mockResolvedValueOnce(listResp);
    const logs = captureConsoleLog();

    await runCmd(sessionShareCommand(), ['session-share', 'list', 'sess-uuid-1', '--json']);

    expect(JSON.parse(logs.join('\n'))).toEqual(listResp);
  });

  it('revoke: DELETEs /agent/sessions/shares/:shareId and handles active & idempotent cases', async () => {
    const revoked: RevokeSessionShareResponse = {
      id: 'share-uuid-1',
      sessionId: 'sess-uuid-1',
      status: 'revoked',
      revokedAt: '2026-12-26T19:00:00.000Z',
      alreadyRevoked: false,
    };
    mockedDel.mockResolvedValueOnce(revoked);
    const logs = captureConsoleLog();

    await runCmd(sessionShareCommand(), ['session-share', 'revoke', 'share-uuid-1']);

    expect(mockedDel).toHaveBeenCalledWith('/agent/sessions/shares/share-uuid-1');
    expect(logs.join('\n')).toContain('Revoked session share share-uuid-1');

    // Idempotent alreadyRevoked
    mockedDel.mockResolvedValueOnce({ ...revoked, alreadyRevoked: true });
    const idempLogs = captureConsoleLog();
    await runCmd(sessionShareCommand(), ['session-share', 'revoke', 'share-uuid-1']);
    expect(idempLogs.join('\n')).toContain('was already revoked');

    // --json
    mockedDel.mockResolvedValueOnce(revoked);
    const jsonLogs = captureConsoleLog();
    await runCmd(sessionShareCommand(), ['session-share', 'revoke', 'share-uuid-1', '--json']);
    expect(JSON.parse(jsonLogs.join('\n'))).toEqual(revoked);
  });
});

// ---------------------------------------------------------------------------
// 5. acf employee-preflight (CI/CD exit codes: 0 / 1 / 2)
// ---------------------------------------------------------------------------
describe('acf employee-preflight', () => {
  const readyReport: EmployeePreflightResponse = {
    readiness: 'ready',
    score: 100,
    blockers: [],
    warnings: [],
    toolMatrix: [
      { toolName: 'kb_search', tier: 'read', decision: 'allow', reason: 'Read-only allowed' },
    ],
    envChecks: [
      { key: 'JIRA_TOKEN', kind: 'credential', status: 'ok', detail: 'Valid for 90d' },
    ],
    inputValidation: { hasSchema: true, valid: true },
    sandboxPreview: {
      mode: 'docker',
      networkMode: 'restricted',
      failClosedWhenUnavailable: true,
      matchedPolicyCount: 2,
    },
    renderedPromptPreview: 'You are the release readiness assistant.',
  };

  const warningsReport: EmployeePreflightResponse = {
    ...readyReport,
    readiness: 'warnings',
    score: 82,
    warnings: [
      {
        code: 'CREDENTIAL_EXPIRING_SOON',
        messageZh: '凭据 JIRA_TOKEN 将在 5 天内到期',
        messageEn: 'Credential JIRA_TOKEN expires within 5 days',
      },
    ],
    envChecks: [
      { key: 'JIRA_TOKEN', kind: 'credential', status: 'expiring', detail: 'Expires in 5d' },
    ],
  };

  const blockedReport: EmployeePreflightResponse = {
    ...readyReport,
    readiness: 'blocked',
    score: 35,
    blockers: [
      {
        code: 'MISSING_REQUIRED_ENV',
        messageZh: '缺少必需环境变量 DB_URL',
        messageEn: 'Missing required env binding DB_URL',
      },
    ],
    warnings: warningsReport.warnings,
    envChecks: [
      { key: 'DB_URL', kind: 'secret', status: 'missing', detail: 'Not bound in project' },
    ],
    inputValidation: {
      hasSchema: true,
      valid: false,
      errors: [{ field: 'env', message: 'must be one of staging|prod' }],
    },
    renderedPromptPreview: 'Connect via postgres://admin:supersecret@db.internal:5432/app',
  };

  it('exits 0 when readiness=ready and forwards --version, --project, --sample-inputs, --sample-prompt', async () => {
    mockedPost.mockResolvedValueOnce(readyReport);
    const logs = captureConsoleLog();

    await runCmd(employeePreflightCommand(), [
      'employee-preflight',
      'emp-001',
      '--version',
      'ver-42',
      '--project',
      'proj-9',
      '--sample-inputs',
      '{"env":"staging"}',
      '--sample-prompt',
      'Run smoke check',
    ]);

    expect(mockedPost).toHaveBeenCalledWith('/employees/emp-001/preflight', {
      versionId: 'ver-42',
      projectId: 'proj-9',
      sampleInputs: { env: 'staging' },
      samplePrompt: 'Run smoke check',
    });
    expect(process.exitCode).toBe(0);
    const out = logs.join('\n');
    expect(out).toContain('READY');
    expect(out).toContain('kb_search');
    expect(out).toContain('JIRA_TOKEN');
    expect(out).toContain('Sandbox Preview:');
  });

  it('exits 0 on warnings by default, and exits 1 on warnings when --strict is set (human + --json)', async () => {
    mockedPost.mockResolvedValueOnce(warningsReport);
    captureConsoleLog();
    await runCmd(employeePreflightCommand(), ['employee-preflight', 'emp-001']);
    expect(process.exitCode).toBe(0);

    mockedPost.mockResolvedValueOnce(warningsReport);
    const strictLogs = captureConsoleLog();
    await runCmd(employeePreflightCommand(), [
      'employee-preflight',
      'emp-001',
      '--strict',
      '--lang',
      'en',
    ]);
    expect(process.exitCode).toBe(1);
    expect(strictLogs.join('\n')).toContain('Credential JIRA_TOKEN expires within 5 days');
    expect(strictLogs.join('\n')).toContain('Strict mode (--strict)');

    mockedPost.mockResolvedValueOnce(warningsReport);
    const strictJsonLogs = captureConsoleLog();
    await runCmd(employeePreflightCommand(), [
      'employee-preflight',
      'emp-001',
      '--strict',
      '--json',
    ]);
    expect(process.exitCode).toBe(1);
    expect(JSON.parse(strictJsonLogs.join('\n'))).toEqual(warningsReport);
  });

  it('exits 10 on blocked (human + --json, never colliding with EXIT_CODES.USAGE=2) and redacts credentials in prompt preview', async () => {
    mockedPost.mockResolvedValueOnce(blockedReport);
    const logs = captureConsoleLog();

    await runCmd(employeePreflightCommand(), ['employee-preflight', 'emp-001']);

    expect(process.exitCode).toBe(10);
    const out = logs.join('\n');
    expect(out).toContain('BLOCKED');
    expect(out).toContain('MISSING_REQUIRED_ENV');
    expect(out).toContain('must be one of staging|prod');
    expect(out).not.toContain('supersecret');
    expect(out).toContain('[redacted]@db.internal');

    mockedPost.mockResolvedValueOnce(blockedReport);
    const jsonLogs = captureConsoleLog();
    await runCmd(employeePreflightCommand(), ['employee-preflight', 'emp-001', '--json']);
    expect(process.exitCode).toBe(10);
    expect(JSON.parse(jsonLogs.join('\n'))).toEqual(blockedReport);
  });

  it('real program tree: --version on employee-preflight is NOT hijacked by root CLI version', async () => {
    mockedPost.mockResolvedValueOnce(readyReport);
    captureConsoleLog();

    await program.parseAsync(
      ['node', 'acf', 'employee-preflight', 'emp-real', '--version', 'v7', '--project', 'p3'],
      { from: 'node' },
    );

    expect(mockedPost).toHaveBeenCalledWith('/employees/emp-real/preflight', {
      versionId: 'v7',
      projectId: 'p3',
    });
    expect(process.exitCode).toBe(0);
  });

  it('rejects non-JSON or array --sample-inputs at parse layer', async () => {
    await expect(
      runCmd(employeePreflightCommand(), ['employee-preflight', 'emp-1', '--sample-inputs', '{bad']),
    ).rejects.toBeInstanceOf(CommanderError);
    await expect(
      runCmd(employeePreflightCommand(), ['employee-preflight', 'emp-1', '--sample-inputs', '[1,2]']),
    ).rejects.toBeInstanceOf(CommanderError);
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('preflightExitCode maps all readiness outcomes deterministically', () => {
    expect(preflightExitCode('ready', false)).toBe(0);
    expect(preflightExitCode('ready', true)).toBe(0);
    expect(preflightExitCode('warnings', false)).toBe(0);
    expect(preflightExitCode('warnings', true)).toBe(1);
    expect(preflightExitCode('blocked', false)).toBe(10);
    expect(preflightExitCode('blocked', true)).toBe(10);
    expect(preflightExitCode('unknown_state', false)).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 6. Helper parsers & VALUE_TAKING_OPTIONS guard for Wave 48 flags
// ---------------------------------------------------------------------------
describe('Wave 48 parser helpers & VALUE_TAKING_OPTIONS guard', () => {
  it('parses helper primitives cleanly', () => {
    expect(parseBriefingLang('ZH')).toBe('zh');
    expect(parseBriefingLang(' en ')).toBe('en');
    expect(parseModelRefsCsv('fast, balanced, fast')).toEqual(['fast', 'balanced']);
    expect(parseTemperatureOption('0.3')).toBe(0.3);
    expect(parseTemperatureOption('2')).toBe(2);
    expect(parseSampleInputsJson('{"a":1}')).toEqual({ a: 1 });
  });

  it.each([
    ['--hours', ['node', 'acf', 'briefing', '--hours', '--json']],
    ['--lang', ['node', 'acf', 'briefing', '--lang', '--json']],
    ['--max-lines', ['node', 'acf', 'exec-diff', 'a', 'b', '--max-lines', '--json']],
    ['--context', ['node', 'acf', 'exec-diff', 'a', 'b', '--context', '--json']],
    ['--models', ['node', 'acf', 'arena', 'hi', '--models', '--json']],
    ['--temperature', ['node', 'acf', 'arena', 'hi', '--models', 'a,b', '--temperature', '--json']],
    ['--system-prompt', ['node', 'acf', 'arena', 'hi', '--models', 'a,b', '--system-prompt', '--json']],
    ['--session', ['node', 'acf', 'arena', 'hi', '--models', 'a,b', '--session', '--json']],
    ['--expires-hours', ['node', 'acf', 'session-share', 'create', 's1', '--expires-hours', '--json']],
    ['--visibility', ['node', 'acf', 'session-share', 'create', 's1', '--visibility', '--json']],
    ['--sample-inputs', ['node', 'acf', 'employee-preflight', 'e1', '--sample-inputs', '--json']],
    ['--sample-prompt', ['node', 'acf', 'employee-preflight', 'e1', '--sample-prompt', '--json']],
  ])('does not misread "%s --json" as JSON output mode', (_flag, argv) => {
    expect(isJsonInvocation(argv)).toBe(false);
  });

  it('recognizes standalone --json flag on Wave 48 commands', () => {
    expect(isJsonInvocation(['node', 'acf', 'briefing', '--hours', '24', '--json'])).toBe(true);
    expect(isJsonInvocation(['node', 'acf', 'exec-diff', 'a', 'b', '--json'])).toBe(true);
    expect(isJsonInvocation(['node', 'acf', 'arena', 'hi', '--models', 'a,b', '--json'])).toBe(true);
    expect(isJsonInvocation(['node', 'acf', 'session-share', 'list', 's1', '--json'])).toBe(true);
    expect(isJsonInvocation(['node', 'acf', 'employee-preflight', 'e1', '--strict', '--json'])).toBe(true);
  });
});
