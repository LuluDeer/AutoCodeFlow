// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 954 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 46 · CLI-2: Architecture Doctor, LLM Gateway Dry-Run, SOP GitOps
 * Validate/Pull, and Multi-Employee Orchestration Graph CLI.
 *
 * Covers:
 *   1. acf doctor [--checks <csv>] [--json]
 *   2. acf gateway dry-run --model <aliasOrModel> [--key-id <id>] [--tokens <n>] [--max-tokens <n>] [--vision] [--tools] [--json]
 *   3. acf sop validate <file> [--slug <slug>] [--expected-hash <sha256>] [--json]
 *      acf sop pull <slug> [-o <file>] [--json]
 *   4. acf orch list | export <graphId> [-o <file>] | validate <file> | status <runId>
 *   5. VALUE_TAKING_OPTIONS guard for new value-taking flags
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { Command, CommanderError } from 'commander';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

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

import { get, getRaw, post, put, patch, del } from '../client.js';
import { doctorCommand, DOCTOR_CHECK_IDS } from '../commands/doctor.js';
import { gatewayCommand } from '../commands/gateway.js';
import { sopCommand, renderDeclarativeSopMarkdown } from '../commands/sop.js';
import {
  orchestrationCommand,
  normalizeGraphValidatePayload,
} from '../commands/orchestration.js';
import { tasksCommand } from '../commands/tasks.js';
import { appsCommand } from '../commands/apps.js';
import { deployCommand } from '../commands/deploy.js';
import { approvalCommand } from '../commands/approval.js';
import { mutexCommand } from '../commands/mutex.js';
import { projectsCommand } from '../commands/projects.js';
import { templateCommand } from '../commands/template.js';
import { executorsCommand } from '../commands/executors.js';
import { artifactCommand } from '../commands/artifact.js';
import { execCommand } from '../commands/exec.js';
import { agentCommand } from '../commands/agent.js';
import { evidenceCommand } from '../commands/evidence.js';
import { mcpCommand } from '../commands/mcp.js';
import { snippetsCommand } from '../commands/snippets.js';
import { subscriptionsCommand } from '../commands/subscriptions.js';
import { isJsonInvocation } from '../ui.js';

const mockedGet = vi.mocked(get);
const mockedGetRaw = vi.mocked(getRaw);
const mockedPost = vi.mocked(post);
const mockedPut = vi.mocked(put);
const mockedPatch = vi.mocked(patch);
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

let tempDir: string;

beforeEach(async () => {
  vi.clearAllMocks();
  oraInstances.length = 0;
  classifyState.value = 'unknown';
  process.exitCode = undefined;
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'acf-cli2-test-'));
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
  await fs.rm(tempDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// 1. acf doctor
// ---------------------------------------------------------------------------
describe('acf doctor', () => {
  const makeDoctorReport = (overallState: 'ok' | 'warn' | 'problem') => ({
    generatedAt: '2026-12-26T18:30:00.000Z',
    overallState,
    readOnly: true,
    configFingerprint: 'a1b2c3d4e5f60708',
    checksExecuted: [...DOCTOR_CHECK_IDS],
    counts: {
      total: 7,
      ok: overallState === 'ok' ? 7 : 5,
      warn: overallState === 'warn' ? 2 : 1,
      problem: overallState === 'problem' ? 1 : 0,
      unknown: 0,
    },
    checks: DOCTOR_CHECK_IDS.map((id, idx) => ({
      id,
      title: `Check ${idx + 1}`,
      state:
        overallState === 'problem' && id === 'encryption'
          ? 'problem'
          : overallState === 'warn' && id === 'pricing_coverage'
            ? 'warn'
            : 'ok',
      summary: `${id} summary`,
      remediation:
        overallState !== 'ok' && (id === 'encryption' || id === 'pricing_coverage')
          ? `Fix ${id} configuration`
          : undefined,
      durationMs: 4 + idx,
      metrics: {},
    })),
    summaryMarkdown: '# Doctor Summary',
  });

  it('calls GET /health/doctor, renders 7-row diagnostic table & fingerprint, exits 0 on ok', async () => {
    mockedGet.mockResolvedValueOnce(makeDoctorReport('ok'));
    const logs = captureConsoleLog();

    await runCmd(doctorCommand(), ['doctor']);

    expect(mockedGet).toHaveBeenCalledWith('/health/doctor');
    const output = logs.join('\n');
    expect(output).toContain('a1b2c3d4e5f60708');
    expect(output).toContain('table(7)');
    expect(output).toContain('infra');
    expect(output).toContain('encryption');
    expect(process.exitCode).toBe(0);
  });

  it('passes canonical deduplicated ?checks= csv and exits 0 on warn with remediation', async () => {
    mockedGet.mockResolvedValueOnce(makeDoctorReport('warn'));
    const logs = captureConsoleLog();

    await runCmd(doctorCommand(), [
      'doctor',
      '--checks',
      'encryption,infra,infra,key_pools',
    ]);

    expect(mockedGet).toHaveBeenCalledWith('/health/doctor', {
      checks: 'infra,key_pools,encryption',
    });
    const output = logs.join('\n');
    expect(output).toContain('Remediation');
    expect(output).toContain('Fix pricing_coverage configuration');
    expect(process.exitCode).toBe(0);
  });

  it('sets exitCode = 1 when overallState is problem (human and --json)', async () => {
    const report = makeDoctorReport('problem');
    mockedGet.mockResolvedValueOnce(report);
    const logs = captureConsoleLog();

    await runCmd(doctorCommand(), ['doctor', '--json']);

    expect(JSON.parse(logs.join('\n'))).toEqual(report);
    expect(process.exitCode).toBe(1);
  });

  it('exits with EXIT_CODES.NETWORK (4) on connection failure (human & --json)', async () => {
    classifyState.value = 'network';
    mockedGet.mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:3105'));

    await expect(runCmd(doctorCommand(), ['doctor'])).rejects.toThrow(
      /process\.exit\(4\)/,
    );
    expect(oraInstances.at(-1)?.fail).toHaveBeenCalledWith(
      'Failed to connect to control plane',
    );

    mockedGet.mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:3105'));
    await expect(runCmd(doctorCommand(), ['doctor', '--json'])).rejects.toThrow(
      /process\.exit\(4\)/,
    );
    expect(oraInstances.at(-1)?.stop).toHaveBeenCalled();
    expect(oraInstances.at(-1)?.fail).not.toHaveBeenCalled();
  });

  it('rejects unknown check IDs locally before calling API', async () => {
    await expect(
      runCmd(doctorCommand(), ['doctor', '--checks', 'infra,unknown_domain']),
    ).rejects.toBeInstanceOf(CommanderError);
    expect(mockedGet).not.toHaveBeenCalled();
  });

  it('maps auth error (401) through standard emitError (exit 3)', async () => {
    classifyState.value = 'auth';
    mockedGet.mockRejectedValueOnce(new Error('Unauthorized'));

    await expect(runCmd(doctorCommand(), ['doctor'])).rejects.toThrow(
      /process\.exit\(3\)/,
    );
  });

  it('--fix --dry-run previews via POST /health/doctor/fix with dryRun=true (human & --json)', async () => {
    const dryRunReport = {
      dryRun: true,
      executedAt: '2026-12-26T21:00:00.000Z',
      actions: [
        {
          actionId: 'expire_stale_im_pairings',
          status: 'would_fix',
          affectedCount: 3,
          summary: 'Would expire 3 stale IM pairing requests',
        },
        {
          actionId: 'clear_stale_resume_markers',
          status: 'noop',
          affectedCount: 0,
          summary: 'No stale resume markers older than 72h',
        },
      ],
    };
    mockedPost.mockResolvedValueOnce(dryRunReport);
    const logs = captureConsoleLog();

    await runCmd(doctorCommand(), [
      'doctor',
      '--fix',
      '--actions',
      'clear_stale_resume_markers,expire_stale_im_pairings',
      '--ttl-hours',
      '72',
      '--dry-run',
    ]);

    expect(mockedPost).toHaveBeenCalledTimes(1);
    expect(mockedPost).toHaveBeenCalledWith('/health/doctor/fix', {
      dryRun: true,
      actions: ['expire_stale_im_pairings', 'clear_stale_resume_markers'],
      resumeMarkerTtlHours: 72,
    });
    expect(logs.join('\n')).toContain('DRY RUN');
    expect(logs.join('\n')).toContain('expire_stale_im_pairings');
    expect(process.exitCode).toBe(0);

    // --json dry-run emits raw DoctorFixReport
    mockedPost.mockResolvedValueOnce(dryRunReport);
    const jsonLogs = captureConsoleLog();
    await runCmd(doctorCommand(), ['doctor', '--fix', '--dry-run', '--json']);
    expect(JSON.parse(jsonLogs.join('\n'))).toEqual(dryRunReport);
  });

  it('--fix without --yes in non-interactive mode previews then exits 2 without writing (dryRun=false never sent)', async () => {
    mockedPost.mockResolvedValueOnce({
      dryRun: true,
      executedAt: '2026-12-26T21:00:00.000Z',
      actions: [
        { actionId: 'expire_stale_im_pairings', status: 'would_fix', affectedCount: 2, summary: '2 stale' },
      ],
    });
    captureConsoleLog();

    await expect(runCmd(doctorCommand(), ['doctor', '--fix'])).rejects.toThrow(
      /process\.exit\(2\)/,
    );
    expect(mockedPost).toHaveBeenCalledTimes(1);
    expect(mockedPost).toHaveBeenCalledWith('/health/doctor/fix', { dryRun: true });
  });

  it('--fix --yes previews dryRun=true first, then executes dryRun=false', async () => {
    const preview = {
      dryRun: true,
      executedAt: '2026-12-26T21:00:00.000Z',
      actions: [
        { actionId: 'prune_expired_durable_approvals', status: 'would_fix', affectedCount: 4, summary: '4 expired' },
      ],
    };
    const applied = {
      dryRun: false,
      executedAt: '2026-12-26T21:00:01.000Z',
      actions: [
        { actionId: 'prune_expired_durable_approvals', status: 'fixed', affectedCount: 4, summary: 'Pruned 4 expired' },
      ],
    };
    mockedPost.mockResolvedValueOnce(preview).mockResolvedValueOnce(applied);
    const logs = captureConsoleLog();

    await runCmd(doctorCommand(), [
      'doctor',
      '--fix',
      '--actions',
      'prune_expired_durable_approvals',
      '--yes',
      '--json',
    ]);

    expect(mockedPost).toHaveBeenCalledTimes(2);
    expect(mockedPost).toHaveBeenNthCalledWith(1, '/health/doctor/fix', {
      dryRun: true,
      actions: ['prune_expired_durable_approvals'],
    });
    expect(mockedPost).toHaveBeenNthCalledWith(2, '/health/doctor/fix', {
      dryRun: false,
      actions: ['prune_expired_durable_approvals'],
    });
    expect(JSON.parse(logs.join('\n'))).toEqual(applied);
    expect(process.exitCode).toBe(0);
  });

  it('rejects invalid --fix flag combinations and out-of-range --ttl-hours', async () => {
    await expect(
      runCmd(doctorCommand(), ['doctor', '--dry-run']),
    ).rejects.toThrow(/process\.exit\(2\)/);
    await expect(
      runCmd(doctorCommand(), ['doctor', '--fix', '--checks', 'infra']),
    ).rejects.toThrow(/process\.exit\(2\)/);
    await expect(
      runCmd(doctorCommand(), ['doctor', '--fix', '--actions', 'unknown_action']),
    ).rejects.toBeInstanceOf(CommanderError);
    await expect(
      runCmd(doctorCommand(), ['doctor', '--fix', '--ttl-hours', '0']),
    ).rejects.toBeInstanceOf(CommanderError);
    await expect(
      runCmd(doctorCommand(), ['doctor', '--fix', '--ttl-hours', '8761']),
    ).rejects.toBeInstanceOf(CommanderError);
    expect(mockedPost).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 2. acf gateway dry-run
// ---------------------------------------------------------------------------
describe('acf gateway dry-run', () => {
  const allowedResult = {
    allowed: true,
    selectedModel: 'openai/gpt-4o-mini',
    selectedAlias: 'balanced',
    strategyUsed: 'cheapest',
    estimatedCostMicroUsd: 1250,
    pricingMissing: false,
    candidatesEvaluated: [
      { target: 'openai/gpt-4o-mini', kept: true, reason: 'selected (cheapest)' },
      { target: 'anthropic/claude-3-5-sonnet', kept: true, reason: 'higher cost' },
    ],
    steps: [
      { stage: 'alias_resolve', outcome: 'ok', detail: 'Resolved balanced -> openai/gpt-4o-mini' },
      { stage: 'strategy_variant_pick', outcome: 'ok', detail: 'Selected cheapest candidate' },
      { stage: 'capability_filter', outcome: 'ok', detail: 'Vision + tools supported' },
      { stage: 'allowlist_check', outcome: 'ok', detail: 'API key #7 allows model' },
      { stage: 'pricing_and_budget_preflight', outcome: 'ok', detail: 'Within budget cap' },
    ],
  };

  it('calls POST /ai/llm-gateway/dry-run with full options and renders tables (exit 0)', async () => {
    mockedPost.mockResolvedValueOnce(allowedResult);
    const logs = captureConsoleLog();

    await runCmd(gatewayCommand(), [
      'gateway',
      'dry-run',
      '--model',
      'balanced',
      '--key-id',
      '7',
      '--tokens',
      '4000',
      '--max-tokens',
      '1024',
      '--vision',
      '--tools',
      '--sticky-key',
      'sess-42',
    ]);

    expect(mockedPost).toHaveBeenCalledWith('/ai/llm-gateway/dry-run', {
      model: 'balanced',
      apiKeyId: 7,
      estimatedPromptTokens: 4000,
      maxTokens: 1024,
      hasVision: true,
      hasTools: true,
      stickyKey: 'sess-42',
    });
    const output = logs.join('\n');
    expect(output).toContain('ALLOWED');
    expect(output).toContain('openai/gpt-4o-mini');
    expect(output).toContain('cheapest');
    expect(output).toContain('table(5)');
    expect(output).toContain('table(2)');
    expect(process.exitCode).toBe(0);
  });

  it('sets exitCode = 1 when denied (human and --json)', async () => {
    const deniedResult = {
      ...allowedResult,
      allowed: false,
      denialReason: 'LLM_GATEWAY_MODEL_DENIED: model not in allowlist',
      pricingMissing: true,
      estimatedCostMicroUsd: 0,
      steps: [
        ...allowedResult.steps.slice(0, 3),
        { stage: 'allowlist_check', outcome: 'denied', detail: 'Model not in allowlist' },
        { stage: 'pricing_and_budget_preflight', outcome: 'skipped', detail: 'Skipped' },
      ],
    };
    mockedPost.mockResolvedValueOnce(deniedResult);
    const logs = captureConsoleLog();

    await runCmd(gatewayCommand(), ['gateway', 'dry-run', '--model', 'reasoning']);

    const output = logs.join('\n');
    expect(output).toContain('DENIED');
    expect(output).toContain('LLM_GATEWAY_MODEL_DENIED');
    expect(output).toContain('[pricing missing]');
    expect(process.exitCode).toBe(1);

    // Also verify --json preserves exitCode = 1
    process.exitCode = undefined;
    mockedPost.mockResolvedValueOnce(deniedResult);
    const jsonLogs = captureConsoleLog();
    await runCmd(gatewayCommand(), ['gateway', 'dry-run', '--model', 'reasoning', '--json']);
    expect(JSON.parse(jsonLogs.join('\n'))).toEqual(deniedResult);
    expect(process.exitCode).toBe(1);
  });

  it('rejects non-integer --key-id / --tokens / --max-tokens before API call', async () => {
    await expect(
      runCmd(gatewayCommand(), ['gateway', 'dry-run', '--model', 'fast', '--key-id', '0']),
    ).rejects.toBeInstanceOf(CommanderError);
    await expect(
      runCmd(gatewayCommand(), ['gateway', 'dry-run', '--model', 'fast', '--max-tokens', '0']),
    ).rejects.toBeInstanceOf(CommanderError);
    expect(mockedPost).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 3. acf sop validate & acf sop pull
// ---------------------------------------------------------------------------
describe('acf sop validate & pull', () => {
  it('validates a local Markdown file via POST /sop/validate and exits 0 when valid', async () => {
    const sopFile = path.join(tempDir, 'daily-report.sop.md');
    const md = '---\ncapabilities:\n  - http\nacceptance:\n  - kind: command\n    run: echo ok\n---\n# Daily Report\n';
    await fs.writeFile(sopFile, md, 'utf-8');

    const response = {
      valid: true,
      contentHash: 'deadbeef01234567',
      matchesRemoteHash: true,
      errors: [],
      warnings: [],
      parsedMeta: {
        target: null,
        capabilities: ['http'],
        acceptanceCount: 1,
        allowedDomains: ['api.example.com'],
        maxDurationSec: 300,
        clarification: null,
        scanSummary: 'clean',
        scannedLines: 2,
      },
    };
    mockedPost.mockResolvedValueOnce(response);
    const logs = captureConsoleLog();

    await runCmd(sopCommand(), [
      'sop',
      'validate',
      sopFile,
      '--slug',
      'daily-report',
      '--expected-hash',
      'deadbeef01234567',
    ]);

    expect(mockedPost).toHaveBeenCalledWith('/sop/validate', {
      markdownContent: md,
      slug: 'daily-report',
      expectedHash: 'deadbeef01234567',
    });
    const output = logs.join('\n');
    expect(output).toContain('VALID');
    expect(output).toContain('deadbeef01234567');
    expect(output).toContain('Remote Match : yes');
    expect(process.exitCode).toBe(0);
  });

  it('sets exitCode = 1 when POST /sop/validate returns valid=false (human & --json)', async () => {
    const sopFile = path.join(tempDir, 'bad.sop.md');
    await fs.writeFile(sopFile, '# missing front-matter', 'utf-8');

    const invalidResponse = {
      valid: false,
      contentHash: null,
      errors: [{ code: 'SOP_FRONTMATTER_MISSING', message: 'Missing YAML front-matter', line: 1 }],
      warnings: [{ code: 'SOP_BODY_SHORT', message: 'Short body' }],
      parsedMeta: null,
    };
    mockedPost.mockResolvedValueOnce(invalidResponse);
    const logs = captureConsoleLog();

    await runCmd(sopCommand(), ['sop', 'validate', sopFile]);
    const output = logs.join('\n');
    expect(output).toContain('INVALID');
    expect(output).toContain('SOP_FRONTMATTER_MISSING');
    expect(output).toContain('SOP_BODY_SHORT');
    expect(process.exitCode).toBe(1);

    process.exitCode = undefined;
    mockedPost.mockResolvedValueOnce(invalidResponse);
    const jsonLogs = captureConsoleLog();
    await runCmd(sopCommand(), ['sop', 'validate', sopFile, '--json']);
    expect(JSON.parse(jsonLogs.join('\n'))).toEqual(invalidResponse);
    expect(process.exitCode).toBe(1);
  });

  it('exits 2 when local SOP file cannot be read, is not a regular file, or exceeds 5 MB', async () => {
    const missing = path.join(tempDir, 'does-not-exist.sop.md');
    await expect(
      runCmd(sopCommand(), ['sop', 'validate', missing]),
    ).rejects.toThrow(/process\.exit\(2\)/);

    const subDir = path.join(tempDir, 'sop-dir');
    await fs.mkdir(subDir);
    await expect(
      runCmd(sopCommand(), ['sop', 'validate', subDir]),
    ).rejects.toThrow(/process\.exit\(2\)/);

    const hugeFile = path.join(tempDir, 'huge.sop.md');
    await fs.writeFile(hugeFile, '');
    await fs.truncate(hugeFile, 5 * 1024 * 1024 + 1);
    await expect(
      runCmd(sopCommand(), ['sop', 'validate', hugeFile]),
    ).rejects.toThrow(/process\.exit\(2\)/);

    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('pulls SOP by slug via GET /sop/by-slug/:slug and writes declarative YAML + Markdown', async () => {
    const outFile = path.join(tempDir, 'daily-report.sop.md');
    mockedGet.mockResolvedValueOnce({
      id: 'sop-1',
      slug: 'daily-report',
      title: 'Daily Ops Report',
      status: 'published',
      currentVersion: '1.2.0',
      frontMatterJson: {
        capabilities: ['http'],
        acceptance: [
          { kind: 'command', run: 'echo "ok: done"', timeoutSec: 30 },
        ],
        constraints: {
          maxDurationSec: 300,
          allowedDomains: ['api.example.com'],
        },
      },
      bodyMarkdown: '# Daily Report\n\nFetch metrics and summarize.\n',
    });
    const logs = captureConsoleLog();

    await runCmd(sopCommand(), ['sop', 'pull', 'daily-report', '-o', outFile, '--json']);

    expect(mockedGet).toHaveBeenCalledWith('/sop/by-slug/daily-report');
    const summary = JSON.parse(logs.join('\n'));
    expect(summary).toMatchObject({
      ok: true,
      id: 'sop-1',
      slug: 'daily-report',
      output: outFile,
      hasFrontMatter: true,
    });
    const written = await fs.readFile(outFile, 'utf-8');
    expect(written).toContain('---\n');
    expect(written).toContain('capabilities:\n  - http\n');
    expect(written).toContain('run: "echo \\"ok: done\\""\n');
    expect(written).toContain('---\n# Daily Report\n\nFetch metrics and summarize.\n');
  });

  it('writes default <slug>.sop.md when -o is omitted and rejects traversal slugs', async () => {
    const prevCwd = process.cwd();
    process.chdir(tempDir);
    try {
      mockedGet.mockResolvedValueOnce({
        id: 'sop-2',
        slug: 'weekly-audit',
        title: 'Weekly Audit',
        status: 'draft',
        currentVersion: null,
        frontMatterJson: null,
        bodyMarkdown: '# Weekly Audit\n',
      });
      await runCmd(sopCommand(), ['sop', 'pull', 'weekly-audit']);
      const written = await fs.readFile(path.join(tempDir, 'weekly-audit.sop.md'), 'utf-8');
      expect(written).toBe('# Weekly Audit\n');
    } finally {
      process.chdir(prevCwd);
    }

    await expect(
      runCmd(sopCommand(), ['sop', 'pull', '../evil']),
    ).rejects.toThrow(/process\.exit\(2\)/);
  });

  it('renderDeclarativeSopMarkdown prefers raw frontMatterYaml when present', () => {
    const rendered = renderDeclarativeSopMarkdown({
      frontMatterYaml: 'capabilities:\n  - browser\n',
      frontMatterJson: { capabilities: ['http'] },
      bodyMarkdown: 'Body text',
    });
    expect(rendered.hasFrontMatter).toBe(true);
    expect(rendered.content).toBe('---\ncapabilities:\n  - browser\n---\nBody text');
  });
});

// ---------------------------------------------------------------------------
// 4. acf orch (list | export | validate | status)
// ---------------------------------------------------------------------------
describe('acf orch', () => {
  const sampleExport = {
    schemaVersion: '1.0',
    exportedAt: '2026-12-26T18:30:00.000Z',
    graph: {
      id: '11111111-2222-3333-4444-555555555555',
      name: 'release-pipeline',
      version: 2,
      ownerEmployeeId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      status: 'active',
      dedupeKey: 'release-pipeline-v2',
      spec: { mode: 'dag' },
      inputSchema: { type: 'object' },
    },
    nodes: [
      {
        nodeKey: 'build',
        nodeType: 'employee_node',
        joinPolicy: null,
        config: {},
        slaMs: 60000,
        maxAttempts: 2,
      },
      {
        nodeKey: 'verify',
        nodeType: 'employee_node',
        joinPolicy: 'all',
        config: {},
        slaMs: 30000,
        maxAttempts: 1,
      },
    ],
    edges: [
      {
        fromNodeKey: 'build',
        toNodeKey: 'verify',
        branchKey: null,
        condition: {},
        inputMapping: { artifactUrl: 'result.artifactUrl' },
      },
    ],
  };

  it('acf orch list calls GET /orchestration-graphs and renders table', async () => {
    mockedGet.mockResolvedValueOnce({
      data: [
        {
          id: sampleExport.graph.id,
          name: 'release-pipeline',
          version: 2,
          status: 'active',
          dedupeKey: 'release-pipeline-v2',
          updatedAt: '2026-12-26T18:00:00.000Z',
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    const logs = captureConsoleLog();

    await runCmd(orchestrationCommand(), ['orch', 'list']);

    expect(mockedGet).toHaveBeenCalledWith('/orchestration-graphs', {
      page: 1,
      pageSize: 20,
    });
    const output = logs.join('\n');
    expect(output).toContain('release-pipeline');
    expect(output).toContain('v2');
    expect(output).toContain('Total: 1');
  });

  it('acf orch export writes declarative JSON to -o <file> and supports stdout/--json', async () => {
    const outFile = path.join(tempDir, 'workflow.json');
    mockedGet.mockResolvedValueOnce(sampleExport);
    const logs = captureConsoleLog();

    await runCmd(orchestrationCommand(), [
      'orch',
      'export',
      sampleExport.graph.id,
      '-o',
      outFile,
      '--json',
    ]);

    expect(mockedGet).toHaveBeenCalledWith(
      `/orchestration-graphs/${sampleExport.graph.id}/export`,
    );
    const meta = JSON.parse(logs.join('\n'));
    expect(meta).toMatchObject({
      ok: true,
      graphId: sampleExport.graph.id,
      name: 'release-pipeline',
      nodeCount: 2,
      edgeCount: 1,
      output: outFile,
    });
    const diskJson = JSON.parse(await fs.readFile(outFile, 'utf-8'));
    expect(diskJson).toEqual(sampleExport);
  });

  it('acf orch validate unwraps exported JSON envelope and calls POST /orchestration-graphs/validate', async () => {
    const graphFile = path.join(tempDir, 'exported.json');
    await fs.writeFile(graphFile, JSON.stringify(sampleExport), 'utf-8');

    mockedPost.mockResolvedValueOnce({
      valid: true,
      errors: [],
      warnings: [],
      summary: {
        nodeCount: 2,
        edgeCount: 1,
        rootNodeKeys: ['build'],
        topologicalOrder: ['build', 'verify'],
        hasCycle: false,
      },
    });
    const logs = captureConsoleLog();

    await runCmd(orchestrationCommand(), ['orch', 'validate', graphFile]);

    expect(mockedPost).toHaveBeenCalledWith('/orchestration-graphs/validate', {
      name: 'release-pipeline',
      version: 2,
      spec: { mode: 'dag' },
      inputSchema: { type: 'object' },
      nodes: sampleExport.nodes,
      edges: sampleExport.edges,
    });
    const output = logs.join('\n');
    expect(output).toContain('VALID');
    expect(output).toContain('build → verify');
    expect(process.exitCode).toBe(0);
  });

  it('acf orch validate sets exitCode = 1 when valid === false (human & --json)', async () => {
    const graphFile = path.join(tempDir, 'cyclic.json');
    await fs.writeFile(
      graphFile,
      JSON.stringify({ nodes: [{ nodeKey: 'a', nodeType: 'employee_node' }], edges: [] }),
      'utf-8',
    );

    const invalidRes = {
      valid: false,
      errors: [{ code: 'ORCH_GRAPH_CYCLE', path: 'edges[0]', message: 'Cycle detected' }],
      warnings: [{ code: 'ORCH_NODE_NO_SLA', path: 'nodes[0]', message: 'Missing SLA' }],
      summary: {
        nodeCount: 1,
        edgeCount: 1,
        rootNodeKeys: [],
        topologicalOrder: [],
        hasCycle: true,
      },
    };
    mockedPost.mockResolvedValueOnce(invalidRes);
    const logs = captureConsoleLog();

    await runCmd(orchestrationCommand(), ['orch', 'validate', graphFile]);
    const output = logs.join('\n');
    expect(output).toContain('INVALID');
    expect(output).toContain('ORCH_GRAPH_CYCLE');
    expect(output).toContain('ORCH_NODE_NO_SLA');
    expect(process.exitCode).toBe(1);

    process.exitCode = undefined;
    mockedPost.mockResolvedValueOnce(invalidRes);
    const jsonLogs = captureConsoleLog();
    await runCmd(orchestrationCommand(), ['orch', 'validate', graphFile, '--json']);
    expect(JSON.parse(jsonLogs.join('\n'))).toEqual(invalidRes);
    expect(process.exitCode).toBe(1);
  });

  it('acf orch validate rejects malformed JSON, missing nodes, non-regular file, or >5 MB file with exit 2', async () => {
    const badJsonFile = path.join(tempDir, 'broken.json');
    await fs.writeFile(badJsonFile, '{not valid json', 'utf-8');
    await expect(
      runCmd(orchestrationCommand(), ['orch', 'validate', badJsonFile]),
    ).rejects.toThrow(/process\.exit\(2\)/);

    const subDir = path.join(tempDir, 'orch-dir');
    await fs.mkdir(subDir);
    await expect(
      runCmd(orchestrationCommand(), ['orch', 'validate', subDir]),
    ).rejects.toThrow(/process\.exit\(2\)/);

    const hugeFile = path.join(tempDir, 'huge-graph.json');
    await fs.writeFile(hugeFile, '');
    await fs.truncate(hugeFile, 5 * 1024 * 1024 + 1);
    await expect(
      runCmd(orchestrationCommand(), ['orch', 'validate', hugeFile]),
    ).rejects.toThrow(/process\.exit\(2\)/);

    expect(() => normalizeGraphValidatePayload({ name: 'no-nodes' })).toThrow(
      /process\.exit\(2\)/,
    );
    expect(mockedPost).not.toHaveBeenCalled();
  });

  it('acf orch status calls GET /orchestration-runs/:id and renders waitingOn + nodeRuns', async () => {
    const runId = '99999999-8888-7777-6666-555555555555';
    const runPayload = {
      id: runId,
      graphId: sampleExport.graph.id,
      graphVersion: 2,
      rootWorkItemId: 'wi-1',
      traceId: 'trace-xyz',
      state: 'running',
      idempotencyKey: 'idem-1',
      startedAt: '2026-12-26T18:20:00.000Z',
      finishedAt: null,
      createdAt: '2026-12-26T18:20:00.000Z',
      waitingOn: {
        nodeRunId: 'nr-2',
        nodeId: 'n-2',
        waitingOnKind: 'approval',
        since: '2026-12-26T18:25:00.000Z',
        slaAt: '2026-12-26T18:28:00.000Z',
        overdue: true,
        waitingNodeCount: 1,
      },
      waitingNodes: [],
      nodeRuns: [
        {
          id: 'nr-1',
          runId,
          nodeId: 'n-1',
          state: 'succeeded',
          attempt: 1,
          joinPolicy: null,
          assignedEmployeeId: 'emp-1',
          assignedCloneId: null,
          ownerUserId: 1,
          checkpointSeq: 2,
          slaAt: null,
          startedAt: '2026-12-26T18:20:00.000Z',
          finishedAt: '2026-12-26T18:24:00.000Z',
        },
        {
          id: 'nr-2',
          runId,
          nodeId: 'n-2',
          state: 'waiting_approval',
          attempt: 1,
          joinPolicy: 'all',
          assignedEmployeeId: 'emp-2',
          assignedCloneId: null,
          ownerUserId: 1,
          checkpointSeq: 0,
          slaAt: '2026-12-26T18:28:00.000Z',
          startedAt: '2026-12-26T18:25:00.000Z',
          finishedAt: null,
        },
      ],
    };

    mockedGet.mockResolvedValueOnce(runPayload);
    const logs = captureConsoleLog();

    await runCmd(orchestrationCommand(), ['orch', 'status', runId]);

    expect(mockedGet).toHaveBeenCalledWith(`/orchestration-runs/${runId}`);
    const output = logs.join('\n');
    expect(output).toContain(runId);
    expect(output).toContain('approval');
    expect(output).toContain('[OVERDUE]');
    expect(output).toContain('table(2)');

    mockedGet.mockResolvedValueOnce(runPayload);
    const jsonLogs = captureConsoleLog();
    await runCmd(orchestrationCommand(), ['orch', 'status', runId, '--json']);
    expect(JSON.parse(jsonLogs.join('\n'))).toEqual(runPayload);
  });
});

// ---------------------------------------------------------------------------
// 5. VALUE_TAKING_OPTIONS guard for new flags
// ---------------------------------------------------------------------------
describe('VALUE_TAKING_OPTIONS covers CLI-2 flags', () => {
  it.each([
    ['--checks', ['node', 'acf', 'doctor', '--checks', '--json']],
    ['--model', ['node', 'acf', 'gateway', 'dry-run', '--model', '--json']],
    ['--key-id', ['node', 'acf', 'gateway', 'dry-run', '--model', 'fast', '--key-id', '--json']],
    ['--tokens', ['node', 'acf', 'gateway', 'dry-run', '--model', 'fast', '--tokens', '--json']],
    ['--max-tokens', ['node', 'acf', 'gateway', 'dry-run', '--model', 'fast', '--max-tokens', '--json']],
    ['--sticky-key', ['node', 'acf', 'gateway', 'dry-run', '--model', 'fast', '--sticky-key', '--json']],
    ['--slug', ['node', 'acf', 'sop', 'validate', 'a.sop.md', '--slug', '--json']],
    ['--expected-hash', ['node', 'acf', 'sop', 'validate', 'a.sop.md', '--expected-hash', '--json']],
  ])('does not misread "%s --json" as JSON output mode', (_flag, argv) => {
    expect(isJsonInvocation(argv)).toBe(false);
  });

  it('recognizes standalone --json flag on CLI-2 commands', () => {
    expect(isJsonInvocation(['node', 'acf', 'doctor', '--checks', 'infra', '--json'])).toBe(true);
    expect(isJsonInvocation(['node', 'acf', 'gateway', 'dry-run', '--model', 'fast', '--json'])).toBe(true);
    expect(isJsonInvocation(['node', 'acf', 'orch', 'list', '--json'])).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 6. BUG-PLAT-05: URL path parameter encoding across core CLI commands
// ---------------------------------------------------------------------------
describe('BUG-PLAT-05: encodePathParam across CLI commands', () => {
  const dirty = '../admin?x=1#y';
  const enc = '..%2Fadmin%3Fx%3D1%23y';

  it('encodes traversal/query chars in sop, tasks, apps, deploy, approval, mutex, projects, template, executors, artifact, exec', async () => {
    captureConsoleLog();

    mockedGet.mockResolvedValueOnce({ id: dirty, slug: 's', title: 't', status: 'draft' });
    await runCmd(sopCommand(), ['sop', 'show', dirty]);
    expect(mockedGet).toHaveBeenLastCalledWith(`/sop/${enc}`);

    mockedGet.mockResolvedValueOnce({ id: dirty, name: 't', status: 'active', runtime: 'node' });
    await runCmd(tasksCommand(), ['task', 'get', dirty]);
    expect(mockedGet).toHaveBeenLastCalledWith(`/tasks/${enc}`);

    mockedPatch.mockResolvedValueOnce({ id: dirty, name: 't', status: 'active' });
    await runCmd(tasksCommand(), ['task', 'update', dirty, '--body', '{"name":"x"}']);
    expect(mockedPatch).toHaveBeenLastCalledWith(`/tasks/${enc}`, { name: 'x' });

    mockedPut.mockResolvedValueOnce({ id: dirty, name: 'a', status: 'active' });
    await runCmd(appsCommand(), ['app', 'update', dirty, '--body', '{"description":"d"}']);
    expect(mockedPut).toHaveBeenLastCalledWith(`/applications/${enc}`, { description: 'd' });

    mockedPost.mockResolvedValueOnce({ id: dirty, status: 'upgrading', executorId: 'e1' });
    await runCmd(deployCommand(), ['deploy', 'upgrade', dirty]);
    expect(mockedPost).toHaveBeenLastCalledWith(`/app-deployments/${enc}/upgrade`);

    mockedPost.mockResolvedValueOnce({ id: dirty, status: 'failed', approvalStatus: 'cancelled' });
    await runCmd(approvalCommand(), ['approval', 'cancel', dirty]);
    expect(mockedPost).toHaveBeenLastCalledWith(`/app-deployments/${enc}/approval/cancel`);

    mockedDel.mockResolvedValueOnce({ ok: true });
    await runCmd(mutexCommand(), ['mutex', 'delete', dirty, '--yes']);
    expect(mockedDel).toHaveBeenLastCalledWith(`/mutex-groups/${enc}`, undefined);

    mockedGet.mockResolvedValueOnce([]);
    await runCmd(projectsCommand(), ['project', 'members', dirty]);
    expect(mockedGet).toHaveBeenLastCalledWith(`/projects/${enc}/members`);

    mockedPost.mockResolvedValueOnce({ id: 't-new', name: 'n', status: 'paused' });
    await runCmd(templateCommand(), ['template', 'use', dirty, '--name', 'n']);
    expect(mockedPost).toHaveBeenLastCalledWith(`/task-templates/${enc}/instantiate`, { name: 'n' });

    mockedGet.mockResolvedValueOnce({ id: dirty, appName: 'e', address: 'h', status: 'online' });
    await runCmd(executorsCommand(), ['executor', 'get', dirty]);
    expect(mockedGet).toHaveBeenLastCalledWith(`/executors/${enc}`);

    mockedGet.mockResolvedValueOnce([]);
    await runCmd(artifactCommand(), ['artifact', 'list', '--execution', dirty]);
    expect(mockedGet).toHaveBeenLastCalledWith(`/tasks/executions/${enc}/artifacts`);

    mockedGetRaw.mockResolvedValueOnce({ data: Buffer.from('ok'), headers: {} } as never);
    vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as never);
    await runCmd(artifactCommand(), ['artifact', 'download', dirty, 'a/b.txt', '-o', '-']);
    expect(mockedGetRaw).toHaveBeenLastCalledWith(`/tasks/executions/${enc}/artifacts/a%2Fb.txt`);

    mockedGet.mockResolvedValueOnce({ taskId: 't1', status: 'success' });
    mockedGet.mockResolvedValueOnce({ lines: [], hasMore: false, totalLines: 0 });
    await runCmd(execCommand(), ['exec', 'tail', dirty]);
    expect(mockedGet).toHaveBeenNthCalledWith(mockedGet.mock.calls.length - 1, `/tasks/executions/${enc}`);
    expect(mockedGet).toHaveBeenLastCalledWith(`/tasks/executions/${enc}/logs?fromLine=0&limit=2000`);

    mockedGet.mockResolvedValueOnce({ content: '# ok' });
    await runCmd(agentCommand(), ['agent', 'export', dirty]);
    expect(mockedGet).toHaveBeenLastCalledWith(`/agent/sessions/${enc}/export/markdown`);

    mockedGet.mockResolvedValueOnce({ id: dirty, verified: true, expectedSha256: 'a', actualSha256: 'a', sha256Match: true, sizeMatch: true, expectedSizeBytes: 1, actualSizeBytes: 1, status: 'ready', verifiedAt: '2026-12-26T00:00:00Z' });
    await runCmd(evidenceCommand(), ['evidence', 'verify', dirty]);
    expect(mockedGet).toHaveBeenLastCalledWith(`/evidence-packs/${enc}/verify`);

    mockedPost.mockResolvedValueOnce({ id: dirty, ok: true, status: 'connected' });
    await runCmd(mcpCommand(), ['mcp', 'probe', dirty]);
    expect(mockedPost).toHaveBeenLastCalledWith(`/mcp-servers/${enc}/probe`);

    mockedPost.mockResolvedValueOnce({ rendered: 'ok', missingRequired: [] });
    await runCmd(snippetsCommand(), ['snippets', 'render', dirty]);
    expect(mockedPost).toHaveBeenLastCalledWith(`/prompt-snippets/${enc}/render`, { values: {} });

    mockedPost.mockResolvedValueOnce({ attempted: 0, succeeded: 0, failed: 0 });
    await runCmd(subscriptionsCommand(), ['subscriptions', 'replay-all', dirty]);
    expect(mockedPost).toHaveBeenLastCalledWith(`/event-subscriptions/${enc}/dead-letters/replay-all`);
  });

  it('rejects blank and bare ".." path parameters with exit 2 before calling API', async () => {
    await expect(runCmd(tasksCommand(), ['task', 'get', '   '])).rejects.toThrow(/process\.exit\(2\)/);
    await expect(runCmd(appsCommand(), ['app', 'get', '..'])).rejects.toThrow(/process\.exit\(2\)/);
    await expect(runCmd(executorsCommand(), ['executor', 'offline', '   '])).rejects.toThrow(/process\.exit\(2\)/);
    await expect(runCmd(evidenceCommand(), ['evidence', 'verify', '   '])).rejects.toThrow(/process\.exit\(2\)/);
    expect(mockedGet).not.toHaveBeenCalled();
    expect(mockedPost).not.toHaveBeenCalled();
  });
});
