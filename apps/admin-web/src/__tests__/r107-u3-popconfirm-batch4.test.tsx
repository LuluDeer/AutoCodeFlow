/**
 * R107-U3：高危 Popconfirm 第四批收敛（14 处 / 14 文件）。
 * 覆盖：真 antd DOM 取消/确认两路径（SubscriptionListPanel 删除订阅、InstalledList 卸载能力）
 * + 14 个迁移文件源码守卫（dangerPopconfirm 接线、无 <Popconfirm>、禁 window.confirm）。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { SubscriptionListPanel } from '../pages/employee-digests/SubscriptionListPanel';
import { InstalledList } from '../pages/skill-hub/InstalledList';
import type { Subscription } from '../pages/employee-digests/types';
import type { InstallationItem } from '../pages/skill-hub/types';
import { destroyActiveDangerPopconfirm } from '../utils/dangerPopconfirm';

const sub: Subscription = {
  id: 'sub-1', employeeId: 'emp-1', periodType: 'daily', enabled: true,
  hour: 9, minute: 0, weekday: 1, timezone: 'Asia/Shanghai', notifyEnabled: true,
  createdByUserId: 1, lastDeliveredPeriodLabel: null,
  createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
};
const installed: InstallationItem = {
  id: 'inst-1', capabilityId: 'cap-1', capabilityKey: 'demo.skill', capabilityLabel: 'Demo Skill',
  capabilityKind: 'skill', capabilitySource: { type: 'registry' }, version: '1.0.0',
  contentHash: null, scopeType: 'user', scopeId: 'u-1', installedBy: 'u-1',
  installedAt: '2026-12-01T00:00:00Z', enabled: true, uninstalledAt: null,
  latestVersion: '1.0.0', updateAvailable: false,
};

function mount(component: React.ReactElement) {
  render(
    <ConfigProvider theme={{ token: { motion: false } }} button={{ autoInsertSpace: false }} virtual={false}>
      {component}
    </ConfigProvider>,
  );
}

afterEach(() => {
  destroyActiveDangerPopconfirm();
  cleanup();
  document.body.querySelectorAll('[data-danger-popconfirm]').forEach((el) => el.remove());
  vi.restoreAllMocks();
});

describe('R107-U3 — migrated destructive popconfirm (real antd DOM)', () => {
  it('subscription delete: cancel keeps row; confirm calls onRemove', async () => {
    const onRemove = vi.fn();
    mount(
      <SubscriptionListPanel
        subs={[sub]}
        loading={false}
        error={null}
        employeeName={() => 'Alice'}
        onOpenModal={vi.fn()}
        onToggleNotify={vi.fn()}
        onToggleEnabled={vi.fn()}
        onRemove={onRemove}
        onRetry={vi.fn()}
      />,
    );
    const trigger = screen.getByRole('button', { name: '删除' });
    fireEvent.click(trigger);
    await screen.findByText('确定删除该订阅计划？');
    fireEvent.click(screen.getByRole('button', { name: /^取\s*消$/ }));
    await waitFor(() => expect(screen.queryByText('确定删除该订阅计划？')).toBeNull());
    expect(onRemove).not.toHaveBeenCalled();

    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('button', { name: /^确\s*定$/ }));
    await waitFor(() => expect(onRemove).toHaveBeenCalledWith(sub));
  });

  it('skill uninstall: cancel keeps installation; confirm calls onUninstall', async () => {
    const onUninstall = vi.fn();
    mount(
      <InstalledList rows={[installed]} onUpgrade={vi.fn()} onUninstall={onUninstall} />,
    );
    const trigger = screen.getByTestId('skill-hub-uninstall-demo.skill');
    fireEvent.click(trigger);
    await screen.findByRole('button', { name: /^取\s*消$/ });
    fireEvent.click(screen.getByRole('button', { name: /^取\s*消$/ }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^取\s*消$/ })).toBeNull());
    expect(onUninstall).not.toHaveBeenCalled();

    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('button', { name: /^确\s*定$/ }));
    await waitFor(() => expect(onUninstall).toHaveBeenCalledWith(installed));
  });
});

describe('R107-U3 — migrated files source guards', () => {
  const repoFile = (rel: string) => path.resolve(process.cwd(), rel);
  const files: Array<[string, number]> = [
    ['src/pages/sandbox-policies/SandboxPoliciesPage.tsx', 1],
    ['src/pages/guardrails/GuardrailsPanel.tsx', 1],
    ['src/pages/TaskTemplatesPage.tsx', 1],
    ['src/pages/run-presets/ScheduleManager.tsx', 1],
    ['src/pages/briefing-schedules/BriefingSchedulesPage.tsx', 1],
    ['src/pages/kb-ingest-schedules/KbIngestSchedulesPanel.tsx', 1],
    ['src/pages/agent-autonomy/SubagentTab.tsx', 1],
    ['src/pages/my-credentials/MyCredentialsPage.tsx', 1],
    ['src/pages/skill-hub/InstalledList.tsx', 1],
    ['src/pages/scim/ScimPanel.tsx', 1],
    ['src/pages/approval-delegations/ApprovalDelegationsPage.tsx', 1],
    ['src/pages/project-members/MembersDrawer.tsx', 1],
    ['src/pages/memory-hub/governance/MemoryConsolidationDiffViewer.tsx', 1],
    ['src/pages/employee-digests/SubscriptionListPanel.tsx', 1],
  ];

  it.each(files)('%s uses dangerPopconfirm only (no <Popconfirm> left)', (rel, count) => {
    const src = readFileSync(repoFile(rel), 'utf8');
    expect(src).toMatch(/from '(\.\.\/)+utils\/dangerPopconfirm'/);
    expect((src.match(/dangerPopconfirm\(\{/g) ?? []).length).toBe(count);
    expect(src).not.toMatch(/<Popconfirm\b/);
    expect(src).not.toMatch(/window\.confirm\s*\(/);
  });
});