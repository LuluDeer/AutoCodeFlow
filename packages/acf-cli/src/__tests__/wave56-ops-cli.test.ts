/**
 * Wave 56 CLI-1 tests:
 *   1. `acf incident` (`list`, `create`, `postmortem`) — `/incident-war-room`
 *   2. `acf pack` (`list`, `install` + `--dry-run` preflight) — `/runbook-packs`
 *   3. `acf chaos llm-failover` (`--fail-on-outage` CI gate) — `/admin/llm-gateway/fallback-simulator/run`
 *   4. `VALUE_TAKING_OPTIONS` & URL path encoding & spotless `--json` stdout invariants.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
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

import {
  computeMarkdownSha256,
  incidentCommand,
  parseIncidentSeverity,
  parseIncidentStatusToken,
  verifyPostmortemChecksum,
} from '../commands/incident.js';
import {
  collectUniqueWarnings,
  packCommand,
  parsePackCategory,
} from '../commands/pack.js';
import {
  chaosCommand,
  evaluateChaosExitCode,
  resolveOutageCount,
  type FallbackSimulatorResponse,
} from '../commands/chaos.js';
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
  root.exitOverride();
  sub.exitOverride();
  for (const child of sub.commands) child.exitOverride();
  root.addCommand(sub);
  return root;
}

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-wave56-'));
  process.exitCode = undefined;
  mockGet.mockReset();
  mockPost.mockReset();
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  process.exitCode = undefined;
  fd2.sink = null;
  vi.restoreAllMocks();
});

// ============================================================================
// 1. `acf incident`
// ============================================================================
describe('acf incident', () => {
  it('validates status tokens and severity levels strictly', () => {
    expect(parseIncidentStatusToken('open,mitigating')).toEqual([
      'open',
      'mitigating',
    ]);
    expect(parseIncidentStatusToken('RESOLVED', ['open'])).toEqual([
      'open',
      'resolved',
    ]);
    expect(() => parseIncidentStatusToken('unknown')).toThrow(/--status/);

    expect(parseIncidentSeverity('sev1')).toBe('SEV1');
    expect(parseIncidentSeverity('SEV4')).toBe('SEV4');
    expect(() => parseIncidentSeverity('SEV9')).toThrow(/--severity/);
  });

  it('lists incident war rooms with single status & severity via GET /incident-war-room', async () => {
    mockGet.mockResolvedValueOnce({
      items: [
        {
          id: 'inc-001',
          projectId: null,
          title: 'Payment API 503 spike',
          severity: 'SEV1',
          status: 'open',
          summary: 'Elevated 503 rate on checkout',
          leadUserId: 1,
          linkedExecutionIds: ['exec-1'],
          linkedSessionIds: [],
          linkedOrchestrationRunIds: [],
          linkedSopIds: [],
          participatingEmployeeIds: [],
          actionItems: [{ id: 'a1', title: 'Rollback deploy', kind: 'sop', status: 'open' }],
          createdBy: 1,
          resolvedAt: null,
          createdAt: '2026-12-27T03:00:00.000Z',
          updatedAt: '2026-12-27T03:10:00.000Z',
        },
      ],
      total: 1,
    });

    const io = captureConsole();
    try {
      const root = makeRoot(incidentCommand());
      await root.parseAsync(
        ['node', 'acf', 'incident', 'list', '--status', 'open', '--severity', 'sev1'],
        { from: 'node' },
      );

      expect(mockGet).toHaveBeenCalledWith('/incident-war-room', {
        status: 'open',
        severity: 'SEV1',
        projectId: undefined,
        limit: 50,
      });
      expect(io.logText()).toContain('inc-001');
      expect(io.logText()).toContain('SEV1');
      expect(io.logText()).toContain('Payment API 503 spike');
      expect(io.logText()).toContain('E:1 S:0 A:1/1');
    } finally {
      io.restore();
    }
  });

  it('supports multi-status filtering and spotless --json stdout on incident list', async () => {
    mockGet.mockResolvedValueOnce({
      items: [
        {
          id: 'inc-open',
          projectId: null,
          title: 'Open outage',
          severity: 'SEV1',
          status: 'open',
          summary: '',
          leadUserId: 1,
          linkedExecutionIds: [],
          linkedSessionIds: [],
          linkedOrchestrationRunIds: [],
          linkedSopIds: [],
          participatingEmployeeIds: [],
          actionItems: [],
          createdBy: 1,
          resolvedAt: null,
          createdAt: '2026-12-27T03:00:00.000Z',
          updatedAt: '2026-12-27T03:00:00.000Z',
        },
        {
          id: 'inc-mitigating',
          projectId: null,
          title: 'Mitigating lag',
          severity: 'SEV2',
          status: 'mitigating',
          summary: '',
          leadUserId: 1,
          linkedExecutionIds: [],
          linkedSessionIds: [],
          linkedOrchestrationRunIds: [],
          linkedSopIds: [],
          participatingEmployeeIds: [],
          actionItems: [],
          createdBy: 1,
          resolvedAt: null,
          createdAt: '2026-12-27T03:05:00.000Z',
          updatedAt: '2026-12-27T03:05:00.000Z',
        },
        {
          id: 'inc-resolved',
          projectId: null,
          title: 'Old resolved issue',
          severity: 'SEV3',
          status: 'resolved',
          summary: '',
          leadUserId: 1,
          linkedExecutionIds: [],
          linkedSessionIds: [],
          linkedOrchestrationRunIds: [],
          linkedSopIds: [],
          participatingEmployeeIds: [],
          actionItems: [],
          createdBy: 1,
          resolvedAt: '2026-12-27T03:20:00.000Z',
          createdAt: '2026-12-27T03:00:00.000Z',
          updatedAt: '2026-12-27T03:20:00.000Z',
        },
      ],
      total: 3,
    });

    const io = captureConsole();
    try {
      const root = makeRoot(incidentCommand());
      await root.parseAsync(
        [
          'node',
          'acf',
          'incident',
          'list',
          '--status',
          'open',
          'mitigating',
          '--json',
        ],
        { from: 'node' },
      );

      expect(mockGet).toHaveBeenCalledWith('/incident-war-room', {
        severity: undefined,
        projectId: undefined,
        limit: 200,
      });
      const parsed = JSON.parse(io.logText());
      expect(parsed.total).toBe(2);
      expect(parsed.items.map((x: { id: string }) => x.id)).toEqual([
        'inc-open',
        'inc-mitigating',
      ]);
      expect(io.stderrText()).toBe('');
    } finally {
      io.restore();
    }
  });

  it('creates an incident war room via POST /incident-war-room mapping --execution to linkedExecutionIds', async () => {
    mockPost.mockResolvedValueOnce({
      id: 'inc-new-1',
      projectId: null,
      title: 'Redis failover stall',
      severity: 'SEV1',
      status: 'open',
      summary: 'Cluster slot migration stalled',
      leadUserId: 1,
      linkedExecutionIds: ['exec-99', 'exec-100'],
      linkedSessionIds: [],
      linkedOrchestrationRunIds: [],
      linkedSopIds: [],
      participatingEmployeeIds: [],
      actionItems: [],
      createdBy: 1,
      resolvedAt: null,
      createdAt: '2026-12-27T03:30:00.000Z',
      updatedAt: '2026-12-27T03:30:00.000Z',
      events: [],
    });

    const io = captureConsole();
    try {
      const root = makeRoot(incidentCommand());
      await root.parseAsync(
        [
          'node',
          'acf',
          'incident',
          'create',
          '--title',
          'Redis failover stall',
          '--severity',
          'SEV1',
          '--execution',
          'exec-99,exec-100',
          '--summary',
          'Cluster slot migration stalled',
          '--json',
        ],
        { from: 'node' },
      );

      expect(mockPost).toHaveBeenCalledWith('/incident-war-room', {
        title: 'Redis failover stall',
        severity: 'SEV1',
        summary: 'Cluster slot migration stalled',
        linkedExecutionIds: ['exec-99', 'exec-100'],
      });
      const parsed = JSON.parse(io.logText());
      expect(parsed.id).toBe('inc-new-1');
    } finally {
      io.restore();
    }
  });

  it('verifies contentSha256 and writes exact Markdown bytes on incident postmortem --out', async () => {
    const markdown = '# Incident Postmortem: Payment API 503\n\n- Severity: SEV1\n- Root cause: bad canary\n';
    const sha = computeMarkdownSha256(markdown);
    expect(verifyPostmortemChecksum(markdown, sha).valid).toBe(true);

    mockPost.mockResolvedValueOnce({
      schemaVersion: 'incident-postmortem.v1',
      warRoomId: 'inc/special?id',
      filename: 'incident-postmortem-inc.md',
      markdown,
      contentSha256: sha,
      scrubbed: true,
      generatedAt: '2026-12-27T03:45:00.000Z',
    });

    const outPath = path.join(tmpDir, 'reports', 'postmortem.md');
    const io = captureConsole();
    try {
      const root = makeRoot(incidentCommand());
      await root.parseAsync(
        ['node', 'acf', 'incident', 'postmortem', 'inc/special?id', '--out', outPath, '--json'],
        { from: 'node' },
      );

      // URL-encoded path parameter check
      expect(mockPost).toHaveBeenCalledWith(
        '/incident-war-room/inc%2Fspecial%3Fid/postmortem',
        {},
      );
      expect(fs.readFileSync(outPath, 'utf-8')).toBe(markdown);
      expect(computeMarkdownSha256(fs.readFileSync(outPath, 'utf-8'))).toBe(sha);
      const summary = JSON.parse(io.logText());
      expect(summary.ok).toBe(true);
      expect(summary.checksumValid).toBe(true);
      expect(summary.out).toBe(outPath);
      expect(process.exitCode).toBeUndefined();
    } finally {
      io.restore();
    }
  });

  it('prints clean Markdown to stdout when postmortem --out is omitted', async () => {
    const markdown = '# Incident Postmortem: DB Failover\n\nSummary here.\n';
    const sha = computeMarkdownSha256(markdown);
    mockPost.mockResolvedValueOnce({
      schemaVersion: 'incident-postmortem.v1',
      warRoomId: 'inc-2',
      filename: 'incident-postmortem-inc-2.md',
      markdown,
      contentSha256: sha,
      scrubbed: true,
      generatedAt: '2026-12-27T03:45:00.000Z',
    });

    const io = captureConsole();
    try {
      const root = makeRoot(incidentCommand());
      await root.parseAsync(['node', 'acf', 'incident', 'postmortem', 'inc-2'], {
        from: 'node',
      });
      expect(io.stdoutText()).toBe(markdown);
      expect(io.stderrText()).toContain('contentSha256 verified');
    } finally {
      io.restore();
    }
  });

  it('fails with exit code 1 and refuses to write --out when contentSha256 mismatches', async () => {
    const markdown = '# Tampered Markdown\n';
    mockPost.mockResolvedValueOnce({
      schemaVersion: 'incident-postmortem.v1',
      warRoomId: 'inc-bad',
      filename: 'incident-postmortem-bad.md',
      markdown,
      contentSha256: '0'.repeat(64),
      scrubbed: true,
      generatedAt: '2026-12-27T03:45:00.000Z',
    });

    const outPath = path.join(tmpDir, 'should-not-exist.md');
    const io = captureConsole();
    try {
      const root = makeRoot(incidentCommand());
      await root.parseAsync(
        ['node', 'acf', 'incident', 'postmortem', 'inc-bad', '--out', outPath, '--json'],
        { from: 'node' },
      );

      expect(fs.existsSync(outPath)).toBe(false);
      expect(process.exitCode).toBe(1);
      const report = JSON.parse(io.logText());
      expect(report.ok).toBe(false);
      expect(report.checksumValid).toBe(false);
    } finally {
      io.restore();
    }
  });
});

// ============================================================================
// 2. `acf pack`
// ============================================================================
describe('acf pack', () => {
  it('validates pack categories and deduplicates warnings', () => {
    expect(parsePackCategory('SRE')).toBe('sre');
    expect(parsePackCategory('database')).toBe('database');
    expect(() => parsePackCategory('invalid-cat')).toThrow(/--category/);

    expect(
      collectUniqueWarnings(['warn A', 'warn B'], ['warn B', 'warn C', '  ']),
    ).toEqual(['warn A', 'warn B', 'warn C']);
  });

  it('lists runbook packs via GET /runbook-packs with strictly whitelisted params', async () => {
    mockGet.mockResolvedValueOnce({
      items: [
        {
          slug: 'sre-incident-triage-kit',
          name: 'SRE Incident Triage Kit',
          category: 'sre',
          version: '1.0.0',
          description: 'Automated triage SOPs and disabled alert trigger templates',
          source: 'builtin',
          verified: true,
          sopCount: 3,
          roleSpecCount: 1,
          triggerTemplateCount: 2,
          installCount: 4,
        },
      ],
      total: 1,
      categories: ['sre', 'release', 'database', 'security'],
    });

    const io = captureConsole();
    try {
      const root = makeRoot(packCommand());
      await root.parseAsync(
        ['node', 'acf', 'pack', 'list', '--category', 'sre', '--search', 'triage'],
        { from: 'node' },
      );

      expect(mockGet).toHaveBeenCalledWith('/runbook-packs', {
        category: 'sre',
        search: 'triage',
      });
      expect(io.logText()).toContain('sre-incident-triage-kit');
      expect(io.logText()).toContain('3/1/2');
    } finally {
      io.restore();
    }
  });

  it('runs zero-write preflight via POST /runbook-packs/:slug/preflight when --dry-run is set', async () => {
    mockPost.mockResolvedValueOnce({
      packSlug: 'sre-incident-triage-kit',
      packVersion: '1.0.0',
      packName: 'SRE Incident Triage Kit',
      manifestSha256: 'a'.repeat(64),
      manifestVerified: true,
      dryRunOnly: true,
      zeroDbWrites: true,
      compatible: true,
      canInstall: true,
      riskLevel: 'medium',
      missingCapabilities: [],
      missingEnvKeys: ['PAGERDUTY_WEBHOOK_URL'],
      missingRequiredParams: [],
      sopSlugCollisions: [],
      surfaceWarnings: ['Pack declares outbound egress host: events.pagerduty.com'],
      warnings: ['All SOPs will be created as drafts'],
      draftNotice: 'Zero DB writes performed during preflight.',
      plannedSops: [{ slug: 'triage-sev1', title: 'SEV1 Triage', status: 'draft' }],
      plannedRoleSpecs: [{ name: 'sre-oncall', status: 'planned' }],
      plannedTriggerTemplates: [{ name: 'alertmanager-webhook', enabled: false }],
    });

    const io = captureConsole();
    try {
      const root = makeRoot(packCommand());
      await root.parseAsync(
        [
          'node',
          'acf',
          'pack',
          'install',
          'sre-incident-triage-kit',
          '--dry-run',
          '--project',
          'proj-uuid-1',
        ],
        { from: 'node' },
      );

      expect(mockPost).toHaveBeenCalledWith(
        '/runbook-packs/sre-incident-triage-kit/preflight',
        { projectId: 'proj-uuid-1' },
      );
      const out = io.logText();
      expect(out).toContain('READY');
      expect(out).toContain('triage-sev1');
      expect(out).toContain('events.pagerduty.com');
      expect(out).toContain('PAGERDUTY_WEBHOOK_URL');
      expect(process.exitCode).toBe(0);
    } finally {
      io.restore();
    }
  });

  it('sets exit code 1 when --dry-run preflight reports canInstall=false', async () => {
    mockPost.mockResolvedValueOnce({
      packSlug: 'security-drift-audit-kit',
      packVersion: '1.0.0',
      compatible: false,
      canInstall: false,
      riskLevel: 'high',
      missingCapabilities: ['k8s_audit_read'],
      surfaceWarnings: ['Requires high-privilege audit surface'],
    });

    const io = captureConsole();
    try {
      const root = makeRoot(packCommand());
      await root.parseAsync(
        ['node', 'acf', 'pack', 'install', 'security-drift-audit-kit', '--dry-run', '--json'],
        { from: 'node' },
      );

      const parsed = JSON.parse(io.logText());
      expect(parsed.canInstall).toBe(false);
      expect(process.exitCode).toBe(1);
    } finally {
      io.restore();
    }
  });

  it('installs pack in safe draft mode via POST /runbook-packs/:slug/install and renders created drafts & warnings', async () => {
    mockPost.mockResolvedValueOnce({
      installId: 'inst-42',
      packSlug: 'release/canary-kit',
      packVersion: '1.2.0',
      projectId: 'proj-uuid-2',
      manifestSha256: 'b'.repeat(64),
      status: 'installed',
      allDraftOrDisabled: true,
      sopPersistenceMode: 'persisted',
      createdResources: {
        sopPersistenceMode: 'persisted',
        allDraftOrDisabled: true,
        sops: [{ id: 'sop-10', slug: 'canary-gate', title: 'Canary Gate', status: 'draft' }],
        roleSpecs: [{ id: 'role-1', name: 'release-captain', status: 'draft' }],
        triggerTemplates: [{ id: 'trig-1', name: 'deploy-hook', enabled: false }],
        warnings: ['Trigger deploy-hook created in disabled state'],
      },
      warnings: ['Surface egress host api.github.com declared'],
      installedBy: 1,
      installedAt: '2026-12-27T03:50:00.000Z',
    });

    const io = captureConsole();
    try {
      const root = makeRoot(packCommand());
      await root.parseAsync(
        ['node', 'acf', 'pack', 'install', 'release/canary-kit', '--project', 'proj-uuid-2'],
        { from: 'node' },
      );

      // URL-encoded slug check
      expect(mockPost).toHaveBeenCalledWith(
        '/runbook-packs/release%2Fcanary-kit/install',
        { projectId: 'proj-uuid-2' },
      );
      const out = io.logText();
      expect(out).toContain('inst-42');
      expect(out).toContain('Created Draft Resources (3)');
      expect(out).toContain('canary-gate');
      expect(out).toContain('deploy-hook');
      expect(out).toContain('disabled');
      expect(out).toContain('Surface egress host api.github.com declared');
      expect(out).toContain('Trigger deploy-hook created in disabled state');
    } finally {
      io.restore();
    }
  });
});

// ============================================================================
// 3. `acf chaos llm-failover`
// ============================================================================
describe('acf chaos llm-failover', () => {
  const sampleOutageResponse: FallbackSimulatorResponse = {
    readOnly: true,
    configSource: 'live',
    budgetMode: 'balanced',
    resilienceScore: 62,
    survivingPct: 66.7,
    totalWorkloads: 3,
    survivingCount: 2,
    healthyPrimaryCount: 1,
    degradedFailoverCount: 1,
    outageCount: 1,
    spofCount: 1,
    projectedLatencyDeltaMs: 380,
    projectedCostDeltaPct: -12.5,
    workloads: [
      {
        id: 'alias:fast',
        name: 'fast',
        kind: 'alias',
        status: 'healthy_primary',
        isSpof: false,
        singleVendorRisk: false,
        primaryTarget: { providerId: 'anthropic', model: 'claude-3-5-haiku' },
        selectedTarget: { providerId: 'anthropic', model: 'claude-3-5-haiku' },
        latencyDeltaMs: 0,
        costDeltaPct: 0,
      },
      {
        id: 'alias:balanced',
        name: 'balanced',
        kind: 'alias',
        status: 'degraded_failover',
        isSpof: false,
        singleVendorRisk: false,
        primaryTarget: { providerId: 'openai', model: 'gpt-4o' },
        selectedTarget: { providerId: 'anthropic', model: 'claude-3-7-sonnet' },
        latencyDeltaMs: 380,
        costDeltaPct: -12.5,
      },
      {
        id: 'alias:reasoning',
        name: 'reasoning',
        kind: 'alias',
        status: 'outage_503',
        isSpof: true,
        singleVendorRisk: true,
        primaryTarget: { providerId: 'openai', model: 'o3' },
        selectedTarget: null,
        latencyDeltaMs: 0,
        costDeltaPct: 0,
        remediationHint: 'Add cross-vendor fallback for alias reasoning (single-provider SPOF on openai)',
      },
    ],
    remediationHints: [
      'Add cross-vendor fallback for alias reasoning (single-provider SPOF on openai)',
    ],
    scenario: {
      disabledProviders: ['openai'],
      rateLimitedModels: ['gpt-4o*'],
      latencyPenaltyByProviderMs: {},
      budgetMode: 'balanced',
    },
    simulatedAt: '2026-12-27T03:52:00.000Z',
  };

  it('evaluates outageCount and CI gate exit codes accurately', () => {
    expect(resolveOutageCount(sampleOutageResponse)).toBe(1);
    expect(evaluateChaosExitCode(sampleOutageResponse, false)).toBe(0);
    expect(evaluateChaosExitCode(sampleOutageResponse, true)).toBe(1);

    const healthyRes: FallbackSimulatorResponse = {
      ...sampleOutageResponse,
      outageCount: 0,
      survivingCount: 3,
      resilienceScore: 95,
      workloads: sampleOutageResponse.workloads.slice(0, 2),
    };
    expect(evaluateChaosExitCode(healthyRes, true)).toBe(0);
  });

  it('renders resilience score, surviving vs 503 SPOF workloads, and hints; exits 0 without --fail-on-outage', async () => {
    mockPost.mockResolvedValueOnce(sampleOutageResponse);

    const io = captureConsole();
    try {
      const root = makeRoot(chaosCommand());
      await root.parseAsync(
        [
          'node',
          'acf',
          'chaos',
          'llm-failover',
          '--disable-provider',
          'openai',
          '--rate-limit-model',
          'gpt-4o*',
        ],
        { from: 'node' },
      );

      expect(mockPost).toHaveBeenCalledWith(
        '/admin/llm-gateway/fallback-simulator/run',
        {
          includeLiveWorkloads: true,
          disabledProviders: ['openai'],
          rateLimitedModels: ['gpt-4o*'],
        },
      );
      const out = io.logText();
      expect(out).toContain('62/100');
      expect(out).toContain('outage_503');
      expect(out).toContain('reasoning');
      expect(out).toContain('503 Outage / SPOF Workloads (1)');
      expect(out).toContain('Add cross-vendor fallback');
      expect(process.exitCode).toBe(0);
    } finally {
      io.restore();
    }
  });

  it('exits 1 when --fail-on-outage is set and outageCount > 0 (human & --json modes)', async () => {
    mockPost.mockResolvedValueOnce(sampleOutageResponse);

    const io1 = captureConsole();
    try {
      const root = makeRoot(chaosCommand());
      await root.parseAsync(
        [
          'node',
          'acf',
          'chaos',
          'llm-failover',
          '--disable-provider',
          'openai',
          '--fail-on-outage',
        ],
        { from: 'node' },
      );
      expect(process.exitCode).toBe(1);
      expect(io1.errText()).toContain('Chaos gate failed (--fail-on-outage)');
    } finally {
      io1.restore();
    }

    process.exitCode = undefined;
    mockPost.mockResolvedValueOnce(sampleOutageResponse);

    const io2 = captureConsole();
    try {
      const root = makeRoot(chaosCommand());
      await root.parseAsync(
        [
          'node',
          'acf',
          'chaos',
          'llm-failover',
          '--disable-provider',
          'openai',
          '--disable-provider',
          'azure',
          '--rate-limit-model',
          'gpt-4o*,o3',
          '--fail-on-outage',
          '--json',
        ],
        { from: 'node' },
      );

      expect(mockPost).toHaveBeenLastCalledWith(
        '/admin/llm-gateway/fallback-simulator/run',
        {
          includeLiveWorkloads: true,
          disabledProviders: ['openai', 'azure'],
          rateLimitedModels: ['gpt-4o*', 'o3'],
        },
      );
      expect(process.exitCode).toBe(1);
      const parsed = JSON.parse(io2.logText());
      expect(parsed.outageCount).toBe(1);
      expect(parsed.resilienceScore).toBe(62);
      expect(io2.stderrText()).toBe('');
    } finally {
      io2.restore();
    }
  });
});

// ============================================================================
// 4. VALUE_TAKING_OPTIONS & `--json` disambiguation guard
// ============================================================================
describe('Wave 56 VALUE_TAKING_OPTIONS registration', () => {
  it.each([
    '--severity',
    '--summary',
    '--disable-provider',
    '--rate-limit-model',
    '--status',
    '--execution',
    '--category',
    '--search',
    '--project',
    '--out',
  ])('registers %s in VALUE_TAKING_OPTIONS so "%s --json" is not misparsed as JSON mode', (flag) => {
    expect(VALUE_TAKING_OPTIONS.has(flag)).toBe(true);
    expect(isJsonInvocation(['node', 'acf', flag, '--json'])).toBe(false);
    expect(isJsonInvocation(['node', 'acf', flag, 'val', '--json'])).toBe(true);
  });
});
