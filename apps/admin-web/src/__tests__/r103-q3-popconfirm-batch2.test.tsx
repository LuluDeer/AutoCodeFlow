/**
 * R103-Q3：高危 Popconfirm 第二批收敛（16 处 / 9 文件）。
 * 覆盖：真 antd DOM（DataRetentionPanel 解除法律保留 取消/确认两路径）
 * + 9 个迁移文件源码守卫（dangerPopconfirm 接线、已迁站点无 <Popconfirm>、禁 window.confirm）。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import * as retentionApi from '../api/dataRetention';
import DataRetentionPanel from '../pages/data-retention/DataRetentionPanel';
import type { LegalHold } from '../pages/data-retention/types';
import { destroyActiveDangerPopconfirm } from '../utils/dangerPopconfirm';

vi.mock('../api/dataRetention', () => ({
  listRetentionPolicies: vi.fn(),
  upsertRetentionPolicy: vi.fn(),
  listLegalHolds: vi.fn(),
  createLegalHold: vi.fn(),
  releaseLegalHold: vi.fn(),
  runRetentionSweep: vi.fn(),
}));
vi.mock('../utils/toast', () => ({ message: { success: vi.fn(), error: vi.fn() } }));

const retention = vi.mocked(retentionApi, true);
const now = '2026-07-01T08:00:00Z';
const activeHold: LegalHold = {
  id: 'hold-103', subjectId: 'task-9', subjectType: 'task', reason: '争议调查', status: 'active',
  createdByUserId: '7', releasedAt: null, createdAt: now, updatedAt: now,
};

function mount(component: React.ReactElement) {
  render(
    <ConfigProvider theme={{ token: { motion: false } }} button={{ autoInsertSpace: false }} virtual={false}>
      {component}
    </ConfigProvider>,
  );
}

beforeEach(() => {
  if (!globalThis.ResizeObserver) {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  }
  retention.listRetentionPolicies.mockResolvedValue([]);
  retention.listLegalHolds.mockResolvedValue([activeHold]);
});

afterEach(() => {
  destroyActiveDangerPopconfirm();
  cleanup();
  document.body.querySelectorAll('[data-danger-popconfirm]').forEach((el) => el.remove());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('R103-Q3 — migrated destructive popconfirm (real antd DOM)', () => {
  it('release legal hold: cancel does not call API; confirm calls releaseLegalHold', async () => {
    const released = { ...activeHold, status: 'released', releasedAt: now } as const;
    retention.releaseLegalHold.mockResolvedValue(released);
    retention.listLegalHolds.mockResolvedValueOnce([activeHold]).mockResolvedValue([released]);
    mount(<DataRetentionPanel />);
    await screen.findByText('生效中');
    fireEvent.click(screen.getByTestId('legal-hold-release-hold-103'));
    const confirmBtn = await screen.findByRole('button', { name: '确认解除' });
    expect(retention.releaseLegalHold).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /取\s*消/ }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '确认解除' })).toBeNull());
    expect(retention.releaseLegalHold).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('legal-hold-release-hold-103'));
    fireEvent.click(await screen.findByRole('button', { name: '确认解除' }));
    await waitFor(() => expect(retention.releaseLegalHold).toHaveBeenCalledWith(activeHold.id));
    expect(confirmBtn).toBeTruthy();
  });

  it('real retention sweep: unchecking dry-run requires confirm before runRetentionSweep(false)', async () => {
    retention.runRetentionSweep.mockResolvedValue({
      dryRun: false, ranAt: now, totalDeleted: 0, totalSkippedByHold: 0, results: [],
    });
    mount(<DataRetentionPanel />);
    await screen.findByText('生效中');
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByTestId('retention-sweep-run'));
    await screen.findByRole('button', { name: '确认清理' });
    expect(retention.runRetentionSweep).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认清理' }));
    await waitFor(() => expect(retention.runRetentionSweep).toHaveBeenCalledWith(false));
  });
});

describe('R103-Q3 — migrated files source guards', () => {
  const repoFile = (rel: string) => path.resolve(process.cwd(), rel);

  const fullyMigrated: Array<[string, number]> = [
    ['src/pages/kb-shares/KbSharesPanel.tsx', 2],
    ['src/pages/agent-evals/DatasetDetailPanel.tsx', 2],
    ['src/pages/data-retention/DataRetentionPanel.tsx', 2],
    ['src/pages/settings/SecuritySettings.tsx', 3],
    ['src/pages/automation-rules/AutomationRecipesAndRulesPage.tsx', 2],
  ];

  it.each(fullyMigrated)('%s uses dangerPopconfirm only (no <Popconfirm> left)', (rel, count) => {
    const src = readFileSync(repoFile(rel), 'utf8');
    expect(src).toMatch(/from '(\.\.\/)+utils\/dangerPopconfirm'/);
    expect(src.match(/dangerPopconfirm\(\{/g)?.length ?? 0).toBe(count);
    expect(src).not.toContain('<Popconfirm');
    expect(src).not.toMatch(/window\.confirm\s*\(/);
  });

  const partiallyMigrated: Array<[string, number]> = [
    ['src/pages/agent-evals/EvalCandidatePoolPanel.tsx', 1],
    ['src/pages/memory-hub/governance/MemoryConsolidationRevisionsDrawer.tsx', 1],
    ['src/pages/app-deployments/deploymentColumns.tsx', 2],
    ['src/pages/inbound-triggers/InboundTriggersPage.tsx', 1],
  ];

  it.each(partiallyMigrated)('%s migrates only the destructive sites (non-destructive Popconfirm kept)', (rel, count) => {
    const src = readFileSync(repoFile(rel), 'utf8');
    expect(src).toMatch(/from '(\.\.\/)+utils\/dangerPopconfirm'/);
    expect(src.match(/dangerPopconfirm\(\{/g)?.length ?? 0).toBe(count);
    expect(src).toContain('<Popconfirm');
    expect(src).not.toMatch(/window\.confirm\s*\(/);
  });

  it('keeps the helper semantics untouched (no window.confirm)', () => {
    const helper = readFileSync(repoFile('src/utils/dangerPopconfirm.ts'), 'utf8');
    expect(helper).not.toMatch(/window\.confirm\s*\(/);
  });
});
