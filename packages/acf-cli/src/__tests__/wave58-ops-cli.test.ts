// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1135 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 58 CLI-1 tests:
 *   1. `acf trace` (`list`, `show`, `export`) — `/metrics/genai-traces` + `payloadSha256` tamper guard
 *   2. `acf shift` (`coverage`, `handoff`) — `/shift-roster/*` + `contentSha256` tamper guard
 *   3. `acf drift` (`check`, `compare`) — `/health/config-drift/*` + baseline file & CI gates
 *   4. `acf profile-session` (`<sessionId>`, `--export`) — `/agent/session-profiler/*` + `profileSha256`/`markdownSha256` tamper guard
 *   5. `VALUE_TAKING_OPTIONS`, `Examples:` help coverage, URL encoding, and spotless `--json` stdout invariants.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Command, CommanderError } from 'commander';

const { mockGet, mockPost, fd2 } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockPost: vi.fn(),
  fd2: { sink: null as string[] | null },
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    writeSync: (
      fd: number,
      data: string | NodeJS.ArrayBufferView,
      ...rest: unknown[]
    ) => {
      if (fd === 2 && fd2.sink !== null) {
        const text =
          typeof data === 'string'
            ? data
            : Buffer.from(
                data.buffer,
                data.byteOffset,
                data.byteLength,
              ).toString('utf8');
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

import { program } from '../index.js';
import {
  computeTracePayloadSha256,
  traceCommand,
  verifyTracePayloadChecksum,
  type GenAiOtlpExportResponseDto,
  type GenAiTraceDetailResponseDto,
  type GenAiTraceListResponseDto,
} from '../commands/trace.js';
import {
  computeShiftHandoffSha256,
  shiftCommand,
  verifyShiftHandoffChecksum,
  type ShiftCoverageResponseDto,
  type ShiftHandoffBriefDto,
} from '../commands/shift.js';
import {
  driftCommand,
  type ConfigDriftCompareResponseDto,
  type ConfigDriftReportDto,
} from '../commands/drift.js';
import {
  computeSessionProfileMarkdownSha256,
  computeSessionProfileSha256,
  profileSessionCommand,
  verifySessionProfileChecksum,
  verifySessionProfileExportChecksum,
  type SessionProfileExportResponseDto,
  type SessionProfileResponseDto,
} from '../commands/profile-session.js';
import { isJsonInvocation, VALUE_TAKING_OPTIONS } from '../ui.js';

function captureConsole() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const logs: string[] = [];
  const errs: string[] = [];
  fd2.sink = stderr;

  const outSpy = vi
    .spyOn(process.stdout, 'write')
    .mockImplementation(((chunk: unknown) => {
      stdout.push(String(chunk));
      return true;
    }) as never);
  const errSpy = vi
    .spyOn(process.stderr, 'write')
    .mockImplementation(((chunk: unknown) => {
      stderr.push(String(chunk));
      return true;
    }) as never);
  const logSpy = vi
    .spyOn(console, 'log')
    .mockImplementation((...args: unknown[]) => {
      logs.push(args.map((a) => String(a)).join(' '));
    });
  const consoleErrSpy = vi
    .spyOn(console, 'error')
    .mockImplementation((...args: unknown[]) => {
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

function makeRoot(sub: Command): Command {
  const root = new Command('acf');
  const applyOverride = (c: Command) => {
    c.exitOverride();
    c.configureOutput({
      writeOut: () => {},
      writeErr: () => {},
      outputError: () => {},
    });
    for (const child of c.commands) applyOverride(child);
  };
  root.addCommand(sub);
  applyOverride(root);
  return root;
}

function makeOtlpExport(
  overrides: Partial<GenAiOtlpExportResponseDto> = {},
): GenAiOtlpExportResponseDto {
  const payload = overrides.payload ?? {
    resourceSpans: [
      {
        schemaUrl: 'https://opentelemetry.io/schemas/1.29.0',
        resource: {
          attributes: [
            { key: 'service.name', value: { stringValue: 'autocodeflow-admin-api' } },
          ],
        },
        scopeSpans: [
          {
            scope: { name: 'acf.genai', version: '1.0.0' },
            spans: [
              {
                traceId: '0123456789abcdef0123456789abcdef',
                spanId: '0123456789abcdef',
                name: 'chat gpt-4o',
                kind: 3,
                startTimeUnixNano: '1766812800000000000',
                endTimeUnixNano: '1766812801200000000',
              },
            ],
          },
        ],
      },
    ],
  };
  return {
    format: 'otlp/json',
    specVersion: '1.29.0',
    exportedAt: '2026-12-27T06:00:00.000Z',
    traceCount: 1,
    spanCount: 1,
    synthesizedSample: false,
    payloadSha256: overrides.payloadSha256 ?? computeTracePayloadSha256(payload),
    payload,
    ...overrides,
  };
}

function makeShiftHandoff(
  overrides: Partial<ShiftHandoffBriefDto> = {},
): ShiftHandoffBriefDto {
  const markdown =
    overrides.summaryMarkdown ??
    '# Shift Handoff Brief\n\n- Incoming: Alice SRE\n- Risk: medium\n- Open Incidents: 1\n';
  return {
    id: '11111111-1111-4111-8111-111111111111',
    persisted: true,
    projectId: null,
    outgoingEmployeeId: '22222222-2222-4222-8222-222222222222',
    outgoingEmployeeName: 'Bob Ops',
    incomingEmployeeId: '33333333-3333-4333-8333-333333333333',
    incomingEmployeeName: 'Alice SRE',
    windowHours: 12,
    riskLevel: 'medium',
    summaryMarkdown: markdown,
    briefJson: {
      schemaVersion: 'shift-handoff-brief.v1',
      generatedAt: '2026-12-27T06:00:00.000Z',
      windowHours: 12,
      riskLevel: 'medium',
    },
    contentSha256: overrides.contentSha256 ?? computeShiftHandoffSha256(markdown),
    createdBy: 1,
    createdAt: '2026-12-27T06:00:00.000Z',
    ...overrides,
  };
}

function makeSessionProfile(
  overrides: Partial<SessionProfileResponseDto> = {},
): SessionProfileResponseDto {
  const base = {
    schemaVersion: 'acf-session-profile/v1',
    session: {
      sessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      kind: 'employee',
      status: 'completed',
      title: 'Production triage run',
      startedAt: '2026-12-27T05:00:00.000Z',
      finishedAt: '2026-12-27T05:00:12.400Z',
      createdAt: '2026-12-27T05:00:00.000Z',
    },
    summary: {
      totalDurationMs: 12400,
      llmDurationMs: 4200,
      toolDurationMs: 7400,
      approvalWaitMs: 600,
      retryGapMs: 200,
      spanCount: 6,
      llmTurnCount: 2,
      toolCallCount: 3,
      toolErrorCount: 1,
      approvalWaitCount: 1,
      retryGapCount: 0,
      totalTokensIn: 8200,
      totalTokensOut: 1450,
      totalCacheReadTokens: 5100,
      overallCacheHitPct: 62.2,
      totalCostMicroUsd: 24500,
      bottleneckToolName: 'kubectl_logs',
      bottleneckToolSharePct: 68.5,
      usageLedgerAvailable: true,
    },
    spans: [
      {
        spanId: 'span-1',
        parentId: null,
        lane: 'llm_turn',
        label: 'Turn #1',
        stepSeq: 1,
        status: 'ok',
        offsetMs: 0,
        durationMs: 2100,
        shareOfTotalPct: 16.9,
        tokensIn: 4000,
        tokensOut: 700,
        cacheReadTokens: 2500,
        costMicroUsd: 12000,
        provider: 'openai',
        model: 'gpt-4o',
      },
    ],
    toolBottlenecks: [
      {
        toolName: 'kubectl_logs',
        tier: 'read',
        callCount: 2,
        errorCount: 1,
        errorRatePct: 50,
        totalMs: 5070,
        avgMs: 2535,
        p95Ms: 3900,
        maxMs: 3900,
        shareOfToolTimePct: 68.5,
      },
    ],
    tokenCurve: [
      {
        stepSeq: 1,
        tokensIn: 4000,
        cumulativeTokensIn: 4000,
        tokensOut: 700,
        cumulativeTokensOut: 700,
        cacheReadTokens: 2500,
        cacheHitPct: 62.5,
        costMicroUsd: 12000,
        cumulativeCostMicroUsd: 12000,
        provider: 'openai',
        model: 'gpt-4o',
      },
    ],
    optimizationHints: [
      {
        code: 'high_retry_tool',
        severity: 'warn',
        title: 'kubectl_logs had 50% error rate',
        detail: '1 of 2 calls failed',
        recommendation: 'Add namespace filter before fetching pod logs',
        evidence: { toolName: 'kubectl_logs', errorRatePct: 50 },
      },
    ],
    degradedSources: [],
    ...overrides,
  };
  const profileSha256 =
    overrides.profileSha256 ?? computeSessionProfileSha256(base);
  return {
    ...base,
    profileSha256,
    generatedAt: overrides.generatedAt ?? '2026-12-27T06:00:00.000Z',
  };
}

function makeSessionProfileExport(
  profile: SessionProfileResponseDto,
  overrides: Partial<SessionProfileExportResponseDto> = {},
): SessionProfileExportResponseDto {
  const markdown =
    overrides.markdown ??
    `# Session Profile Report\n\nProfile SHA-256: \`${profile.profileSha256}\`\n`;
  return {
    schemaVersion: 'acf-session-profile-export/v1',
    sessionId: profile.session.sessionId,
    filename: `session-profile-${profile.session.sessionId.slice(0, 8)}.md`,
    profileSha256: overrides.profileSha256 ?? profile.profileSha256,
    markdownSha256:
      overrides.markdownSha256 ?? computeSessionProfileMarkdownSha256(markdown),
    markdown,
    session: profile.session,
    summary: profile.summary,
    toolBottlenecks: profile.toolBottlenecks,
    tokenCurve: profile.tokenCurve,
    optimizationHints: profile.optimizationHints,
    degradedSources: profile.degradedSources,
    exportedAt: '2026-12-27T06:00:05.000Z',
    ...overrides,
  };
}

let tempDir: string;
const origArgv = process.argv;

beforeEach(() => {
  vi.clearAllMocks();
  process.exitCode = undefined;
  process.argv = ['node', 'acf'];
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-wave58-cli-'));
});

afterEach(() => {
  process.argv = origArgv;
  process.exitCode = undefined;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

// ============================================================================
// 1. `acf trace` (list, show, export + payloadSha256 tamper guard)
// ============================================================================
describe('acf trace', () => {
  it('trace list passes filters and emits spotless JSON with --json', async () => {
    const response: GenAiTraceListResponseDto = {
      items: [
        {
          traceId: '0123456789abcdef0123456789abcdef',
          rootOperation: 'chat',
          rootSpanName: 'chat gpt-4o',
          system: 'openai',
          model: 'gpt-4o',
          sessionId: 'sess-1',
          employeeId: 'emp-1',
          status: 'ok',
          totalDurationMs: 1240,
          spanCount: 4,
          totalTokensIn: 1200,
          totalTokensOut: 340,
          cacheReadTokens: 400,
          cacheCreationTokens: 0,
          totalCostMicroUsd: 5200,
          errorCount: 0,
          startedAt: '2026-12-27T05:55:00.000Z',
          endedAt: '2026-12-27T05:55:01.240Z',
        },
      ],
      total: 1,
      ringSize: 1,
      ringCapacity: 500,
      truncated: false,
    };
    mockGet.mockResolvedValueOnce(response);

    const cap = captureConsole();
    try {
      process.argv = [
        'node',
        'acf',
        'trace',
        'list',
        '--model',
        'gpt-4o',
        '--operation',
        'chat',
        '--limit',
        '15',
        '--json',
      ];
      await makeRoot(traceCommand()).parseAsync(process.argv, { from: 'node' });

      expect(mockGet).toHaveBeenCalledWith('/metrics/genai-traces', {
        limit: 15,
        model: 'gpt-4o',
        operation: 'chat',
      });
      const parsed = JSON.parse(cap.logText()) as GenAiTraceListResponseDto;
      expect(parsed.items).toHaveLength(1);
      expect(parsed.items[0].traceId).toBe('0123456789abcdef0123456789abcdef');
      expect(cap.stdoutText()).toBe('');
      expect(cap.errText()).toBe('');
    } finally {
      cap.restore();
    }
  });

  it('trace show URL-encodes traceId and renders span waterfall', async () => {
    const detail: GenAiTraceDetailResponseDto = {
      traceId: 'trace/with spaces',
      rootOperation: 'chat',
      rootSpanName: 'chat claude-3-7',
      system: 'anthropic',
      model: 'claude-3-7',
      sessionId: 'sess-9',
      employeeId: null,
      status: 'error',
      startedAt: '2026-12-27T05:50:00.000Z',
      endedAt: '2026-12-27T05:50:02.100Z',
      totalDurationMs: 2100,
      spanCount: 2,
      maxDepth: 1,
      criticalPathSpanIds: ['sp-1', 'sp-2'],
      criticalPathDurationMs: 2100,
      totalTokensIn: 3000,
      totalTokensOut: 500,
      cacheReadTokens: 1000,
      cacheCreationTokens: 200,
      totalCostMicroUsd: 9800,
      errorCount: 1,
      roots: [],
      spans: [
        {
          spanId: 'sp-1',
          parentSpanId: null,
          traceId: 'trace/with spaces',
          name: 'chat claude-3-7',
          operation: 'chat',
          kind: 'CLIENT',
          status: 'ok',
          system: 'anthropic',
          requestModel: 'claude-3-7',
          responseModel: 'claude-3-7',
          sessionId: 'sess-9',
          employeeId: null,
          toolName: null,
          errorMessage: null,
          startTimeMs: 0,
          endTimeMs: 2100,
          startedAt: '2026-12-27T05:50:00.000Z',
          endedAt: '2026-12-27T05:50:02.100Z',
          offsetMs: 0,
          durationMs: 2100,
          depth: 0,
          selfMs: 900,
          criticalPath: true,
          tokensIn: 3000,
          tokensOut: 500,
          cacheReadTokens: 1000,
          cacheCreationTokens: 200,
          costMicroUsd: 9800,
          attributes: {},
        },
        {
          spanId: 'sp-2',
          parentSpanId: 'sp-1',
          traceId: 'trace/with spaces',
          name: 'execute_tool',
          operation: 'execute_tool',
          kind: 'INTERNAL',
          status: 'error',
          system: 'anthropic',
          requestModel: null,
          responseModel: null,
          sessionId: 'sess-9',
          employeeId: null,
          toolName: 'pg_query',
          errorMessage: 'connection refused',
          startTimeMs: 900,
          endTimeMs: 2100,
          startedAt: '2026-12-27T05:50:00.900Z',
          endedAt: '2026-12-27T05:50:02.100Z',
          offsetMs: 900,
          durationMs: 1200,
          depth: 1,
          selfMs: 1200,
          criticalPath: true,
          tokensIn: 0,
          tokensOut: 0,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          costMicroUsd: 0,
          attributes: {},
        },
      ],
    };
    mockGet.mockResolvedValueOnce(detail);

    const cap = captureConsole();
    try {
      await makeRoot(traceCommand()).parseAsync(
        ['node', 'acf', 'trace', 'show', 'trace/with spaces'],
        { from: 'node' },
      );

      expect(mockGet).toHaveBeenCalledWith(
        '/metrics/genai-traces/trace%2Fwith%20spaces',
      );
      expect(cap.logText()).toContain('pg_query');
      expect(cap.logText()).toContain('connection refused');
    } finally {
      cap.restore();
    }
  });

  it('trace export verifies payloadSha256 and writes canonical OTLP JSON matching SHA-256', async () => {
    const exported = makeOtlpExport();
    mockPost.mockResolvedValueOnce(exported);
    const outFile = path.join(tempDir, 'nested', 'traces.otlp.json');

    const cap = captureConsole();
    try {
      process.argv = [
        'node',
        'acf',
        'trace',
        'export',
        '--trace',
        '0123456789abcdef0123456789abcdef',
        '-o',
        outFile,
        '--json',
      ];
      await makeRoot(traceCommand()).parseAsync(process.argv, { from: 'node' });

      expect(mockPost).toHaveBeenCalledWith('/metrics/genai-traces/export-otlp', {
        limit: 20,
        traceId: '0123456789abcdef0123456789abcdef',
      });
      expect(process.exitCode).toBeUndefined();
      expect(fs.existsSync(outFile)).toBe(true);
      const written = fs.readFileSync(outFile, 'utf-8');
      expect(
        verifyTracePayloadChecksum(JSON.parse(written), exported.payloadSha256).valid,
      ).toBe(true);

      const summary = JSON.parse(cap.logText()) as {
        ok: boolean;
        checksumValid: boolean;
        payloadSha256: string;
        out: string;
      };
      expect(summary.ok).toBe(true);
      expect(summary.checksumValid).toBe(true);
      expect(summary.payloadSha256).toBe(exported.payloadSha256);
      expect(summary.out).toBe(outFile);
    } finally {
      cap.restore();
    }
  });

  it('trace export REFUSES to write --out and sets exitCode 1 when payloadSha256 is tampered', async () => {
    const tampered = makeOtlpExport({
      payloadSha256: 'f'.repeat(64),
    });
    mockPost.mockResolvedValueOnce(tampered);
    const outFile = path.join(tempDir, 'tampered.otlp.json');

    const cap = captureConsole();
    try {
      process.argv = [
        'node',
        'acf',
        'trace',
        'export',
        '--out',
        outFile,
        '--json',
      ];
      await makeRoot(traceCommand()).parseAsync(process.argv, { from: 'node' });

      expect(process.exitCode).toBe(1);
      expect(fs.existsSync(outFile)).toBe(false);
      const failure = JSON.parse(cap.logText()) as {
        ok: boolean;
        checksumValid: boolean;
      };
      expect(failure.ok).toBe(false);
      expect(failure.checksumValid).toBe(false);
    } finally {
      cap.restore();
    }
  });

  it('trace list rejects invalid --operation with CommanderError (exit 2)', async () => {
    await expect(
      makeRoot(traceCommand()).parseAsync(
        ['node', 'acf', 'trace', 'list', '--operation', 'invalid_op'],
        { from: 'node' },
      ),
    ).rejects.toBeInstanceOf(CommanderError);
  });
});

// ============================================================================
// 2. `acf shift` (coverage, handoff + contentSha256 tamper guard)
// ============================================================================
describe('acf shift', () => {
  it('shift coverage renders 7x24 matrix & employee load and emits clean --json', async () => {
    const report: ShiftCoverageResponseDto = {
      targetTimezone: 'Asia/Shanghai',
      roleSlotFilter: 'primary_oncall',
      projectId: 'proj-1',
      referenceWeekStartIso: '2026-12-27T00:00:00.000Z',
      totalHours: 168,
      coveredHours: 144,
      uncoveredHours: 24,
      overlapHours: 8,
      coveragePct: 85.7,
      activeShiftCount: 3,
      cells: [
        { slotIndex: 0, dayOfWeek: 0, hour: 0, status: 'covered', shiftCount: 1, shifts: [] },
        { slotIndex: 1, dayOfWeek: 0, hour: 1, status: 'overlap', shiftCount: 2, shifts: [] },
        { slotIndex: 2, dayOfWeek: 0, hour: 2, status: 'uncovered', shiftCount: 0, shifts: [] },
      ],
      gapRanges: [{ startSlot: 2, endSlot: 5, hours: 4, label: 'Sun 02:00-06:00' }],
      overlapRanges: [],
      employeeLoads: [
        {
          employeeId: 'emp-1',
          employeeName: 'Alice SRE',
          hoursPerWeek: 64,
          shiftCount: 2,
          roleSlots: ['primary_oncall'],
          overloadWarning: true,
        },
      ],
      overloadedEmployeeIds: ['emp-1'],
      generatedAt: '2026-12-27T06:00:00.000Z',
    };
    mockGet.mockResolvedValueOnce(report);

    const cap = captureConsole();
    try {
      process.argv = [
        'node',
        'acf',
        'shift',
        'coverage',
        '--project',
        'proj-1',
        '--timezone',
        'Asia/Shanghai',
        '--role-slot',
        'primary_oncall',
        '--json',
      ];
      await makeRoot(shiftCommand()).parseAsync(process.argv, { from: 'node' });

      expect(mockGet).toHaveBeenCalledWith('/shift-roster/coverage', {
        projectId: 'proj-1',
        timezone: 'Asia/Shanghai',
        roleSlot: 'primary_oncall',
      });
      const parsed = JSON.parse(cap.logText()) as ShiftCoverageResponseDto;
      expect(parsed.coveragePct).toBe(85.7);
      expect(parsed.overloadedEmployeeIds).toEqual(['emp-1']);
      expect(cap.stdoutText()).toBe('');
    } finally {
      cap.restore();
    }
  });

  it('shift handoff verifies contentSha256 and writes exact Markdown bytes to --out', async () => {
    const brief = makeShiftHandoff();
    mockPost.mockResolvedValueOnce(brief);
    const outFile = path.join(tempDir, 'handoff.md');

    const cap = captureConsole();
    try {
      process.argv = [
        'node',
        'acf',
        'shift',
        'handoff',
        '--incoming',
        brief.incomingEmployeeId,
        '--outgoing',
        brief.outgoingEmployeeId!,
        '--hours',
        '24',
        '--persist',
        '-o',
        outFile,
        '--json',
      ];
      await makeRoot(shiftCommand()).parseAsync(process.argv, { from: 'node' });

      expect(mockPost).toHaveBeenCalledWith('/shift-roster/handoff-briefs/generate', {
        incomingEmployeeId: brief.incomingEmployeeId,
        outgoingEmployeeId: brief.outgoingEmployeeId,
        windowHours: 24,
        persist: true,
      });
      expect(process.exitCode).toBeUndefined();
      const written = fs.readFileSync(outFile, 'utf-8');
      expect(written).toBe(brief.summaryMarkdown);
      expect(verifyShiftHandoffChecksum(written, brief.contentSha256).valid).toBe(true);

      const outJson = JSON.parse(cap.logText()) as {
        ok: boolean;
        checksumValid: boolean;
        persisted: boolean;
        contentSha256: string;
      };
      expect(outJson.ok).toBe(true);
      expect(outJson.checksumValid).toBe(true);
      expect(outJson.persisted).toBe(true);
      expect(outJson.contentSha256).toBe(brief.contentSha256);
    } finally {
      cap.restore();
    }
  });

  it('shift handoff REFUSES to write --out and sets exitCode 1 when contentSha256 is tampered', async () => {
    const tampered = makeShiftHandoff({
      contentSha256: 'a'.repeat(64),
    });
    mockPost.mockResolvedValueOnce(tampered);
    const outFile = path.join(tempDir, 'tampered-handoff.md');

    const cap = captureConsole();
    try {
      process.argv = [
        'node',
        'acf',
        'shift',
        'handoff',
        '--incoming',
        tampered.incomingEmployeeId,
        '--out',
        outFile,
      ];
      await makeRoot(shiftCommand()).parseAsync(process.argv, { from: 'node' });

      expect(process.exitCode).toBe(1);
      expect(fs.existsSync(outFile)).toBe(false);
      expect(cap.errText()).toContain('contentSha256 verification failed');
    } finally {
      cap.restore();
    }
  });
});

// ============================================================================
// 3. `acf drift` (check, compare + baseline file & CI gates)
// ============================================================================
describe('acf drift', () => {
  const sampleReport: ConfigDriftReportDto = {
    schemaVersion: 'acf-config-drift/1',
    generatedAt: '2026-12-27T06:00:00.000Z',
    replicaId: 'api-replica-1',
    fingerprintSha256: 'b'.repeat(64),
    severity: 'drifted',
    driftScore: 42,
    counts: {
      totalFindings: 2,
      critical: 1,
      warn: 1,
      info: 0,
      cleanDimensions: 4,
      watchDimensions: 1,
      driftedDimensions: 1,
      degradedDimensions: 0,
    },
    dimensions: [
      {
        id: 'executor_skew',
        title: 'Executor Protocol Skew',
        status: 'drifted',
        score: 42,
        degraded: false,
        degradedReason: null,
        summary: '1 executor lagging protocol v5',
        findingCount: 1,
        criticalCount: 1,
        warnCount: 0,
        metrics: {},
      },
    ],
    findings: [
      {
        key: 'executor_skew:VERSION_SKEW:exec-2',
        dimension: 'executor_skew',
        code: 'VERSION_SKEW',
        severity: 'critical',
        target: 'exec-2',
        title: 'Executor exec-2 behind target version',
        detail: 'Running v4 while control plane expects v5',
        remediation: 'Upgrade executor exec-2',
        metadata: {},
      },
    ],
    remediationPlan: [],
    degradedSources: [],
    snapshot: { executorCount: 2 },
  };

  it('drift check saves baseline with --out, emits clean --json, and honors --fail-on-drift', async () => {
    mockGet.mockResolvedValueOnce(sampleReport);
    const outFile = path.join(tempDir, 'baseline.json');

    const cap = captureConsole();
    try {
      process.argv = [
        'node',
        'acf',
        'drift',
        'check',
        '-o',
        outFile,
        '--fail-on-drift',
        '--json',
      ];
      await makeRoot(driftCommand()).parseAsync(process.argv, { from: 'node' });

      expect(mockGet).toHaveBeenCalledWith('/health/config-drift/report');
      expect(process.exitCode).toBe(1);
      expect(fs.existsSync(outFile)).toBe(true);
      const saved = JSON.parse(fs.readFileSync(outFile, 'utf-8')) as ConfigDriftReportDto;
      expect(saved.fingerprintSha256).toBe('b'.repeat(64));

      const stdoutJson = JSON.parse(cap.logText()) as ConfigDriftReportDto;
      expect(stdoutJson.severity).toBe('drifted');
      expect(cap.stdoutText()).toBe('');
    } finally {
      cap.restore();
    }
  });

  it('drift compare reads --baseline JSON file, posts to /health/config-drift/compare, and gates on --fail-on-regression', async () => {
    const baselinePath = path.join(tempDir, 'baseline.json');
    fs.writeFileSync(baselinePath, JSON.stringify(sampleReport), 'utf-8');

    const compareRes: ConfigDriftCompareResponseDto = {
      schemaVersion: 'acf-config-drift/1',
      comparedAt: '2026-12-27T06:10:00.000Z',
      comparedAgainstLive: true,
      baselineLabel: 'release-1.0',
      currentLabel: 'live',
      baselineGeneratedAt: '2026-12-27T06:00:00.000Z',
      currentGeneratedAt: '2026-12-27T06:10:00.000Z',
      baselineFingerprintSha256: 'b'.repeat(64),
      currentFingerprintSha256: 'c'.repeat(64),
      fingerprintChanged: true,
      severity: 'drifted',
      driftScore: 55,
      baselineDriftScore: 42,
      currentDriftScore: 55,
      scoreDelta: 13,
      summary: {
        addedCount: 1,
        removedCount: 0,
        changedCount: 0,
        unchangedCount: 1,
        regressedCount: 1,
        improvedCount: 0,
        configShapeDiffCount: 1,
      },
      addedFindings: [sampleReport.findings[0]],
      removedFindings: [],
      changedFindings: [],
      dimensionDeltas: [
        {
          id: 'executor_skew',
          title: 'Executor Protocol Skew',
          baselineStatus: 'watch',
          currentStatus: 'drifted',
          baselineScore: 20,
          currentScore: 55,
          scoreDelta: 35,
          addedCount: 1,
          removedCount: 0,
          changedCount: 0,
        },
      ],
      configShapeDiffs: [
        { path: 'security.sandboxMode', baseline: 'strict', current: 'relaxed' },
      ],
      remediationPlan: [],
      degradedSources: [],
    };
    mockPost.mockResolvedValueOnce(compareRes);

    const cap = captureConsole();
    try {
      process.argv = [
        'node',
        'acf',
        'drift',
        'compare',
        '--baseline',
        baselinePath,
        '--baseline-label',
        'release-1.0',
        '--fail-on-regression',
        '--json',
      ];
      await makeRoot(driftCommand()).parseAsync(process.argv, { from: 'node' });

      expect(mockPost).toHaveBeenCalledWith('/health/config-drift/compare', {
        baseline: sampleReport,
        baselineLabel: 'release-1.0',
      });
      expect(process.exitCode).toBe(1);
      const parsed = JSON.parse(cap.logText()) as ConfigDriftCompareResponseDto;
      expect(parsed.fingerprintChanged).toBe(true);
      expect(parsed.summary.regressedCount).toBe(1);
    } finally {
      cap.restore();
    }
  });
});

// ============================================================================
// 4. `acf profile-session` (default + --export + profileSha256/markdownSha256 tamper guard)
// ============================================================================
describe('acf profile-session', () => {
  it('verifies profileSha256 on default GET, URL-encodes sessionId, and emits clean --json', async () => {
    const profile = makeSessionProfile();
    mockGet.mockResolvedValueOnce(profile);

    const cap = captureConsole();
    try {
      process.argv = [
        'node',
        'acf',
        'profile-session',
        'sess/with spaces',
        '--json',
      ];
      await makeRoot(profileSessionCommand()).parseAsync(process.argv, {
        from: 'node',
      });

      expect(mockGet).toHaveBeenCalledWith(
        '/agent/session-profiler/sess%2Fwith%20spaces',
      );
      expect(process.exitCode).toBeUndefined();
      const parsed = JSON.parse(cap.logText()) as SessionProfileResponseDto & {
        checksumValid: boolean;
      };
      expect(parsed.checksumValid).toBe(true);
      expect(parsed.profileSha256).toBe(profile.profileSha256);
      expect(verifySessionProfileChecksum(profile).valid).toBe(true);
      expect(cap.stdoutText()).toBe('');
    } finally {
      cap.restore();
    }
  });

  it('export verifies both profileSha256 and markdownSha256 and writes Markdown to --out', async () => {
    const profile = makeSessionProfile();
    const exported = makeSessionProfileExport(profile);
    mockGet
      .mockResolvedValueOnce(profile)
      .mockResolvedValueOnce(exported);
    const outFile = path.join(tempDir, 'session-profile.md');

    const cap = captureConsole();
    try {
      process.argv = [
        'node',
        'acf',
        'profile-session',
        profile.session.sessionId,
        '--export',
        '-o',
        outFile,
        '--json',
      ];
      await makeRoot(profileSessionCommand()).parseAsync(process.argv, {
        from: 'node',
      });

      expect(mockGet).toHaveBeenNthCalledWith(
        1,
        `/agent/session-profiler/${profile.session.sessionId}`,
      );
      expect(mockGet).toHaveBeenNthCalledWith(
        2,
        `/agent/session-profiler/${profile.session.sessionId}/export`,
      );
      expect(process.exitCode).toBeUndefined();
      expect(fs.readFileSync(outFile, 'utf-8')).toBe(exported.markdown);
      expect(verifySessionProfileExportChecksum(profile, exported).valid).toBe(
        true,
      );

      const summary = JSON.parse(cap.logText()) as {
        ok: boolean;
        checksumValid: boolean;
        profileSha256: string;
        out: string;
      };
      expect(summary.ok).toBe(true);
      expect(summary.checksumValid).toBe(true);
      expect(summary.profileSha256).toBe(profile.profileSha256);
      expect(summary.out).toBe(outFile);
    } finally {
      cap.restore();
    }
  });

  it('export REFUSES to write --out and sets exitCode 1 when profileSha256 is tampered', async () => {
    const profile = makeSessionProfile();
    const tamperedExport = makeSessionProfileExport(profile, {
      profileSha256: 'd'.repeat(64),
    });
    mockGet
      .mockResolvedValueOnce(profile)
      .mockResolvedValueOnce(tamperedExport);
    const outFile = path.join(tempDir, 'tampered-profile.md');

    const cap = captureConsole();
    try {
      process.argv = [
        'node',
        'acf',
        'profile-session',
        profile.session.sessionId,
        '--export',
        '--out',
        outFile,
        '--json',
      ];
      await makeRoot(profileSessionCommand()).parseAsync(process.argv, {
        from: 'node',
      });

      expect(process.exitCode).toBe(1);
      expect(fs.existsSync(outFile)).toBe(false);
      const failure = JSON.parse(cap.logText()) as {
        ok: boolean;
        checksumValid: boolean;
        profileShaValid: boolean;
      };
      expect(failure.ok).toBe(false);
      expect(failure.checksumValid).toBe(false);
      expect(failure.profileShaValid).toBe(false);
    } finally {
      cap.restore();
    }
  });

  it('export REFUSES to write --out and sets exitCode 1 when markdown is tampered vs markdownSha256', async () => {
    const profile = makeSessionProfile();
    const validExport = makeSessionProfileExport(profile);
    const tamperedExport: SessionProfileExportResponseDto = {
      ...validExport,
      markdown: `${validExport.markdown}\n<!-- tampered -->`,
    };
    mockGet
      .mockResolvedValueOnce(profile)
      .mockResolvedValueOnce(tamperedExport);
    const outFile = path.join(tempDir, 'tampered-md.md');

    const cap = captureConsole();
    try {
      process.argv = [
        'node',
        'acf',
        'profile-session',
        profile.session.sessionId,
        '--export',
        '--out',
        outFile,
      ];
      await makeRoot(profileSessionCommand()).parseAsync(process.argv, {
        from: 'node',
      });

      expect(process.exitCode).toBe(1);
      expect(fs.existsSync(outFile)).toBe(false);
      expect(cap.errText()).toContain('markdownSha256 verification failed');
    } finally {
      cap.restore();
    }
  });
});

// ============================================================================
// 5. Live Command Tree Invariants (Examples + VALUE_TAKING_OPTIONS)
// ============================================================================
describe('Wave 58 CLI structural invariants', () => {
  function helpText(cmd: { outputHelp(): void }): string {
    const chunks: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation(((s: unknown) => {
      chunks.push(String(s));
      return true;
    }) as never);
    try {
      cmd.outputHelp();
    } finally {
      spy.mockRestore();
    }
    return chunks.join('');
  }

  it('attaches Examples blocks to trace, shift, drift, and profile-session leaves', () => {
    const find = (...names: string[]): Command => {
      let cur: Command = program;
      for (const name of names) {
        const next = cur.commands.find((c) => c.name() === name);
        expect(next, `Missing command "${names.join(' ')}"`).toBeDefined();
        cur = next!;
      }
      return cur;
    };

    for (const cmdPath of [
      ['trace', 'list'],
      ['trace', 'show'],
      ['trace', 'export'],
      ['shift', 'coverage'],
      ['shift', 'handoff'],
      ['drift', 'check'],
      ['drift', 'compare'],
      ['profile-session'],
    ]) {
      expect(
        helpText(find(...cmdPath)),
        `Expected Examples: on "acf ${cmdPath.join(' ')}"`,
      ).toContain('Examples:');
    }
  });

  it('registers all Wave 58 value-taking flags in VALUE_TAKING_OPTIONS', () => {
    const wave58Flags = [
      '--baseline',
      '--baseline-label',
      '--current',
      '--current-label',
      '--incoming',
      '--operation',
      '--outgoing',
      '--role-slot',
      '--system',
      '--timezone',
      '--trace',
    ];
    for (const flag of wave58Flags) {
      expect(VALUE_TAKING_OPTIONS.has(flag), `Missing ${flag}`).toBe(true);
      expect(
        isJsonInvocation(['node', 'acf', flag, '--json']),
        `${flag} --json must NOT trigger JSON mode`,
      ).toBe(false);
    }
  });
});
