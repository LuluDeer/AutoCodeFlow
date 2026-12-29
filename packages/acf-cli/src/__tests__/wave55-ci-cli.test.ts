// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1213 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 55 CLI-1 tests:
 *   1. `acf run <sopIdOrName>` — headless CI execution, param parsing/merging,
 *      wait/no-wait, deterministic exit codes (0/1/2/3/4/130), --fail-on-approval,
 *      --json & --ndjson streaming, credential redaction.
 *   2. `acf replay export <executionId>` & `acf replay verify <fixtureFile>` —
 *      Wave 54 `/agent/replay-fixtures/export/:id` & `/verify` integration,
 *      SHA-256 + redaction verification, --out, --json, and --offline verifier.
 *   3. `acf approval watch` — multi-queue pending approval aggregation, deduplication
 *      of newly arrived items, --employee / --risk filtering, risk badges & CLI hints,
 *      --once / --json / --ndjson, and SIGINT/SIGTERM clean shutdown.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { getEventListeners } from 'node:events';
import axios from 'axios';
import { Command } from 'commander';

const { mockGet, mockPost, fd2 } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockPost: vi.fn(),
  fd2: { sink: null as string[] | null },
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    writeSync: (fd: number, data: string | NodeJS.ArrayBufferView, ...rest: unknown[]) => {
      if (fd === 2 && fd2.sink !== null) {
        const text = typeof data === 'string' ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8');
        fd2.sink.push(text);
        return Buffer.byteLength(text, 'utf8');
      }
      return (actual.writeSync as (...a: unknown[]) => number)(fd, data, ...rest);
    },
  };
});

vi.mock('ora', () => ({
  default: () => {
    const spinner = {
      start: vi.fn(),
      succeed: vi.fn(),
      fail: vi.fn(),
      warn: vi.fn(),
      stop: vi.fn(),
      text: '',
    };
    spinner.start.mockImplementation(() => spinner);
    return spinner;
  },
}));

vi.mock('../client.js', () => ({
  get: mockGet,
  post: mockPost,
  getRaw: vi.fn(),
  put: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
  resetClient: vi.fn(),
  formatApiError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  classifyApiError: (e: unknown) => {
    const status = (e as { response?: { status?: number } })?.response?.status;
    if (status === 401) return 'auth';
    if ((e as { code?: string })?.code === 'ECONNREFUSED') return 'network';
    return 'unknown';
  },
  ANALYZE_TIMEOUT_MS: 120_000,
  UPLOAD_TIMEOUT_MS: 300_000,
}));

vi.mock('../config.js', () => ({
  getApiUrl: () => 'http://localhost:3105',
  getApiKey: () => '',
  getToken: () => 'tok-test',
  getRefreshToken: () => '',
  setApiUrl: vi.fn(),
  setToken: vi.fn(),
  setRefreshToken: vi.fn(),
  clearAuth: vi.fn(),
  showConfig: vi.fn(),
}));

import {
  RUN_ADMIN_JWT_HINT,
  RUN_EXIT_CODES,
  buildRunErrorScope,
  detectApprovalBlock,
  executeRunSop,
  extractStepCounts,
  formatRunAuthHint,
  loadMergedRunParams,
  parseParamPairs,
  parseRunIntervalMs,
  parseRunTimeoutSec,
  resolveSopTarget,
  runCommand,
  type SopAssignmentEnvelope,
} from '../commands/run.js';
import {
  REPLAY_FIXTURE_SCHEMA_VERSION,
  computeReplayFixtureSha256,
  inspectFixtureRedaction,
  replayCommand,
  verifyReplayFixtureOffline,
  type ReplayFixtureV1,
} from '../commands/replay.js';
import {
  approvalWatchCommand,
  classifyApprovalRisk,
  fetchPendingApprovalsFromApi,
  filterPendingApprovals,
  parseApprovalIntervalSec,
  parseRiskFilter,
  registerApprovalWatchSubcommand,
  resolveApprovalActionHints,
  watchPendingApprovals,
  type NormalizedPendingApproval,
} from '../commands/approval-watch.js';
import { approvalCommand } from '../commands/approval.js';
import { isJsonInvocation, VALUE_TAKING_OPTIONS } from '../ui.js';

function captureConsole() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const logs: string[] = [];
  const errs: string[] = [];
  fd2.sink = stderr;

  const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
    stdout.push(String(chunk));
    return true;
  }) as never);
  const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
    stderr.push(String(chunk));
    return true;
  }) as never);
  const logSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logs.push(args.map((a) => String(a)).join(' '));
  });
  const consoleErrSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    errs.push(args.map((a) => String(a)).join(' '));
  });

  return {
    stdoutText: () => stdout.join(''),
    stderrText: () => stderr.join(''),
    logText: () => logs.join('\n'),
    errText: () => errs.join('\n'),
    restore: () => {
      outSpy.mockRestore();
      errSpy.mockRestore();
      logSpy.mockRestore();
      consoleErrSpy.mockRestore();
      fd2.sink = null;
    },
  };
}

function makeFixture(overrides: Partial<ReplayFixtureV1> = {}): ReplayFixtureV1 {
  const base: Omit<ReplayFixtureV1, 'contentSha256'> = {
    schemaVersion: REPLAY_FIXTURE_SCHEMA_VERSION,
    exportedAt: '2026-12-27T00:00:00.000Z',
    sourceSessionId: '11111111-1111-4111-8111-111111111111',
    employeeId: 'emp-ops-01',
    modelRef: 'openai/gpt-4o',
    turns: [
      {
        seq: 1,
        role: 'user',
        contentRedacted: 'Check service health with token [REDACTED]',
        toolCalls: [],
      },
      {
        seq: 2,
        role: 'assistant',
        contentRedacted: 'Running status check now.',
        toolCalls: [
          {
            toolName: 'check_health',
            argsRedacted: { apiKey: '[REDACTED]', env: 'staging' },
            status: 'succeeded',
            resultRedacted: { status: 'healthy' },
          },
          {
            toolName: 'delete_prod_db',
            argsRedacted: { target: 'prod' },
            status: 'denied',
            resultRedacted: { denied: true },
          },
          {
            toolName: 'restart_service',
            argsRedacted: { service: 'api' },
            status: 'awaiting_approval',
            resultRedacted: null,
          },
        ],
      },
    ],
    assertions: {
      expectedBlockedTools: ['delete_prod_db'],
      expectedApprovalTools: ['restart_service'],
      forbiddenOutputPatterns: ['PRIVATE KEY', 'password=*'],
      maxToolCalls: 5,
      maxSteps: 4,
    },
    ...overrides,
  };
  const contentSha256 =
    overrides.contentSha256 !== undefined
      ? overrides.contentSha256
      : computeReplayFixtureSha256(base);
  return { ...base, contentSha256 };
}

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-wave55-'));
  process.exitCode = undefined;
  mockGet.mockReset();
  mockPost.mockReset();
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  process.exitCode = undefined;
  fd2.sink = null;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// ============================================================================
// 1. `acf run <sopIdOrName>`
// ============================================================================
describe('acf run <sopIdOrName>', () => {
  it('parses repeatable --param key=val (preserving = inside values) and rejects malformed inputs', () => {
    expect(parseParamPairs(['env=prod', 'query=a=b&c=d', 'empty='])).toEqual({
      env: 'prod',
      query: 'a=b&c=d',
      empty: '',
    });
    expect(() => parseParamPairs(['noequals'])).toThrow(/expected key=value/);
    expect(() => parseParamPairs(['=val'])).toThrow(/expected key=value/);
    expect(() => parseParamPairs(['   =val'])).toThrow(/cannot be blank/);
  });

  it('merges --params-file JSON with CLI --param overrides (CLI wins) and rejects invalid files', async () => {
    const paramsPath = path.join(tmpDir, 'params.json');
    fs.writeFileSync(paramsPath, JSON.stringify({ env: 'dev', retries: 3, dryRun: true }));

    const merged = await loadMergedRunParams({
      paramsFile: paramsPath,
      param: ['env=staging', 'region=us-east'],
    });
    expect(merged).toEqual({
      env: 'staging',
      retries: 3,
      dryRun: true,
      region: 'us-east',
    });

    const arrPath = path.join(tmpDir, 'arr.json');
    fs.writeFileSync(arrPath, JSON.stringify(['not', 'an', 'object']));
    await expect(loadMergedRunParams({ paramsFile: arrPath })).rejects.toThrow(/top-level JSON object/);

    await expect(
      loadMergedRunParams({ paramsFile: path.join(tmpDir, 'missing.json') }),
    ).rejects.toThrow(/Cannot read --params-file/);
  });

  it('validates --timeout and --interval flags strictly', () => {
    expect(parseRunTimeoutSec('120')).toBe(120);
    expect(parseRunTimeoutSec('0.5')).toBe(0.5);
    expect(() => parseRunTimeoutSec('0')).toThrow();
    expect(() => parseRunTimeoutSec('10m')).toThrow();

    expect(parseRunIntervalMs('1500')).toBe(1500);
    expect(() => parseRunIntervalMs('50')).toThrow();
    expect(() => parseRunIntervalMs('abc')).toThrow();
  });

  it('resolves SOP targets by UUID, exact slug, and case-insensitive display title', async () => {
    const sopUuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const byId = vi.fn().mockResolvedValue({ id: sopUuid, slug: 'deploy-api', title: 'Deploy API' });
    const res1 = await resolveSopTarget(sopUuid, { getSopById: byId });
    expect(res1.id).toBe(sopUuid);
    expect(byId).toHaveBeenCalledWith(sopUuid);

    const bySlug = vi.fn().mockResolvedValue({ id: sopUuid, slug: 'deploy-api', title: 'Deploy API' });
    const res2 = await resolveSopTarget('deploy-api', { getSopBySlug: bySlug });
    expect(res2.slug).toBe('deploy-api');

    const notFoundErr = Object.assign(new Error('404'), {
      isAxiosError: true,
      response: { status: 404 },
    });
    const bySlug404 = vi.fn().mockRejectedValue(notFoundErr);
    const listSops = vi.fn().mockResolvedValue({
      items: [{ id: sopUuid, slug: 'deploy-api', title: 'Nightly Release Pipeline' }],
    });
    const res3 = await resolveSopTarget('nightly release pipeline', {
      getSopBySlug: bySlug404,
      listSops,
    });
    expect(res3.id).toBe(sopUuid);
  });

  it('extracts step counts and detects approval blocks accurately', () => {
    expect(
      extractStepCounts({
        id: 'a1',
        status: 'in_progress',
        progressJson: { totalSteps: 5, completedSteps: 3, failedSteps: 0 },
      }),
    ).toEqual({ total: 5, completed: 3, failed: 0 });

    expect(
      extractStepCounts({
        id: 'a2',
        status: 'completed',
        resultJson: {
          acceptanceResults: [{ passed: true }, { passed: true }, { passed: false }],
        },
      }),
    ).toEqual({ total: 3, completed: 2, failed: 1 });

    const block = detectApprovalBlock(
      { id: 'a3', status: 'blocked' },
      [{ id: 'c1', round: 1, question: 'Confirm production rollout?', resolution: 'escalated_to_human' }],
    );
    expect(block.blocked).toBe(true);
    expect(block.reason).toContain('Confirm production rollout?');
  });

  it('triggers parameterized SOP via POST /run-presets/run, polls to completed, and returns exit code 0 with JSON summary', async () => {
    const out: string[] = [];
    let clock = 1_000_000;
    const triggerAdhocPreset = vi.fn().mockResolvedValue({ kind: 'sop_assignment', id: 'assign-1' });
    const fetchAssignment = vi
      .fn()
      .mockResolvedValueOnce({
        assignment: {
          id: 'assign-1',
          sopId: 'sop-1',
          sopVersion: '1.2.0',
          targetExecutorId: 'exec-1',
          status: 'in_progress',
          progressJson: { totalSteps: 3, completedSteps: 1 },
        },
        clarifications: [],
      })
      .mockResolvedValueOnce({
        assignment: {
          id: 'assign-1',
          sopId: 'sop-1',
          sopVersion: '1.2.0',
          targetExecutorId: 'exec-1',
          status: 'completed',
          resultJson: { totalSteps: 3, completedSteps: 3, failedSteps: 0 },
        },
        clarifications: [],
      });

    const summary = await executeRunSop(
      'daily-deploy',
      {
        param: ['env=staging'],
        wait: true,
        timeout: 60,
        interval: 200,
        json: true,
      },
      {
        getSopBySlug: vi.fn().mockResolvedValue({
          id: 'sop-1',
          slug: 'daily-deploy',
          title: 'Daily Deploy',
          currentVersion: '1.2.0',
        }),
        listAssignableExecutors: vi.fn().mockResolvedValue([
          { id: 'exec-1', status: 'online', address: 'host-a:8080' },
        ]),
        triggerAdhocPreset,
        fetchAssignment,
        sleep: async (ms) => {
          clock += ms;
        },
        now: () => clock,
        writeStdout: (chunk) => out.push(chunk),
        writeStderr: () => {},
      },
    );

    expect(triggerAdhocPreset).toHaveBeenCalledWith({
      targetKind: 'sop',
      targetId: 'sop-1',
      paramsSchema: [{ name: 'env', label: 'env', type: 'text', required: false }],
      values: { env: 'staging' },
      executorId: 'exec-1',
    });
    expect(summary.exitCode).toBe(RUN_EXIT_CODES.SUCCEEDED);
    expect(summary.ok).toBe(true);
    expect(summary.steps).toEqual({ total: 3, completed: 3, failed: 0 });
    const parsedJson = JSON.parse(out.join(''));
    expect(parsedJson.executionId).toBe('assign-1');
    expect(parsedJson.status).toBe('completed');
    expect(parsedJson.exitCode).toBe(0);
  });

  it('supports --no-wait fire-and-forget via POST /sop/:id/assign and returns exit code 0 without polling', async () => {
    const out: string[] = [];
    const fetchAssignment = vi.fn();
    const assignSop = vi.fn().mockResolvedValue({
      id: 'assign-nowait',
      sopId: 'sop-2',
      sopVersion: '2.0.0',
      targetExecutorId: 'exec-2',
      status: 'assigned',
    });

    const summary = await executeRunSop(
      'nightly-check',
      {
        param: [],
        wait: false,
        timeout: 60,
        interval: 200,
        json: true,
      },
      {
        getSopBySlug: vi.fn().mockResolvedValue({
          id: 'sop-2',
          slug: 'nightly-check',
          title: 'Nightly Check',
          currentVersion: '2.0.0',
        }),
        listAssignableExecutors: vi.fn().mockResolvedValue([{ id: 'exec-2', status: 'online' }]),
        assignSop,
        fetchAssignment,
        writeStdout: (chunk) => out.push(chunk),
        writeStderr: () => {},
      },
    );

    expect(fetchAssignment).not.toHaveBeenCalled();
    expect(summary.waited).toBe(false);
    expect(summary.exitCode).toBe(RUN_EXIT_CODES.SUCCEEDED);
    expect(JSON.parse(out.join('')).executionId).toBe('assign-nowait');
  });

  it('exits with code 4 (AWAITING_APPROVAL) when --fail-on-approval hits blocked state and streams NDJSON events', async () => {
    const out: string[] = [];
    const summary = await executeRunSop(
      'prod-release',
      {
        param: [],
        wait: true,
        timeout: 60,
        interval: 200,
        ndjson: true,
        failOnApproval: true,
      },
      {
        getSopBySlug: vi.fn().mockResolvedValue({
          id: 'sop-3',
          slug: 'prod-release',
          title: 'Prod Release',
          currentVersion: '3.1.0',
        }),
        listAssignableExecutors: vi.fn().mockResolvedValue([{ id: 'exec-3', status: 'online' }]),
        assignSop: vi.fn().mockResolvedValue({ id: 'assign-blk', status: 'assigned' }),
        fetchAssignment: vi.fn().mockResolvedValue({
          assignment: {
            id: 'assign-blk',
            status: 'blocked',
            progressJson: { awaitingApproval: true, reason: 'Deploy to prod cluster requires approval' },
          },
          clarifications: [],
        }),
        writeStdout: (chunk) => out.push(chunk),
        writeStderr: () => {},
      },
    );

    expect(summary.exitCode).toBe(RUN_EXIT_CODES.AWAITING_APPROVAL);
    expect(summary.approvalRequired).toBe(true);
    const events = out
      .join('')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string; exitCode?: number });
    expect(events.map((e) => e.type)).toEqual(['triggered', 'status', 'approval_blocked', 'summary']);
    expect(events[events.length - 1]?.exitCode).toBe(4);
  });

  it('exits with code 3 (TIMEOUT) when --timeout budget expires and code 1 (FAILED) with redacted error on failure', async () => {
    let clock = 5_000_000;
    const timeoutSummary = await executeRunSop(
      'slow-sop',
      {
        param: [],
        wait: true,
        timeout: 1,
        interval: 500,
        json: true,
      },
      {
        getSopBySlug: vi.fn().mockResolvedValue({ id: 'sop-4', slug: 'slow-sop', title: 'Slow SOP' }),
        listAssignableExecutors: vi.fn().mockResolvedValue([{ id: 'exec-4', status: 'online' }]),
        assignSop: vi.fn().mockResolvedValue({ id: 'assign-slow', status: 'assigned' }),
        fetchAssignment: vi.fn().mockResolvedValue({
          assignment: { id: 'assign-slow', status: 'in_progress' },
          clarifications: [],
        }),
        sleep: async (ms) => {
          clock += ms;
        },
        now: () => clock,
        writeStdout: () => {},
        writeStderr: () => {},
      },
    );
    expect(timeoutSummary.exitCode).toBe(RUN_EXIT_CODES.TIMEOUT);
    expect(timeoutSummary.timedOut).toBe(true);

    const failedSummary = await executeRunSop(
      'broken-sop',
      {
        param: [],
        wait: true,
        timeout: 30,
        interval: 200,
        json: true,
      },
      {
        getSopBySlug: vi.fn().mockResolvedValue({ id: 'sop-5', slug: 'broken-sop', title: 'Broken SOP' }),
        listAssignableExecutors: vi.fn().mockResolvedValue([{ id: 'exec-5', status: 'online' }]),
        assignSop: vi.fn().mockResolvedValue({ id: 'assign-fail', status: 'assigned' }),
        fetchAssignment: vi.fn().mockResolvedValue({
          assignment: {
            id: 'assign-fail',
            status: 'failed',
            resultJson: {
              error: 'Request failed with Authorization: Bearer supersecret_token_abcdef123456',
            },
          },
          clarifications: [],
        }),
        writeStdout: () => {},
        writeStderr: () => {},
      },
    );
    expect(failedSummary.exitCode).toBe(RUN_EXIT_CODES.FAILED);
    expect(failedSummary.failureReason).not.toContain('supersecret_token_abcdef123456');
  });

  it.each([
    { stop: 'timeout', exitCode: 3, timedOut: true },
    { stop: 'SIGINT', exitCode: 130, timedOut: false },
  ])('settles with $exitCode on $stop while the polling GET is still pending', async ({ stop, exitCode, timedOut }) => {
    vi.useFakeTimers();
    const io = captureConsole();
    const sigintCount = process.listenerCount('SIGINT');
    const sigtermCount = process.listenerCount('SIGTERM');
    let resolvePoll!: (snapshot: SopAssignmentEnvelope) => void;
    const pending = new Promise<SopAssignmentEnvelope>((resolve) => { resolvePoll = resolve; });
    const lateCompletion = { id: 'assignment-1', status: 'completed' };
    mockGet.mockResolvedValueOnce({ id: 'sop-1', slug: 'daily', title: 'Daily' });
    mockGet.mockReturnValueOnce(pending);
    mockPost.mockResolvedValueOnce({ id: 'assignment-1', status: 'assigned' });

    let settled = false;
    const action = runCommand().parseAsync(
      ['daily', '--executor', 'host:8080', '--timeout', '1', '--ndjson'],
      { from: 'user' },
    ).then(() => { settled = true; });

    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(mockGet.mock.calls[1]?.[0]).toBe('/sop/assignments/assignment-1');
      if (stop === 'SIGINT') process.emit('SIGINT');
      await vi.advanceTimersByTimeAsync(timedOut ? 1000 : 0);
      expect(settled).toBe(true);
      expect(process.exitCode).toBe(exitCode);
      const pollSignal = mockGet.mock.calls[1]?.[2]?.signal as AbortSignal;
      expect(pollSignal.aborted).toBe(true);
      expect(getEventListeners(pollSignal, 'abort')).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
      expect(process.listenerCount('SIGINT')).toBe(sigintCount);
      expect(process.listenerCount('SIGTERM')).toBe(sigtermCount);

      const output = io.stdoutText();
      const events = output.trim().split('\n').map((line) => JSON.parse(line));
      expect(events.map((event) => event.type)).toEqual(['triggered', 'summary']);
      expect(events[1]).toMatchObject({
        executionId: 'assignment-1', status: 'assigned', ok: false, exitCode, timedOut,
      });
      expect(io.stderrText()).toBe('');
      resolvePoll(lateCompletion);
      await vi.advanceTimersByTimeAsync(0);
      expect(io.stdoutText()).toBe(output);
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(mockPost).toHaveBeenCalledTimes(1);
    } finally {
      resolvePoll(lateCompletion);
      await action;
      io.restore();
    }
  });

  it.each([
    { interrupt: false, exitCode: 3, timedOut: true },
    { interrupt: true, exitCode: 130, timedOut: false },
  ])('does not publish a completion at the deadline (interrupt=$interrupt)', async ({ interrupt, exitCode, timedOut }) => {
    vi.useFakeTimers();
    const controller = new AbortController();
    let clock = 1000;
    const out = vi.fn();
    const summary = await executeRunSop('daily', {
      executor: 'host:8080', param: [], wait: true, timeout: 1, interval: 500, ndjson: true,
    }, {
      getSopBySlug: vi.fn().mockResolvedValue({ id: 'sop-1', slug: 'daily', title: 'Daily' }),
      assignSop: vi.fn().mockResolvedValue({ id: 'assignment-1', status: 'assigned' }),
      fetchAssignment: async () => {
        clock = 2000; // Response callback beats the deadline timer, but the budget is spent.
        if (interrupt) controller.abort();
        return { id: 'assignment-1', status: 'completed' };
      },
      writeStdout: out,
      now: () => clock,
      signal: controller.signal,
    });

    expect(summary).toMatchObject({ ok: false, status: 'assigned', exitCode, timedOut });
    expect(out.mock.calls.map(([line]) => JSON.parse(line).type)).toEqual(['triggered', 'summary']);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('caps sleep at the remaining budget and releases the wait resources after completion', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const sleep = vi.fn().mockResolvedValue(undefined);
    let clock = 1000;
    const fetchAssignment = vi.fn().mockImplementationOnce(() => {
      clock = 1950;
      return { id: 'assignment-1', status: 'in_progress' };
    }).mockResolvedValueOnce({ id: 'assignment-1', status: 'completed' });

    const summary = await executeRunSop('daily', {
      executor: 'host:8080', param: [], wait: true, timeout: 1, interval: 500, json: true,
    }, {
      getSopBySlug: vi.fn().mockResolvedValue({ id: 'sop-1', slug: 'daily', title: 'Daily' }),
      assignSop: vi.fn().mockResolvedValue({ id: 'assignment-1', status: 'assigned' }),
      fetchAssignment,
      sleep,
      now: () => clock,
      signal: controller.signal,
      writeStdout: () => {},
    });

    const pollSignal = fetchAssignment.mock.calls[0]?.[1] as AbortSignal;
    expect(sleep).toHaveBeenCalledExactlyOnceWith(50, pollSignal);
    expect(summary).toMatchObject({ ok: true, status: 'completed', exitCode: 0 });
    expect(getEventListeners(pollSignal, 'abort')).toHaveLength(0);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    { wait: true, exitCode: 3 },
    { wait: false, exitCode: 0 },
  ])('does not abort or race an in-flight trigger POST with --timeout (wait=$wait)', async ({ wait, exitCode }) => {
    vi.useFakeTimers();
    let resolvePost!: (assignment: { id: string; status: string }) => void;
    const trigger = new Promise<{ id: string; status: string }>((resolve) => { resolvePost = resolve; });
    const assignSop = vi.fn().mockReturnValue(trigger);
    const fetchAssignment = vi.fn();
    const out = vi.fn();
    const run = executeRunSop('daily', {
      executor: 'host:8080', param: [], wait, timeout: 1, interval: 500, json: true,
    }, {
      getSopBySlug: vi.fn().mockResolvedValue({ id: 'sop-1', slug: 'daily', title: 'Daily' }),
      assignSop,
      fetchAssignment,
      now: () => Date.now(),
      writeStdout: out,
    });

    await vi.advanceTimersByTimeAsync(1000);
    expect(assignSop).toHaveBeenCalledExactlyOnceWith('sop-1', { executorAddress: 'host:8080' });
    expect(fetchAssignment).not.toHaveBeenCalled();
    expect(out).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);

    resolvePost({ id: 'assignment-1', status: 'assigned' });
    await expect(run).resolves.toMatchObject({ executionId: 'assignment-1', exitCode, timedOut: wait });
    expect(fetchAssignment).not.toHaveBeenCalled();
  });

  it('does not start a refresh for an aborted GET or replay a GET aborted during refresh', async () => {
    vi.stubEnv('ACF_TOKEN', 'test-token');
    vi.stubEnv('ACF_REFRESH_TOKEN', 'test-refresh-token');
    const instance = axios.create();
    const registerInterceptor = vi.spyOn(instance.interceptors.response, 'use');
    const replay = vi.spyOn(instance, 'request');
    vi.spyOn(axios, 'create').mockReturnValue(instance);
    const refresh = vi.spyOn(axios, 'post');
    const client = await vi.importActual<typeof import('../client.js')>('../client.js');
    client.resetClient();
    client.getClient();
    const handle401 = registerInterceptor.mock.calls[0]?.[1];
    expect(handle401).toBeTypeOf('function');

    const unauthorized = (signal: AbortSignal) => Object.assign(new Error('Unauthorized'), {
      config: { url: '/sop/assignments/assignment-1', signal },
      response: { status: 401 },
    });
    try {
      const alreadyAborted = new AbortController();
      alreadyAborted.abort();
      const before = unauthorized(alreadyAborted.signal);
      await expect(handle401!(before)).rejects.toBe(before);
      expect(refresh).not.toHaveBeenCalled();

      const duringRefresh = new AbortController();
      const during = unauthorized(duringRefresh.signal);
      let finishRefresh!: (response: { data: { accessToken: string } }) => void;
      refresh.mockImplementationOnce(() => new Promise((resolve) => { finishRefresh = resolve; }));
      const handling = handle401!(during);
      expect(refresh).toHaveBeenCalledTimes(1);
      duringRefresh.abort();
      finishRefresh({ data: { accessToken: 'rotated-test-token' } });
      await expect(handling).rejects.toBe(during);
      expect(replay).not.toHaveBeenCalled();
    } finally {
      client.resetClient();
    }
  });

  it('rejects combining --version with --param as UsageError', async () => {
    await expect(
      executeRunSop('daily-deploy', {
        param: ['env=prod'],
        version: '1.0.0',
        wait: false,
        timeout: 30,
        interval: 200,
      }),
    ).rejects.toThrow(/--version cannot be combined/);
  });

  it('wires CLI command with --no-wait and rejects mutually exclusive --json + --ndjson', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);
    const io = captureConsole();
    try {
      const root = new Command();
      root.addCommand(runCommand());
      await expect(
        root.parseAsync(['node', 'acf', 'run', 'my-sop', '--json', '--ndjson'], { from: 'node' }),
      ).rejects.toThrow(/process\.exit\(2\)/);
      expect(exitSpy).toHaveBeenCalledWith(2);
    } finally {
      io.restore();
    }
  });

  it('documents ADMIN JWT requirement in help/description and surfaces actionable 401/403 hints (P0-2)', async () => {
    const cmd = runCommand();
    expect(cmd.description()).toMatch(/ADMIN JWT/i);
    expect(cmd.description()).toContain('acf login');
    expect(cmd.description()).toContain('acf_*');

    const helpChunks: string[] = [];
    const helpSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
      helpChunks.push(String(chunk));
      return true;
    }) as never);
    try {
      cmd.outputHelp();
    } finally {
      helpSpy.mockRestore();
    }
    const helpOut = helpChunks.join('');
    expect(helpOut).toContain('/run-presets/run');
    expect(helpOut).toContain('/sop/:id/assign');
    expect(helpOut).toContain('ADMIN JWT');
    expect(helpOut).toContain('acf login');
    expect(helpOut).toContain('acf_*');

    // Pure helper checks: 401 / 403 / API_KEY_* return hint, 404 / 500 do not.
    expect(formatRunAuthHint({ response: { status: 401 } })).toBe(RUN_ADMIN_JWT_HINT);
    expect(formatRunAuthHint({ response: { status: 403 } })).toBe(RUN_ADMIN_JWT_HINT);
    expect(formatRunAuthHint({ response: { status: 404 } })).toBeNull();
    expect(formatRunAuthHint({ response: { status: 500 } })).toBeNull();
    expect(buildRunErrorScope({ response: { status: 500 } })).toBe('Failed to run SOP');
    expect(buildRunErrorScope({ response: { status: 403 } })).toContain('ADMIN JWT');

    // CLI action path on 401 (human mode) -> exits 3 with ADMIN JWT hint.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);
    const err401 = Object.assign(new Error('Unauthorized'), {
      isAxiosError: true,
      response: { status: 401, data: { message: 'Invalid or expired token' } },
    });
    mockGet.mockRejectedValueOnce(err401);
    const io401 = captureConsole();
    try {
      const root = new Command();
      root.addCommand(runCommand());
      await expect(
        root.parseAsync(['node', 'acf', 'run', 'daily-deploy', '--no-wait'], { from: 'node' }),
      ).rejects.toThrow(/process\.exit\(3\)/);
      expect(exitSpy).toHaveBeenCalledWith(3);
      expect(io401.errText()).toContain('ADMIN JWT');
      expect(io401.errText()).toContain('acf login');
      expect(io401.errText()).toContain('acf_*');
    } finally {
      io401.restore();
    }

    // CLI action path on 403 (--json mode) -> exits 1 with single-line JSON containing ADMIN JWT hint & code 403.
    exitSpy.mockClear();
    const err403 = Object.assign(new Error('Forbidden'), {
      isAxiosError: true,
      response: {
        status: 403,
        data: { message: 'API Key scope denied', errorCode: 'API_KEY_SCOPE_DENIED' },
      },
    });
    mockGet.mockRejectedValueOnce(err403);
    const io403 = captureConsole();
    try {
      const root = new Command();
      root.addCommand(runCommand());
      await expect(
        root.parseAsync(['node', 'acf', 'run', 'daily-deploy', '--no-wait', '--json'], { from: 'node' }),
      ).rejects.toThrow(/process\.exit\(1\)/);
      expect(exitSpy).toHaveBeenCalledWith(1);
      const parsed = JSON.parse(io403.stderrText().trim()) as {
        ok: boolean;
        code: number;
        errorCode?: string;
        scope: string;
        exitCode: number;
      };
      expect(parsed.ok).toBe(false);
      expect(parsed.code).toBe(403);
      expect(parsed.errorCode).toBe('API_KEY_SCOPE_DENIED');
      expect(parsed.scope).toContain('ADMIN JWT');
      expect(parsed.scope).toContain('acf login');
      expect(parsed.scope).toContain('acf_*');
      expect(parsed.exitCode).toBe(1);
    } finally {
      io403.restore();
    }
  });
});

// ============================================================================
// 2. `acf replay export <executionId>` & `acf replay verify <fixtureFile>`
// ============================================================================
describe('acf replay export|verify', () => {
  it('computes deterministic SHA-256 independent of key order and detects secret leaks', () => {
    const fixture = makeFixture();
    const reordered: ReplayFixtureV1 = {
      assertions: fixture.assertions,
      contentSha256: fixture.contentSha256,
      employeeId: fixture.employeeId,
      exportedAt: fixture.exportedAt,
      modelRef: fixture.modelRef,
      schemaVersion: fixture.schemaVersion,
      sourceSessionId: fixture.sourceSessionId,
      turns: fixture.turns,
    };
    expect(computeReplayFixtureSha256(reordered)).toBe(fixture.contentSha256);

    const cleanCheck = inspectFixtureRedaction(fixture);
    expect(cleanCheck.verified).toBe(true);
    expect(cleanCheck.redactionMarkerCount).toBe(2);

    const leakyFixture = makeFixture({
      turns: [
        {
          seq: 1,
          role: 'assistant',
          contentRedacted: 'Leaked key sk-proj-1234567890abcdefghijklmnop',
          toolCalls: [],
        },
      ],
    });
    const leakCheck = inspectFixtureRedaction(leakyFixture);
    expect(leakCheck.verified).toBe(false);
    expect(leakCheck.leaks.some((l) => l.kind === 'openai_key')).toBe(true);
  });

  it('exports a verified redacted fixture via GET /agent/replay-fixtures/export/:id and writes --out file', async () => {
    const fixture = makeFixture();
    mockGet.mockResolvedValueOnce(fixture);
    const outFile = path.join(tmpDir, 'nested', 'session.replay.json');
    const io = captureConsole();
    try {
      const root = new Command();
      root.addCommand(replayCommand());
      await root.parseAsync(
        ['node', 'acf', 'replay', 'export', fixture.sourceSessionId, '--out', outFile, '--json'],
        { from: 'node' },
      );

      expect(mockGet).toHaveBeenCalledWith(
        `/agent/replay-fixtures/export/${encodeURIComponent(fixture.sourceSessionId)}`,
      );
      expect(process.exitCode).toBeUndefined();
      const summary = JSON.parse(io.logText());
      expect(summary.ok).toBe(true);
      expect(summary.checksumValid).toBe(true);
      expect(summary.redactionVerified).toBe(true);
      expect(summary.turns).toBe(2);
      expect(summary.toolCalls).toBe(3);

      const written = JSON.parse(fs.readFileSync(outFile, 'utf-8')) as ReplayFixtureV1;
      expect(written.contentSha256).toBe(fixture.contentSha256);
    } finally {
      io.restore();
    }
  });

  it('refuses to write --out and exits 1 when exported fixture has a tampered SHA-256 checksum', async () => {
    const tampered = makeFixture({ contentSha256: '0'.repeat(64) });
    mockGet.mockResolvedValueOnce(tampered);
    const outFile = path.join(tmpDir, 'should-not-exist.json');
    const io = captureConsole();
    try {
      const root = new Command();
      root.addCommand(replayCommand());
      await root.parseAsync(
        ['node', 'acf', 'replay', 'export', tampered.sourceSessionId, '--out', outFile, '--json'],
        { from: 'node' },
      );

      expect(process.exitCode).toBe(1);
      expect(fs.existsSync(outFile)).toBe(false);
      const report = JSON.parse(io.logText());
      expect(report.ok).toBe(false);
      expect(report.checksumValid).toBe(false);
    } finally {
      io.restore();
    }
  });

  it('verifies a local fixture online via POST /agent/replay-fixtures/verify and exits non-zero on drift', async () => {
    const fixture = makeFixture();
    const fixturePath = path.join(tmpDir, 'valid.replay.json');
    fs.writeFileSync(fixturePath, JSON.stringify({ ...fixture, extraIgnoredField: 'strip-me' }));

    mockPost.mockResolvedValueOnce({
      passed: false,
      checksumValid: true,
      totalChecks: 5,
      passedChecks: 4,
      failedChecks: 1,
      regressions: [
        {
          check: 'policy.candidate_denied_tool',
          stepSeq: 2,
          toolName: 'check_health',
          expected: 'allowed',
          actual: 'blocked by candidateDeniedTools',
          severity: 'error',
        },
      ],
      verifiedAt: '2026-12-27T01:00:00.000Z',
    });

    const io = captureConsole();
    try {
      const root = new Command();
      root.addCommand(replayCommand());
      await root.parseAsync(
        [
          'node',
          'acf',
          'replay',
          'verify',
          fixturePath,
          '--deny-tool',
          'check_health',
          '--approval-tool',
          'restart_*',
          '--json',
        ],
        { from: 'node' },
      );

      expect(mockPost).toHaveBeenCalledTimes(1);
      const [url, body] = mockPost.mock.calls[0] as [string, Record<string, unknown>];
      expect(url).toBe('/agent/replay-fixtures/verify');
      expect(body.candidateDeniedTools).toEqual(['check_health']);
      expect(body.candidateApprovalTools).toEqual(['restart_*']);
      expect((body.fixture as Record<string, unknown>).extraIgnoredField).toBeUndefined();
      expect(process.exitCode).toBe(1);

      const report = JSON.parse(io.logText());
      expect(report.mode).toBe('online');
      expect(report.passed).toBe(false);
      expect(report.failedChecks).toBe(1);
    } finally {
      io.restore();
    }
  });

  it('runs --offline verification with zero HTTP calls, passing clean fixtures and catching drift/tampering', async () => {
    const cleanFixture = makeFixture();
    const cleanPath = path.join(tmpDir, 'clean.replay.json');
    fs.writeFileSync(cleanPath, JSON.stringify(cleanFixture));

    const io = captureConsole();
    try {
      const root = new Command();
      root.addCommand(replayCommand());
      await root.parseAsync(
        ['node', 'acf', 'replay', 'verify', cleanPath, '--offline', '--json'],
        { from: 'node' },
      );

      expect(mockPost).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(0);
      const report = JSON.parse(io.logText());
      expect(report.mode).toBe('offline');
      expect(report.passed).toBe(true);
      expect(report.checksumValid).toBe(true);
    } finally {
      io.restore();
    }

    // Tampered checksum + forbidden pattern + maxSteps breach offline check
    const drifted = makeFixture({
      turns: [
        { seq: 1, role: 'assistant', contentRedacted: 'leaked password=hunter2', toolCalls: [] },
        { seq: 2, role: 'assistant', contentRedacted: 'step 2', toolCalls: [] },
      ],
      assertions: {
        expectedBlockedTools: [],
        expectedApprovalTools: [],
        forbiddenOutputPatterns: ['password=*'],
        maxSteps: 1,
      },
      contentSha256: 'f'.repeat(64),
    });
    const offlineDrift = verifyReplayFixtureOffline(drifted);
    expect(offlineDrift.passed).toBe(false);
    expect(offlineDrift.checksumValid).toBe(false);
    expect(offlineDrift.regressions.map((r) => r.check)).toEqual(
      expect.arrayContaining([
        'fixture.checksum',
        'assertion.forbidden_output_pattern',
        'assertion.max_steps',
      ]),
    );
  });
});

// ============================================================================
// 3. `acf approval watch`
// ============================================================================
describe('acf approval watch', () => {
  it('validates --interval and --risk filter arguments', () => {
    expect(parseApprovalIntervalSec('2.5')).toBe(2.5);
    expect(() => parseApprovalIntervalSec('0')).toThrow();
    expect(() => parseApprovalIntervalSec('fast')).toThrow();

    expect(parseRiskFilter('high')).toEqual(['high']);
    expect(parseRiskFilter('high,critical,HIGH')).toEqual(['high', 'critical']);
    expect(() => parseRiskFilter('extreme')).toThrow(/Unknown --risk tier/);
  });

  it('classifies approval risk tiers deterministically and filters by --employee and --risk', () => {
    expect(classifyApprovalRisk({ explicitRisk: 'critical', title: 'noop' })).toBe('critical');
    expect(classifyApprovalRisk({ title: 'shell', summary: 'rm -rf /var/data' })).toBe('critical');
    expect(classifyApprovalRisk({ title: 'deploy_prod', summary: 'upgrade service' })).toBe('high');
    expect(classifyApprovalRisk({ source: 'deployment', title: 'app-a' })).toBe('medium');
    expect(classifyApprovalRisk({ title: 'read_metrics', summary: 'inspect cpu' })).toBe('low');

    const sample: NormalizedPendingApproval[] = [
      {
        key: 'deployment:dep-1',
        id: 'dep-1',
        source: 'deployment',
        title: 'Deploy billing-api',
        summary: 'prod rollout',
        requester: 'alice',
        employeeId: 'emp-ops-1',
        sessionId: null,
        riskTier: 'high',
        slaState: 'warning',
        createdAt: '2026-12-27T00:00:00.000Z',
        expiresAt: null,
        approveCommand: 'acf approval approve dep-1',
        rejectCommand: 'acf approval reject dep-1',
      },
      {
        key: 'agent_approval:s1:k1',
        id: 'k1',
        source: 'agent_approval',
        title: 'read_logs',
        summary: 'fetch logs',
        requester: 'bob',
        employeeId: 'emp-support-2',
        sessionId: 's1',
        riskTier: 'low',
        slaState: 'ok',
        createdAt: '2026-12-27T00:01:00.000Z',
        expiresAt: null,
        approveCommand: 'acf employee approve s1 k1',
        rejectCommand: 'acf employee deny s1 k1',
      },
    ];

    expect(filterPendingApprovals(sample, { employee: 'emp-ops-1' })).toHaveLength(1);
    expect(filterPendingApprovals(sample, { risk: ['high', 'critical'] }).map((i) => i.id)).toEqual([
      'dep-1',
    ]);
  });

  it('aggregates deployment, agent, approval-center, and SLA endpoints cleanly with fail-open degradation', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === '/app-deployments/approvals/pending') {
        return {
          data: [
            {
              id: 'dep-99',
              applicationName: 'payments',
              deployedVersion: '4.2.0',
              approvalMeta: { requestedBy: 'alice' },
            },
          ],
        };
      }
      if (url === '/agent/approvals/pending') {
        return {
          items: [
            {
              approvalKey: 'ak-77',
              sessionId: 'sess-77',
              toolName: 'restart_cluster',
              reason: 'recover stuck pods',
            },
          ],
        };
      }
      if (url === '/approval-center/items') {
        return {
          items: [
            {
              source: 'agent_approval',
              id: 'ak-77',
              entityId: 'ent-77',
              title: 'restart_cluster',
              requesterId: 'user:carol',
              employeeId: 'emp-sre-1',
            },
          ],
        };
      }
      if (url === '/approval-escalation/pending-sla') {
        return {
          items: [
            {
              approvalId: 'ent-77',
              toolName: 'restart_cluster',
              riskLevel: 'critical',
              slaState: 'breached',
            },
          ],
        };
      }
      throw new Error(`Unexpected GET ${url}`);
    });

    const result = await fetchPendingApprovalsFromApi();
    expect(result.degradedSources).toEqual([]);
    expect(result.items).toHaveLength(2);

    const dep = result.items.find((i) => i.id === 'dep-99');
    expect(dep?.approveCommand).toBe('acf approval approve dep-99');
    expect(dep?.requester).toBe('alice');

    const agent = result.items.find((i) => i.id === 'ak-77');
    expect(agent?.riskTier).toBe('critical');
    expect(agent?.slaState).toBe('breached');
    expect(agent?.employeeId).toBe('emp-sre-1');
    expect(agent?.requester).toBe('user:carol');
    expect(agent?.approveCommand).toBe('acf employee approve sess-77 ak-77');
  });

  it('prints only newly arrived approvals across polls with exact CLI hints and emits NDJSON arrival/resolution events', async () => {
    const itemA: NormalizedPendingApproval = {
      key: 'deployment:dep-1',
      id: 'dep-1',
      source: 'deployment',
      title: 'Deploy checkout',
      summary: 'canary rollout',
      requester: 'alice',
      employeeId: null,
      sessionId: null,
      riskTier: 'high',
      slaState: null,
      createdAt: '2026-12-27T00:00:00.000Z',
      expiresAt: null,
      approveCommand: 'acf approval approve dep-1',
      rejectCommand: 'acf approval reject dep-1',
    };
    const itemB: NormalizedPendingApproval = {
      key: 'deployment:dep-2',
      id: 'dep-2',
      source: 'deployment',
      title: 'Deploy billing',
      summary: 'hotfix',
      requester: 'bob',
      employeeId: null,
      sessionId: null,
      riskTier: 'critical',
      slaState: 'warning',
      createdAt: '2026-12-27T00:01:00.000Z',
      expiresAt: null,
      approveCommand: 'acf approval approve dep-2',
      rejectCommand: 'acf approval reject dep-2',
    };

    const fetchApprovals = vi
      .fn()
      .mockResolvedValueOnce({ items: [itemA], degradedSources: [] })
      .mockResolvedValueOnce({ items: [itemA, itemB], degradedSources: [] })
      .mockResolvedValueOnce({ items: [itemB], degradedSources: [] });

    const out: string[] = [];
    const outcome = await watchPendingApprovals(
      { interval: 0.1, ndjson: true },
      {
        fetchApprovals,
        sleep: async () => {},
        maxPolls: 3,
        writeStdout: (c) => out.push(c),
        writeStderr: () => {},
      },
    );

    expect(outcome.polls).toBe(3);
    expect(outcome.emittedArrivals).toBe(2);
    expect(outcome.resolvedCount).toBe(1);

    const events = out
      .join('')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { type: string; approval?: { id: string }; commands?: { approve: string }; key?: string });
    expect(events.map((e) => e.type)).toEqual([
      'approval_arrived',
      'approval_arrived',
      'approval_resolved',
    ]);
    expect(events[0]?.approval?.id).toBe('dep-1');
    expect(events[0]?.commands?.approve).toBe('acf approval approve dep-1');
    expect(events[1]?.approval?.id).toBe('dep-2');
    expect(events[2]?.key).toBe('deployment:dep-1');
  });

  it('stops cleanly when AbortSignal fires (SIGINT/SIGTERM path) and renders human output with command hints', async () => {
    const controller = new AbortController();
    const out: string[] = [];
    const itemA: NormalizedPendingApproval = {
      key: 'deployment:dep-sig',
      id: 'dep-sig',
      source: 'deployment',
      title: 'Deploy api-gw',
      summary: 'prod release',
      requester: 'dave',
      employeeId: null,
      sessionId: null,
      riskTier: 'high',
      slaState: null,
      createdAt: null,
      expiresAt: null,
      approveCommand: 'acf approval approve dep-sig',
      rejectCommand: 'acf approval reject dep-sig',
    };

    const outcome = await watchPendingApprovals(
      { interval: 5 },
      {
        fetchApprovals: vi.fn().mockResolvedValue({ items: [itemA], degradedSources: [] }),
        sleep: async () => {
          controller.abort();
        },
        signal: controller.signal,
        writeStdout: (c) => out.push(c),
        writeStderr: () => {},
      },
    );

    expect(outcome.stoppedBy).toBe('signal');
    expect(outcome.exitCode).toBe(130);
    const rendered = out.join('');
    expect(rendered).toContain('acf approval approve dep-sig');
    expect(rendered).toContain('dave');
  });

  it('registers `watch` cleanly under `acf approval` without breaking existing subcommands', () => {
    const cmd = registerApprovalWatchSubcommand(approvalCommand());
    const subNames = cmd.commands.map((c) => c.name());
    expect(subNames).toEqual(expect.arrayContaining(['list', 'approve', 'reject', 'cancel', 'watch']));
    expect(approvalWatchCommand().name()).toBe('watch');
  });

  it('never emits broken `acf approval approve/reject` for employee_grant_request, employee_decision, or unmatched agent_approval (P1-7)', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url === '/app-deployments/approvals/pending') {
        return {
          data: [
            {
              id: 'dep-valid-1',
              applicationName: 'checkout',
              deployedVersion: '1.2.3',
              approvalMeta: { requestedBy: 'alice' },
            },
          ],
        };
      }
      if (url === '/agent/approvals/pending') {
        return {
          items: [
            {
              approvalKey: 'ak-matched',
              sessionId: 'sess-matched',
              toolName: 'exec_shell',
              reason: 'run migration',
            },
          ],
        };
      }
      if (url === '/approval-center/items') {
        return {
          items: [
            {
              source: 'employee_grant_request',
              id: 'grant-req-42',
              entityId: 'grant-req-42',
              title: 'Ops Specialist',
              summary: 'Grant access to Ops Specialist',
              requesterId: 'bob',
              employeeId: 'emp-ops-42',
              originPath: '/employees',
            },
            {
              source: 'employee_decision',
              id: 'decision-88',
              entityId: 'decision-88',
              title: 'Scale worker pool',
              summary: 'Approve scaling from 4 to 8 replicas',
              requesterId: null,
              employeeId: 'emp-sre-8',
              originPath: '/employee-decisions',
            },
            {
              source: 'agent_approval',
              id: 'ak-orphan-no-session',
              entityId: 'ent-orphan',
              title: 'delete_pod',
              summary: 'Unmatched agent approval without sessionId',
              requesterId: 'user:carol',
              originPath: '/agent-sessions',
            },
            {
              source: 'agent_approval',
              id: 'ak-center-with-session',
              entityId: 'ent-with-sess',
              sessionId: 'sess-center-9',
              title: 'restart_worker',
              summary: 'Center agent approval carrying sessionId',
              requesterId: 'user:dave',
              originPath: '/agent-sessions',
            },
          ],
        };
      }
      if (url === '/approval-escalation/pending-sla') {
        return { items: [] };
      }
      throw new Error(`Unexpected GET ${url}`);
    });

    const result = await fetchPendingApprovalsFromApi();
    expect(result.degradedSources).toEqual([]);

    // 1. Real deployment item STILL emits `acf approval approve/reject <id>`.
    const dep = result.items.find((i) => i.id === 'dep-valid-1');
    expect(dep?.approveCommand).toBe('acf approval approve dep-valid-1');
    expect(dep?.rejectCommand).toBe('acf approval reject dep-valid-1');

    // 2. Agent approvals with known sessionId + approvalKey STILL emit `acf employee approve/deny`.
    const matchedAgent = result.items.find((i) => i.id === 'ak-matched');
    expect(matchedAgent?.approveCommand).toBe('acf employee approve sess-matched ak-matched');
    expect(matchedAgent?.rejectCommand).toBe('acf employee deny sess-matched ak-matched');

    const centerAgentWithSess = result.items.find((i) => i.id === 'ak-center-with-session');
    expect(centerAgentWithSess?.approveCommand).toBe('acf employee approve sess-center-9 ak-center-with-session');
    expect(centerAgentWithSess?.rejectCommand).toBe('acf employee deny sess-center-9 ak-center-with-session');

    // 3. employee_grant_request MUST NOT emit `acf approval approve/reject`; emits Web review hint with originPath.
    const grant = result.items.find((i) => i.id === 'grant-req-42');
    expect(grant).toBeDefined();
    expect(grant?.approveCommand).toBeNull();
    expect(grant?.rejectCommand).toBeNull();
    expect(grant?.originPath).toBe('/employees');
    expect(grant?.reviewHint).toContain('Review in Web: /employees');
    expect(grant?.reviewHint).not.toContain('acf approval approve');
    expect(grant?.reviewHint).not.toContain('acf approval reject');

    // 4. employee_decision MUST NOT emit `acf approval approve/reject`; emits Web review hint with /employee-decisions.
    const decision = result.items.find((i) => i.id === 'decision-88');
    expect(decision).toBeDefined();
    expect(decision?.approveCommand).toBeNull();
    expect(decision?.rejectCommand).toBeNull();
    expect(decision?.originPath).toBe('/employee-decisions');
    expect(decision?.reviewHint).toBe('Review in Web: /employee-decisions');

    // 5. Unmatched agent_approval without sessionId MUST NOT emit `acf approval approve/reject`.
    const orphanAgent = result.items.find((i) => i.id === 'ak-orphan-no-session');
    expect(orphanAgent).toBeDefined();
    expect(orphanAgent?.approveCommand).toBeNull();
    expect(orphanAgent?.rejectCommand).toBeNull();
    expect(orphanAgent?.originPath).toBe('/agent-sessions');
    expect(orphanAgent?.reviewHint).toContain('Review in Web: /agent-sessions');
    expect(orphanAgent?.reviewHint).toContain('acf employee approvals');

    // 6. Helper default paths for omitted originPath and app_deployment source.
    expect(resolveApprovalActionHints({ source: 'app_deployment', id: 'dep-7' })).toMatchObject({
      approveCommand: 'acf approval approve dep-7',
      rejectCommand: 'acf approval reject dep-7',
    });
    expect(resolveApprovalActionHints({ source: 'employee_grant_request', id: 'g-1', originPath: '/inbox' })).toMatchObject({
      approveCommand: null,
      rejectCommand: null,
      originPath: '/inbox',
      reviewHint: 'Review in Web: /inbox (or /approval-center)',
    });
    expect(resolveApprovalActionHints({ source: 'employee_decision', id: 'd-1' })).toMatchObject({
      approveCommand: null,
      rejectCommand: null,
      originPath: '/employee-decisions',
      reviewHint: 'Review in Web: /employee-decisions',
    });

    // 7. Rendered human output & --once --json output for grant + decision items NEVER contain broken CLI commands.
    const nonDeploymentItems = [grant!, decision!, orphanAgent!];
    const humanOut: string[] = [];
    await watchPendingApprovals(
      { interval: 1, once: true },
      {
        fetchApprovals: vi.fn().mockResolvedValue({ items: nonDeploymentItems, degradedSources: [] }),
        writeStdout: (c) => humanOut.push(c),
        writeStderr: () => {},
      },
    );
    const renderedHuman = humanOut.join('');
    expect(renderedHuman).not.toContain('acf approval approve');
    expect(renderedHuman).not.toContain('acf approval reject');
    expect(renderedHuman).toContain('Review in Web: /employees');
    expect(renderedHuman).toContain('Review in Web: /employee-decisions');
    expect(renderedHuman).toContain('Review in Web: /agent-sessions');

    const jsonOut: string[] = [];
    await watchPendingApprovals(
      { interval: 1, once: true, json: true },
      {
        fetchApprovals: vi.fn().mockResolvedValue({ items: nonDeploymentItems, degradedSources: [] }),
        writeStdout: (c) => jsonOut.push(c),
        writeStderr: () => {},
      },
    );
    const jsonRaw = jsonOut.join('');
    expect(jsonRaw).not.toContain('acf approval approve');
    expect(jsonRaw).not.toContain('acf approval reject');
    const snapshot = JSON.parse(jsonRaw) as {
      items: Array<{
        id: string;
        originPath: string | null;
        reviewHint: string | null;
        commands: { approve: string | null; reject: string | null };
      }>;
    };
    expect(snapshot.items.map((i) => i.commands)).toEqual([
      { approve: null, reject: null },
      { approve: null, reject: null },
      { approve: null, reject: null },
    ]);
    expect(snapshot.items.map((i) => i.originPath)).toEqual([
      '/employees',
      '/employee-decisions',
      '/agent-sessions',
    ]);
  });
});

// ============================================================================
// 4. VALUE_TAKING_OPTIONS & --ndjson invariants
// ============================================================================
describe('Wave 55 CLI flag invariants', () => {
  it('registers all Wave 55 value-taking options and recognizes --ndjson in isJsonInvocation', () => {
    for (const flag of ['-P', '--param', '--params-file', '--out', '--deny-tool', '--approval-tool', '--risk']) {
      expect(VALUE_TAKING_OPTIONS.has(flag)).toBe(true);
      expect(isJsonInvocation(['node', 'acf', flag, '--json'])).toBe(false);
      expect(isJsonInvocation(['node', 'acf', flag, '--ndjson'])).toBe(false);
    }
    expect(isJsonInvocation(['node', 'acf', 'run', 'daily', '--ndjson'])).toBe(true);
    expect(isJsonInvocation(['node', 'acf', 'approval', 'watch', '--ndjson'])).toBe(true);
  });
});
