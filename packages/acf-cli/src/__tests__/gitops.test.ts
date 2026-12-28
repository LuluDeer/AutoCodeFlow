/**
 * Enterprise GitOps CLI tests for `acf diff` and `acf apply`
 * wrapping `/api/env-promotion/*`.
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
  post: vi.fn(),
  formatApiError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  classifyApiError: () => classifyState.value,
}));

import { post } from '../client.js';
import {
  diffCommand,
  applyCommand,
  loadBundleEnvelope,
  type PreflightReport,
} from '../commands/gitops.js';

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

const VALID_HASH = 'a'.repeat(64);
const SAMPLE_ENVELOPE = {
  schemaVersion: '1.0',
  bundleId: '11111111-2222-4333-8444-555555555555',
  exportedAt: '2026-12-26T20:00:00.000Z',
  contentHash: VALID_HASH,
  manifest: {
    schemaVersion: '1.0',
    title: 'Release 2026.12 Billing',
    sourceEnv: 'staging',
    targetEnv: 'prod',
    changeNotes: 'Promote nightly billing SOP',
    items: [],
  },
};

function makePreflight(overrides: Partial<PreflightReport> = {}): PreflightReport {
  return {
    checkedAt: '2026-12-26T21:00:00.000Z',
    contentHash: VALID_HASH,
    integrityValid: true,
    sourceEnv: 'staging',
    targetEnv: 'prod',
    riskLevel: 'low',
    riskReasons: [],
    summary: {
      totalItems: 2,
      toCreate: 1,
      toUpdate: 1,
      unchanged: 0,
      totalFieldDiffs: 2,
      missingDependencyCount: 0,
      blockingErrorCount: 0,
    },
    items: [
      {
        assetType: 'task',
        sourceId: 't-1',
        naturalKey: 'nightly-billing',
        displayName: 'Nightly Billing',
        matchedTargetId: 't-prod-1',
        action: 'update',
        fieldDiffs: [
          { path: 'cronExpression', kind: 'changed', before: '0 1 * * *', after: '0 2 * * *' },
          { path: 'timeout', kind: 'added', before: undefined, after: 300 },
        ],
        changedFieldCount: 2,
        missingDependencies: [],
        riskLevel: 'low',
        riskReasons: [],
      },
    ],
    missingDependencies: [],
    ...overrides,
  };
}

let tmpDir: string;
let bundleFile: string;

beforeEach(async () => {
  vi.clearAllMocks();
  oraInstances.length = 0;
  classifyState.value = 'unknown';
  process.exitCode = undefined;
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'acf-gitops-test-'));
  bundleFile = path.join(tmpDir, 'bundle.json');
  await fs.writeFile(bundleFile, JSON.stringify(SAMPLE_ENVELOPE), 'utf-8');
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('acf diff', () => {
  it('calls POST /env-promotion/import/preview and renders colorized diff/risk/missing-deps summary', async () => {
    const report = makePreflight({
      riskLevel: 'medium',
      riskReasons: ['Target environment is prod'],
      summary: {
        totalItems: 1,
        toCreate: 0,
        toUpdate: 1,
        unchanged: 0,
        totalFieldDiffs: 2,
        missingDependencyCount: 1,
        blockingErrorCount: 0,
      },
      missingDependencies: [
        {
          kind: 'credential_ref',
          ref: 'BILLING_API_KEY',
          severity: 'warning',
          message: 'Ensure secret BILLING_API_KEY is configured in target env',
          requiredBy: 'task:nightly-billing',
        },
      ],
    });
    mockedPost.mockResolvedValueOnce(report);
    const logs = captureLogs();

    await runCmd(diffCommand(), ['diff', '-f', bundleFile, '--target-env', 'prod']);

    expect(mockedPost).toHaveBeenCalledWith('/env-promotion/import/preview', {
      ...SAMPLE_ENVELOPE,
      targetEnv: 'prod',
    });
    const out = logs.join('\n');
    expect(out).toContain('staging -> prod');
    expect(out).toContain('MEDIUM');
    expect(out).toContain('cronExpression');
    expect(out).toContain('BILLING_API_KEY');
    expect(process.exitCode).toBe(0);
  });

  it('emits raw JSON with --json and exits 1 when blocking errors or integrity failures exist', async () => {
    const blocked = makePreflight({
      riskLevel: 'high',
      summary: {
        totalItems: 1,
        toCreate: 1,
        toUpdate: 0,
        unchanged: 0,
        totalFieldDiffs: 0,
        missingDependencyCount: 1,
        blockingErrorCount: 1,
      },
      missingDependencies: [
        {
          kind: 'executor',
          ref: 'exec-prod-1',
          severity: 'error',
          message: 'Executor exec-prod-1 not found',
          requiredBy: 'task:nightly-billing',
        },
      ],
    });
    mockedPost.mockResolvedValueOnce(blocked);
    const logs = captureLogs();

    await runCmd(diffCommand(), ['diff', '-f', bundleFile, '--json']);

    expect(JSON.parse(logs.join('\n'))).toEqual(blocked);
    expect(process.exitCode).toBe(1);
  });

  it('rejects malformed bundle JSON, missing contentHash, missing file, and invalid --target-env', async () => {
    const badFile = path.join(tmpDir, 'bad.json');
    await fs.writeFile(badFile, JSON.stringify({ contentHash: 'short', manifest: {} }), 'utf-8');
    await expect(loadBundleEnvelope(badFile)).rejects.toThrow(/64-character hex/);
    await expect(
      runCmd(diffCommand(), ['diff', '-f', path.join(tmpDir, 'missing.json')]),
    ).rejects.toThrow(/process\.exit\(2\)/);
    await expect(
      runCmd(diffCommand(), ['diff', '-f', bundleFile, '--target-env', 'qa']),
    ).rejects.toBeInstanceOf(CommanderError);
    expect(mockedPost).not.toHaveBeenCalled();
  });
});

describe('acf apply', () => {
  it('--dry-run previews only and never calls /env-promotion/import or /apply', async () => {
    const preview = makePreflight({ riskLevel: 'high' });
    mockedPost.mockResolvedValueOnce(preview);
    const logs = captureLogs();

    await runCmd(applyCommand(), ['apply', '-f', bundleFile, '--dry-run', '--json']);

    expect(mockedPost).toHaveBeenCalledTimes(1);
    expect(mockedPost).toHaveBeenCalledWith('/env-promotion/import/preview', SAMPLE_ENVELOPE);
    expect(JSON.parse(logs.join('\n'))).toEqual({ dryRun: true, preflight: preview });
    expect(process.exitCode).toBe(0);
  });

  it('low risk: previews, imports, approves single-control bundle, and applies without confirmation', async () => {
    const preview = makePreflight({ riskLevel: 'low', targetEnv: 'staging' });
    const imported = {
      id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      title: 'Release 2026.12 Billing',
      sourceEnv: 'dev',
      targetEnv: 'staging',
      status: 'pending_approval',
      contentHash: VALID_HASH,
      requireDualControl: false,
    };
    const approved = { ...imported, status: 'approved' };
    const applyRes = {
      bundle: { ...approved, status: 'applied' },
      applyResult: {
        appliedAt: '2026-12-26T21:05:00.000Z',
        contentHash: VALID_HASH,
        createdCount: 1,
        updatedCount: 1,
        unchangedCount: 0,
        warnings: [],
        items: [],
      },
      preflight: preview,
    };
    mockedPost
      .mockResolvedValueOnce(preview)
      .mockResolvedValueOnce(imported)
      .mockResolvedValueOnce(approved)
      .mockResolvedValueOnce(applyRes);
    const logs = captureLogs();

    await runCmd(applyCommand(), ['apply', '-f', bundleFile, '--json']);

    expect(mockedPost).toHaveBeenNthCalledWith(1, '/env-promotion/import/preview', SAMPLE_ENVELOPE);
    expect(mockedPost).toHaveBeenNthCalledWith(2, '/env-promotion/import', SAMPLE_ENVELOPE);
    expect(mockedPost).toHaveBeenNthCalledWith(
      3,
      `/env-promotion/bundles/${imported.id}/approve`,
      {},
    );
    expect(mockedPost).toHaveBeenNthCalledWith(
      4,
      `/env-promotion/bundles/${imported.id}/apply`,
      {},
    );
    expect(JSON.parse(logs.join('\n'))).toEqual(applyRes);
  });

  it('medium/high risk without --yes in non-TTY: aborts with exit 2 after preview without importing', async () => {
    mockedPost.mockResolvedValueOnce(makePreflight({ riskLevel: 'high' }));
    captureLogs();

    await expect(
      runCmd(applyCommand(), ['apply', '-f', bundleFile]),
    ).rejects.toThrow(/process\.exit\(2\)/);
    expect(mockedPost).toHaveBeenCalledTimes(1);
  });

  it('dual-control prod bundle with --yes imports cleanly and returns pendingApproval without self-approve', async () => {
    const preview = makePreflight({ riskLevel: 'high', targetEnv: 'prod' });
    const imported = {
      id: '22222222-3333-4444-8555-666666666666',
      title: 'Prod Release',
      sourceEnv: 'staging',
      targetEnv: 'prod',
      status: 'pending_approval',
      contentHash: VALID_HASH,
      requireDualControl: true,
    };
    mockedPost.mockResolvedValueOnce(preview).mockResolvedValueOnce(imported);
    const logs = captureLogs();

    await runCmd(applyCommand(), ['apply', '-f', bundleFile, '--yes', '--json']);

    expect(mockedPost).toHaveBeenCalledTimes(2);
    expect(JSON.parse(logs.join('\n'))).toMatchObject({
      pendingApproval: true,
      bundle: imported,
    });
  });

  it('--rollback <bundleId> requires confirmation and calls POST /env-promotion/bundles/:id/rollback', async () => {
    await expect(
      runCmd(applyCommand(), ['apply', '--rollback', 'bundle-1']),
    ).rejects.toThrow(/process\.exit\(2\)/);
    expect(mockedPost).not.toHaveBeenCalled();

    const rollbackRes = {
      bundle: {
        id: 'bundle-1',
        title: 'Release',
        sourceEnv: 'staging',
        targetEnv: 'prod',
        status: 'rolled_back',
        contentHash: VALID_HASH,
      },
      rollbackResult: {
        rolledBackAt: '2026-12-26T21:10:00.000Z',
        restoredCount: 1,
        revertedCreateCount: 1,
        noopCount: 0,
        warnings: [],
        items: [],
      },
    };
    mockedPost.mockResolvedValueOnce(rollbackRes);
    const logs = captureLogs();

    await runCmd(applyCommand(), [
      'apply',
      '--rollback',
      'bundle-1',
      '--reason',
      'regression detected',
      '--yes',
      '--json',
    ]);

    expect(mockedPost).toHaveBeenCalledWith('/env-promotion/bundles/bundle-1/rollback', {
      reason: 'regression detected',
    });
    expect(JSON.parse(logs.join('\n'))).toEqual(rollbackRes);
  });

  it('rejects missing or conflicting mode flags with exit 2', async () => {
    await expect(runCmd(applyCommand(), ['apply'])).rejects.toThrow(/process\.exit\(2\)/);
    await expect(
      runCmd(applyCommand(), ['apply', '-f', bundleFile, '--rollback', 'b-1']),
    ).rejects.toThrow(/process\.exit\(2\)/);
    await expect(
      runCmd(applyCommand(), ['apply', '--rollback', 'b-1', '--dry-run']),
    ).rejects.toThrow(/process\.exit\(2\)/);
    expect(mockedPost).not.toHaveBeenCalled();
  });
});
