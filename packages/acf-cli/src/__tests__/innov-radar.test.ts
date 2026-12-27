/**
 * INNOV-13 — Tests for `acf radar` & `acf init-ci`
 *
 * Covers:
 *   1. Pure radar renderers (`renderHealthProgressBar`, `formatKillSwitchLamp`,
 *      `summarizeRadarSnapshot`, `renderOpsRadar`) incl. ANSI safety & redaction
 *   2. Parallel telemetry fetching (`fetchOpsRadarSnapshot`) & graceful partial degradation
 *   3. `acf radar [--json] [--hours <n>]` CLI execution, validation & error codes
 *   4. Pure CI/CD YAML generation (`generateCiPipeline`) for GitHub Actions & GitLab CI
 *      with `--strict` toggle, 3-gate chaining, POSIX sh safety, and zero hardcoded secrets
 *   5. Path traversal & symlink-escape protection (`resolveSafeOutputPath`, `writeCiPipelineFile`)
 *   6. `acf init-ci` stdout preview, `--json`, safe file write, and traversal rejection
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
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
  formatApiError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  classifyApiError: () => classifyState.value,
}));

import { get } from '../client.js';
import { redactCredentialText } from '../redact.js';
import { EXIT_CODES, UsageError } from '../ui.js';
import type { OpsBriefingSummary } from '../commands/wave48-ops.js';
import type { PresenceOverview } from '../commands/presence.js';
import {
  defaultCiOutputPath,
  fetchOpsRadarSnapshot,
  formatKillSwitchLamp,
  generateCiPipeline,
  initCiCommand,
  parseCiProvider,
  radarCommand,
  registerInnovRadarCommands,
  renderHealthProgressBar,
  renderOpsRadar,
  resolveSafeOutputPath,
  summarizeRadarSnapshot,
  writeCiPipelineFile,
  type KillSwitchActiveSnapshot,
  type OpsRadarSnapshot,
} from '../commands/innov-radar.js';

const mockedGet = vi.mocked(get);

class ExitSignal extends Error {
  constructor(public readonly code: number) {
    super(`process.exit(${code})`);
  }
}

function applySilentOverride(cmd: Command): void {
  cmd.exitOverride();
  cmd.configureOutput({
    writeOut: () => {},
    writeErr: () => {},
    outputError: () => {},
  });
  for (const sub of cmd.commands) applySilentOverride(sub);
}

function createSampleBriefing(overrides: Partial<OpsBriefingSummary> = {}): OpsBriefingSummary {
  return {
    generatedAt: '2026-12-26T19:45:00.000Z',
    windowHours: 24,
    healthScore: 90,
    healthLevel: 'healthy',
    executions: {
      total: 113,
      succeeded: 110,
      failed: 2,
      running: 1,
      passRatePct: 98.2,
      topFailingTasks: [
        {
          taskId: 'task-88',
          taskName: 'Sync Billing CSV',
          failCount: 1,
          lastError: 'HTTP 502 Bad Gateway',
        },
        {
          taskId: 'task-42',
          taskName: 'Nightly DB Backup',
          failCount: 3,
          lastError: 'ETIMEDOUT connecting with token acf_supersecretkey9999',
        },
      ],
    },
    approvals: {
      pendingCount: 2,
      oldestPendingMinutes: 18,
    },
    sessions: {
      totalInWindow: 15,
      runningCount: 3,
      waitingApprovalCount: 1,
      failedCount: 0,
    },
    integrations: {
      unhealthyMcpCount: 0,
      failingSubscriptionsCount: 1,
      deadLetterCount: 0,
      expiringCredentialsCount: 2,
    },
    actionItems: [],
    degradedSections: [],
    ...overrides,
  };
}

function createSamplePresence(overrides: Partial<PresenceOverview> = {}): PresenceOverview {
  return {
    executors: {
      online: 4,
      offline: 1,
      busy: 2,
      total: 5,
      heartbeatThresholdSeconds: 60,
      personalNodes: [
        {
          id: 'node-2',
          source: 'node',
          name: 'offline-lab',
          deviceFingerprint: 'fp-2',
          ownerUserId: 1,
          executorId: 'exec-2',
          capabilityProfile: 'shared',
          status: 'offline',
          online: false,
          busy: false,
          runningTaskCount: 0,
          clientVersion: '2.6.0',
          lastHeartbeatAt: null,
        },
        {
          id: 'node-1',
          source: 'node',
          name: 'mac-studio-ops',
          deviceFingerprint: 'fp-1',
          ownerUserId: 1,
          executorId: 'exec-1',
          capabilityProfile: 'personal',
          status: 'online',
          online: true,
          busy: true,
          runningTaskCount: 2,
          clientVersion: '2.7.0',
          lastHeartbeatAt: '2026-12-26T19:44:55.000Z',
        },
      ],
    },
    employees: [
      {
        employeeId: 'emp-idle',
        name: 'DocHelper',
        title: 'Docs',
        avatar: null,
        employeeStatus: 'active',
        state: 'idle',
        activeSessionCount: 0,
        waitingApprovalCount: 0,
        lastActivityAt: null,
        boundNodeOnline: null,
      },
      {
        employeeId: 'emp-busy',
        name: 'QA-Sentinel',
        title: 'QA',
        avatar: null,
        employeeStatus: 'active',
        state: 'busy',
        activeSessionCount: 2,
        waitingApprovalCount: 0,
        lastActivityAt: '2026-12-26T19:44:00.000Z',
        boundNodeOnline: true,
      },
      {
        employeeId: 'emp-wait',
        name: 'ReleaseBot',
        title: 'Release',
        avatar: null,
        employeeStatus: 'active',
        state: 'waiting_approval',
        activeSessionCount: 1,
        waitingApprovalCount: 1,
        lastActivityAt: '2026-12-26T19:44:30.000Z',
        boundNodeOnline: true,
      },
    ],
    activeSessions: [
      {
        sessionId: 'sess-991',
        title: 'Deploy prod canary',
        kind: 'employee',
        status: 'waiting_approval',
        waitingKind: 'tool_approval',
        waitingFor: 'shell.exec',
        pendingApprovalCount: 1,
        employeeId: 'emp-wait',
        employeeName: 'ReleaseBot',
        startedAt: '2026-12-26T19:20:00.000Z',
        updatedAt: '2026-12-26T19:44:30.000Z',
      },
    ],
    checkedAt: '2026-12-26T19:45:00.000Z',
    degraded: false,
    degradedSections: [],
    ...overrides,
  };
}

function createClearKillSwitch(): KillSwitchActiveSnapshot {
  return {
    anyActive: false,
    globalPaused: false,
    global: null,
    activeProjects: [],
    activeProjectCount: 0,
    checkedAt: '2026-12-26T19:45:00.000Z',
  };
}

describe('INNOV-13: registerInnovRadarCommands', () => {
  it('registers radar and init-ci subcommands onto a Commander program', () => {
    const root = new Command('acf');
    registerInnovRadarCommands(root);

    const names = root.commands.map((c) => c.name());
    expect(names).toContain('radar');
    expect(names).toContain('init-ci');

    const radar = root.commands.find((c) => c.name() === 'radar')!;
    const radarFlags = radar.options.map((o) => o.long);
    expect(radarFlags).toEqual(expect.arrayContaining(['--hours', '--json']));

    const initCi = root.commands.find((c) => c.name() === 'init-ci')!;
    const initCiFlags = initCi.options.map((o) => o.long);
    expect(initCiFlags).toEqual(
      expect.arrayContaining(['--provider', '--output', '--strict', '--json']),
    );
  });
});

describe('INNOV-13: pure radar rendering helpers', () => {
  it('renders health progress bar across thresholds and clamps invalid scores', () => {
    expect(renderHealthProgressBar(100, 10)).toBe('[██████████] 100/100');
    expect(renderHealthProgressBar(0, 10)).toBe('[░░░░░░░░░░] 0/100');
    expect(renderHealthProgressBar(75, 20)).toBe('[███████████████░░░░░] 75/100');
    expect(renderHealthProgressBar(-15, 10)).toBe('[░░░░░░░░░░] 0/100');
    expect(renderHealthProgressBar(250, 10)).toBe('[██████████] 100/100');
    expect(renderHealthProgressBar(Number.NaN, 10)).toBe('[░░░░░░░░░░] 0/100');
  });

  it('formats kill-switch lamp across clear, project paused, global paused, and unknown states', () => {
    expect(formatKillSwitchLamp(null)).toContain('UNKNOWN');
    expect(formatKillSwitchLamp(createClearKillSwitch())).toContain('ARMED / CLEAR');

    const projectPaused = formatKillSwitchLamp({
      anyActive: true,
      globalPaused: false,
      global: null,
      activeProjects: [
        { scopeId: 'proj-alpha', paused: true, reason: 'incident', by: 'alice', at: '2026-12-26T19:00:00Z' },
        { scopeId: 'proj-beta', paused: true, reason: 'incident', by: 'alice', at: '2026-12-26T19:00:00Z' },
        { scopeId: 'proj-gamma', paused: true, reason: 'incident', by: 'alice', at: '2026-12-26T19:00:00Z' },
        { scopeId: 'proj-delta', paused: true, reason: 'incident', by: 'alice', at: '2026-12-26T19:00:00Z' },
      ],
      activeProjectCount: 4,
      checkedAt: '2026-12-26T19:45:00Z',
    });
    expect(projectPaused).toContain('PROJECT PAUSED (4)');
    expect(projectPaused).toContain('proj-alpha, proj-beta, proj-gamma +1 more');

    const globalPaused = formatKillSwitchLamp({
      anyActive: true,
      globalPaused: true,
      global: {
        paused: true,
        reason: '\u001b[31mEmergency\u001b[0m leak acf_deadbeef123456',
        by: 'sre-admin',
        at: '2026-12-26T19:40:00Z',
      },
      activeProjects: [
        { scopeId: 'proj-1', paused: true, reason: 'r', by: 'sre', at: '2026-12-26T19:40:00Z' },
      ],
      activeProjectCount: 1,
      checkedAt: '2026-12-26T19:45:00Z',
    });
    expect(globalPaused).toContain('GLOBAL PAUSED');
    expect(globalPaused).toContain('by sre-admin');
    expect(globalPaused).toContain('+1 project(s)');
    expect(globalPaused).not.toContain('\u001b[');
    expect(globalPaused).not.toContain('acf_deadbeef123456');
  });

  it('summarizes and renders a compact single-screen ANSI radar with redaction & priority ordering', () => {
    const opsBriefing = createSampleBriefing();
    const presence = createSamplePresence();
    const killSwitch = createClearKillSwitch();
    const summary = summarizeRadarSnapshot({ opsBriefing, presence, killSwitch });

    expect(summary).toEqual({
      healthScore: 90,
      healthLevel: 'healthy',
      killSwitchStatus: 'clear',
      activeEmployeeCount: 2,
      totalEmployeeCount: 3,
      onlinePersonalNodeCount: 1,
      totalPersonalNodeCount: 2,
      pendingApprovalCount: 2,
      topFailingTaskCount: 2,
    });

    const snapshot: OpsRadarSnapshot = {
      generatedAt: opsBriefing.generatedAt,
      windowHours: 24,
      degraded: false,
      summary,
      opsBriefing,
      presence,
      killSwitch,
      partialErrors: [],
    };

    const output = renderOpsRadar(snapshot);
    const lines = output.split('\n');

    // Single-screen information density check
    expect(lines.length).toBeLessThan(35);
    expect(output).toContain('ACF OPS RADAR');
    expect(output).toContain('[██████████████████░░] 90/100');
    expect(output).toContain('ARMED / CLEAR');
    expect(output).toContain('active=2/3');
    expect(output).toContain('online=1/2');
    expect(output).toContain('pending=2');
    expect(output).toContain('oldest=18m');
    expect(output).toContain('Deploy prod canary');

    // Priority ordering: waiting_approval before busy; higher failCount before lower failCount
    expect(output.indexOf('ReleaseBot')).toBeLessThan(output.indexOf('QA-Sentinel'));
    expect(output.indexOf('Nightly DB Backup')).toBeLessThan(output.indexOf('Sync Billing CSV'));

    // Busy/online personal node shown before offline node
    expect(output.indexOf('mac-studio-ops')).toBeLessThan(output.indexOf('offline-lab'));

    // Credential leaked inside task error must be redacted
    expect(output).not.toContain('acf_supersecretkey9999');
  });

  it('renders partial degradation notices and missing subsystem fallbacks cleanly', () => {
    const opsBriefing = createSampleBriefing({
      healthScore: 52,
      healthLevel: 'critical',
      approvals: { pendingCount: 0, oldestPendingMinutes: null },
      executions: {
        total: 10,
        succeeded: 5,
        failed: 5,
        running: 0,
        passRatePct: 50,
        topFailingTasks: [],
      },
      degradedSections: ['integrations'],
    });
    const summary = summarizeRadarSnapshot({
      opsBriefing,
      presence: null,
      killSwitch: null,
    });
    const snapshot: OpsRadarSnapshot = {
      generatedAt: opsBriefing.generatedAt,
      windowHours: 12,
      degraded: true,
      summary,
      opsBriefing,
      presence: null,
      killSwitch: null,
      partialErrors: [
        {
          source: 'presence',
          endpoint: '/presence/overview',
          message: '503 Service Unavailable',
        },
        {
          source: 'killSwitch',
          endpoint: '/agent/kill-switch/active',
          message: '403 Forbidden',
        },
      ],
    };

    const output = renderOpsRadar(snapshot);
    expect(output).toContain('STATUS: CRITICAL');
    expect(output).toContain('UNKNOWN (kill-switch telemetry unavailable)');
    expect(output).toContain('unavailable (presence/overview failed)');
    expect(output).toContain('Degraded Telemetry Notice');
    expect(output).toContain('/presence/overview');
    expect(output).toContain('/agent/kill-switch/active');
    expect(output).toContain('briefing:integrations');
    expect(output).toContain('0 failing tasks');
    expect(output).toContain('pending=0 (clear)');
  });
});

describe('INNOV-13: acf radar CLI & parallel telemetry fetching', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let errSpy: ReturnType<typeof vi.spyOn>;
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let stderrWriteSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    oraInstances.length = 0;
    classifyState.value = 'unknown';
    mockedGet.mockReset();
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    stderrWriteSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((code?: number | string | null) => {
      throw new ExitSignal(Number(code ?? 0));
    });
  });

  afterEach(() => {
    logSpy.mockRestore();
    errSpy.mockRestore();
    stderrWriteSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it('fetches all three radar endpoints in parallel before any promise settles', async () => {
    const resolvers: Array<() => void> = [];
    mockedGet.mockImplementation((endpoint: string) => {
      return new Promise((resolve) => {
        resolvers.push(() => {
          if (endpoint === '/ops-briefing/summary') resolve(createSampleBriefing());
          else if (endpoint === '/presence/overview') resolve(createSamplePresence());
          else resolve(createClearKillSwitch());
        });
      });
    });

    const pending = fetchOpsRadarSnapshot(48);
    // All 3 endpoints must be dispatched immediately in parallel
    expect(mockedGet).toHaveBeenCalledTimes(3);
    expect(mockedGet).toHaveBeenNthCalledWith(1, '/ops-briefing/summary', { windowHours: 48 });
    expect(mockedGet).toHaveBeenNthCalledWith(2, '/presence/overview');
    expect(mockedGet).toHaveBeenNthCalledWith(3, '/agent/kill-switch/active');

    for (const resolve of resolvers) resolve();
    const snapshot = await pending;
    expect(snapshot.degraded).toBe(false);
    expect(snapshot.summary.healthScore).toBe(90);
    expect(snapshot.summary.killSwitchStatus).toBe('clear');
  });

  it('degrades gracefully when one endpoint fails while others succeed', async () => {
    mockedGet.mockImplementation(async (endpoint: string) => {
      if (endpoint === '/ops-briefing/summary') return createSampleBriefing();
      if (endpoint === '/presence/overview') return createSamplePresence();
      throw new Error('503 kill-switch cache unreachable');
    });

    const cmd = radarCommand();
    applySilentOverride(cmd);
    await cmd.parseAsync(['--hours', '12', '--json'], { from: 'user' });

    expect(logSpy).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(String(logSpy.mock.calls[0][0])) as OpsRadarSnapshot;
    expect(parsed.degraded).toBe(true);
    expect(parsed.killSwitch).toBeNull();
    expect(parsed.summary.killSwitchStatus).toBe('unknown');
    expect(parsed.partialErrors).toHaveLength(1);
    expect(parsed.partialErrors[0].endpoint).toBe('/agent/kill-switch/active');
  });

  it('renders human-readable radar to stdout when --json is not set', async () => {
    mockedGet.mockImplementation(async (endpoint: string) => {
      if (endpoint === '/ops-briefing/summary') return createSampleBriefing();
      if (endpoint === '/presence/overview') return createSamplePresence();
      return createClearKillSwitch();
    });

    const cmd = radarCommand();
    applySilentOverride(cmd);
    await cmd.parseAsync([], { from: 'user' });

    expect(logSpy).toHaveBeenCalledTimes(1);
    const rendered = String(logSpy.mock.calls[0][0]);
    expect(rendered).toContain('ACF OPS RADAR');
    expect(rendered).toContain('90/100');
    expect(oraInstances[0].stop).toHaveBeenCalledTimes(1);
  });

  it('exits with network exit code when all three radar endpoints fail', async () => {
    classifyState.value = 'network';
    mockedGet.mockRejectedValue(new Error('ECONNREFUSED'));

    const cmd = radarCommand();
    applySilentOverride(cmd);
    await expect(cmd.parseAsync([], { from: 'user' })).rejects.toMatchObject({
      code: EXIT_CODES.NETWORK,
    });
    expect(oraInstances[0].fail).toHaveBeenCalledWith('Failed to fetch ops radar telemetry');
  });

  it('rejects out-of-range or non-integer --hours via Commander parser', async () => {
    for (const bad of ['0', '169', 'abc', '2.5']) {
      const cmd = radarCommand();
      applySilentOverride(cmd);
      await expect(cmd.parseAsync(['--hours', bad], { from: 'user' })).rejects.toBeInstanceOf(
        CommanderError,
      );
    }
    expect(mockedGet).not.toHaveBeenCalled();
  });
});

describe('INNOV-13: pure CI/CD pipeline generator', () => {
  it('validates providers and resolves default paths', () => {
    expect(parseCiProvider('github')).toBe('github');
    expect(parseCiProvider(' GitLab ')).toBe('gitlab');
    expect(() => parseCiProvider('jenkins')).toThrow();
    expect(defaultCiOutputPath('github')).toBe('.github/workflows/acf-gate.yml');
    expect(defaultCiOutputPath('gitlab')).toBe('.gitlab-ci.yml');
  });

  it('generates enterprise GitHub Actions YAML (standard and strict) with zero hardcoded secrets', () => {
    const standard = generateCiPipeline({ provider: 'github', strict: false });
    const strict = generateCiPipeline({ provider: 'github', strict: true });

    expect(standard.provider).toBe('github');
    expect(standard.stages).toEqual(['doctor', 'sop-validate', 'employee-preflight']);
    expect(standard.requiredSecrets).toEqual(['ACF_API_URL', 'ACF_TOKEN', 'ACF_EMPLOYEE_ID']);
    expect(standard.optionalSecrets).toEqual(['ACF_API_KEY']);
    expect(standard.yaml).not.toContain('\t');
    expect(standard.yaml).toContain('name: AutoCodeFlow Enterprise Gate');
    expect(standard.yaml).toContain('contents: read');
    expect(standard.yaml).toContain('ACF_API_URL: ${{ secrets.ACF_API_URL }}');
    expect(standard.yaml).toContain('ACF_TOKEN: ${{ secrets.ACF_TOKEN }}');
    expect(standard.yaml).toContain('ACF_API_KEY: ${{ secrets.ACF_API_KEY }}');
    expect(standard.yaml).toContain('ACF_EMPLOYEE_ID: ${{ vars.ACF_EMPLOYEE_ID || secrets.ACF_EMPLOYEE_ID }}');
    // ADMIN/JWT-only gates must use ACF_TOKEN (and unset ACF_API_KEY so it cannot shadow JWT & 403)
    expect(standard.yaml).toContain('if [ -z "${ACF_API_URL:-}" ] || [ -z "${ACF_TOKEN:-}" ]');
    expect(standard.yaml).toContain('unset ACF_API_KEY');
    expect(standard.yaml).toContain('acf doctor');
    expect(standard.yaml).toContain('acf sop validate "$sop_file"');
    expect(standard.yaml).toContain('acf employee-preflight "${ACF_EMPLOYEE_ID}"');
    expect(standard.yaml).not.toContain('acf employee-preflight "${ACF_EMPLOYEE_ID}" --strict');

    expect(strict.strict).toBe(true);
    expect(strict.yaml).toContain('ACF_CI_STRICT: "true"');
    expect(strict.yaml).toContain('acf doctor --json');
    expect(strict.yaml).toContain('acf sop validate "$sop_file" --json');
    expect(strict.yaml).toContain('acf employee-preflight "${ACF_EMPLOYEE_ID}" --strict');
    expect(strict.yaml).toContain('Strict mode requires ACF_EMPLOYEE_ID to be configured.');

    // Zero hardcoded credentials, JWTs, API keys, or URLs
    for (const yaml of [standard.yaml, strict.yaml]) {
      expect(redactCredentialText(yaml)).toBe(yaml);
      expect(yaml).not.toMatch(/https?:\/\//);
      expect(yaml).not.toMatch(/acf_[A-Za-z0-9_-]{8,}/);
      expect(yaml).not.toMatch(/eyJ[A-Za-z0-9_-]+\./);
    }
  });

  it('generates enterprise GitLab CI YAML (standard and strict) with POSIX sh & zero hardcoded secrets', () => {
    const standard = generateCiPipeline({ provider: 'gitlab', strict: false });
    const strict = generateCiPipeline({ provider: 'gitlab', strict: true });

    expect(standard.requiredSecrets).toEqual(['ACF_API_URL', 'ACF_TOKEN', 'ACF_EMPLOYEE_ID']);
    expect(standard.optionalSecrets).toEqual(['ACF_API_KEY']);
    expect(standard.yaml).not.toContain('\t');
    expect(standard.yaml).toContain('stages:');
    expect(standard.yaml).toContain('image: node:22-alpine');
    expect(standard.yaml).toContain('if [ -z "${ACF_API_URL:-}" ] || [ -z "${ACF_TOKEN:-}" ]');
    expect(standard.yaml).toContain('unset ACF_API_KEY');
    expect(standard.yaml).toContain('acf:doctor:');
    expect(standard.yaml).toContain('acf:sop-validate:');
    expect(standard.yaml).toContain('acf:employee-preflight:');
    expect(standard.yaml).toContain('acf doctor');
    expect(standard.yaml).toContain('acf sop validate "$sop_file"');
    expect(standard.yaml).toContain('acf employee-preflight "${ACF_EMPLOYEE_ID}"');
    expect(standard.yaml).not.toContain('pipefail');
    expect(standard.yaml).not.toContain('[[');

    expect(strict.yaml).toContain('ACF_CI_STRICT: "true"');
    expect(strict.yaml).toContain('acf doctor --json');
    expect(strict.yaml).toContain('acf sop validate "$sop_file" --json');
    expect(strict.yaml).toContain('acf employee-preflight "${ACF_EMPLOYEE_ID}" --strict');

    for (const yaml of [standard.yaml, strict.yaml]) {
      expect(redactCredentialText(yaml)).toBe(yaml);
      expect(yaml).not.toMatch(/https?:\/\//);
      expect(yaml).not.toMatch(/acf_[A-Za-z0-9_-]{8,}/);
      expect(yaml).not.toMatch(/eyJ[A-Za-z0-9_-]+\./);
    }
  });
});

describe('INNOV-13: traversal-safe output path resolution & file writer', () => {
  let tmpWorkspace = '';
  let tmpOutside = '';

  beforeEach(async () => {
    tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), 'acf-init-ci-ws-'));
    tmpOutside = await fs.mkdtemp(path.join(os.tmpdir(), 'acf-init-ci-out-'));
  });

  afterEach(async () => {
    if (tmpWorkspace) await fs.rm(tmpWorkspace, { recursive: true, force: true });
    if (tmpOutside) await fs.rm(tmpOutside, { recursive: true, force: true });
  });

  it('resolves valid relative workspace paths cleanly', () => {
    const res = resolveSafeOutputPath('.github/workflows/acf-gate.yml', tmpWorkspace);
    expect(res.relativePath).toBe('.github/workflows/acf-gate.yml');
    expect(res.resolvedPath).toBe(path.join(path.resolve(tmpWorkspace), '.github', 'workflows', 'acf-gate.yml'));
  });

  it('rejects path traversal, absolute paths, drive prefixes, blank, and control chars', () => {
    const dangerousPaths = [
      '',
      '   ',
      '.',
      './',
      '../outside.yml',
      '..\\outside.yml',
      '.github/../../outside.yml',
      '/etc/passwd',
      '/tmp/acf-gate.yml',
      '\\windows\\system32\\gate.yml',
      'C:\\evil\\gate.yml',
      'ci/gate\u0000.yml',
      'ci/gate\n.yml',
    ];
    for (const p of dangerousPaths) {
      expect(() => resolveSafeOutputPath(p, tmpWorkspace)).toThrow(UsageError);
    }
  });

  it('creates nested directories and writes YAML safely inside workspace', async () => {
    const generated = generateCiPipeline({ provider: 'github', strict: true });
    const written = await writeCiPipelineFile(
      '.github/workflows/acf-gate.yml',
      generated.yaml,
      tmpWorkspace,
    );
    expect(written.relativePath).toBe('.github/workflows/acf-gate.yml');
    expect(written.bytes).toBe(Buffer.byteLength(generated.yaml, 'utf-8'));

    const onDisk = await fs.readFile(written.resolvedPath, 'utf-8');
    expect(onDisk).toBe(generated.yaml);
  });

  it('blocks symlink directory escapes, symlink destinations, and directory overwrites', async () => {
    const escapedLink = path.join(tmpWorkspace, 'escaped-dir');
    await fs.symlink(tmpOutside, escapedLink);
    await expect(
      writeCiPipelineFile('escaped-dir/acf-gate.yml', 'name: evil\n', tmpWorkspace),
    ).rejects.toThrow(UsageError);

    const existingDir = path.join(tmpWorkspace, 'existing-dir');
    await fs.mkdir(existingDir);
    await expect(
      writeCiPipelineFile('existing-dir', 'name: evil\n', tmpWorkspace),
    ).rejects.toThrow(UsageError);

    const outsideFile = path.join(tmpOutside, 'target.yml');
    await fs.writeFile(outsideFile, 'original', 'utf-8');
    const fileLink = path.join(tmpWorkspace, 'link.yml');
    await fs.symlink(outsideFile, fileLink);
    await expect(
      writeCiPipelineFile('link.yml', 'overwritten', tmpWorkspace),
    ).rejects.toThrow(UsageError);
    expect(await fs.readFile(outsideFile, 'utf-8')).toBe('original');
  });
});

describe('INNOV-13: acf init-ci CLI execution', () => {
  let tmpWorkspace = '';
  let originalCwd = '';
  let stdoutChunks: string[] = [];
  let stdoutSpy: ReturnType<typeof vi.spyOn>;
  let logSpy: ReturnType<typeof vi.spyOn>;
  let errSpy: ReturnType<typeof vi.spyOn>;
  let stderrWriteSpy: ReturnType<typeof vi.spyOn>;
  let exitSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), 'acf-cli-init-ci-'));
    originalCwd = process.cwd();
    process.chdir(tmpWorkspace);
    stdoutChunks = [];
    stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      stdoutChunks.push(String(chunk));
      return true;
    });
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    stderrWriteSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((code?: number | string | null) => {
      throw new ExitSignal(Number(code ?? 0));
    });
  });

  afterEach(async () => {
    process.chdir(originalCwd);
    stdoutSpy.mockRestore();
    logSpy.mockRestore();
    errSpy.mockRestore();
    stderrWriteSpy.mockRestore();
    exitSpy.mockRestore();
    if (tmpWorkspace) await fs.rm(tmpWorkspace, { recursive: true, force: true });
  });

  it('previews GitHub Actions YAML on stdout when --output is omitted', async () => {
    const cmd = initCiCommand();
    applySilentOverride(cmd);
    await cmd.parseAsync(['--provider', 'github', '--strict'], { from: 'user' });

    const out = stdoutChunks.join('');
    expect(out).toContain('name: AutoCodeFlow Enterprise Gate');
    expect(out).toContain('acf employee-preflight "${ACF_EMPLOYEE_ID}" --strict');
    expect(await fs.readdir(tmpWorkspace)).toEqual([]);
  });

  it('emits structured JSON metadata in preview mode with --json', async () => {
    const cmd = initCiCommand();
    applySilentOverride(cmd);
    await cmd.parseAsync(['--provider', 'gitlab', '--strict', '--json'], { from: 'user' });

    expect(logSpy).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(String(logSpy.mock.calls[0][0])) as Record<string, unknown>;
    expect(payload.ok).toBe(true);
    expect(payload.mode).toBe('preview');
    expect(payload.provider).toBe('gitlab');
    expect(payload.strict).toBe(true);
    expect(payload.defaultPath).toBe('.gitlab-ci.yml');
    expect(String(payload.yaml)).toContain('acf:employee-preflight:');
  });

  it('writes pipeline YAML safely to disk when --output is provided', async () => {
    const cmd = initCiCommand();
    applySilentOverride(cmd);
    await cmd.parseAsync(
      ['--provider', 'github', '--strict', '--output', '.github/workflows/acf-gate.yml'],
      { from: 'user' },
    );

    const written = await fs.readFile(
      path.join(tmpWorkspace, '.github/workflows/acf-gate.yml'),
      'utf-8',
    );
    expect(written).toContain('acf doctor --json');
    expect(written).toContain('acf sop validate "$sop_file" --json');
    expect(written).toContain('acf employee-preflight "${ACF_EMPLOYEE_ID}" --strict');
    expect(logSpy).toHaveBeenCalled();
  });

  it('rejects path traversal and blank --output with exit code 2 without creating files', async () => {
    for (const badPath of ['../outside.yml', '/tmp/escape.yml', '']) {
      const cmd = initCiCommand();
      applySilentOverride(cmd);
      await expect(
        cmd.parseAsync(['--provider', 'gitlab', '--output', badPath], { from: 'user' }),
      ).rejects.toMatchObject({ code: EXIT_CODES.USAGE });
    }
    expect(await fs.readdir(tmpWorkspace)).toEqual([]);
  });

  it('rejects missing or unknown --provider via Commander', async () => {
    const missingCmd = initCiCommand();
    applySilentOverride(missingCmd);
    await expect(missingCmd.parseAsync([], { from: 'user' })).rejects.toBeInstanceOf(
      CommanderError,
    );

    const invalidCmd = initCiCommand();
    applySilentOverride(invalidCmd);
    await expect(
      invalidCmd.parseAsync(['--provider', 'bitbucket'], { from: 'user' }),
    ).rejects.toBeInstanceOf(CommanderError);
  });
});
