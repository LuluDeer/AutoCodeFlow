/**
 * R104-R2：高危 Popconfirm 第三批收敛（13 处 / 12 文件）。
 * 覆盖：真 antd DOM 取消/确认两路径（CapabilitiesMobileList 删除能力、WorkbenchPinsPanel 取消置顶）
 * + 12 个迁移文件源码守卫（dangerPopconfirm 接线、已全迁文件无 <Popconfirm>、禁 window.confirm）。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import type { Capability } from '../api/capabilities';
import CapabilitiesMobileList from '../pages/capabilities-page/CapabilitiesMobileList';
import WorkbenchPinsPanel from '../pages/workbench-pins/WorkbenchPinsPanel';
import { deletePin, listPins } from '../pages/workbench-pins/api';
import { destroyActiveDangerPopconfirm } from '../utils/dangerPopconfirm';

vi.mock('../pages/workbench-pins/api', () => ({
  listPins: vi.fn(),
  createPin: vi.fn(),
  deletePin: vi.fn(),
  reorderPins: vi.fn(),
}));

const cap: Capability = {
  id: 'cap-1',
  key: 'demo.skill',
  kind: 'skill',
  label: 'Demo Skill',
  description: 'demo',
  version: '1.0.0',
  source: { type: 'registry' },
  visibility: 'global',
  scope: { mode: 'managed', guidance: 'L1' },
  manifest: {},
  contentHash: 'hash',
  enabled: true,
  createdBy: '1',
  owner: 'team',
  backer: 'dept',
  versionPin: null,
  attestation: null,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
} as unknown as Capability;

const PIN = {
  id: 'pin-1',
  userId: 2,
  targetType: 'page' as const,
  targetRef: '/me/todo',
  title: null,
  sortOrder: 0,
  createdAt: '2026-12-24T00:00:00Z',
  updatedAt: '2026-12-24T00:00:00Z',
};

function mount(component: React.ReactElement) {
  render(
    <ConfigProvider theme={{ token: { motion: false } }} button={{ autoInsertSpace: false }} virtual={false}>
      {component}
    </ConfigProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listPins).mockResolvedValue({ items: [PIN] });
});

afterEach(() => {
  destroyActiveDangerPopconfirm();
  cleanup();
  document.body.querySelectorAll('[data-danger-popconfirm]').forEach((el) => el.remove());
  vi.restoreAllMocks();
});

describe('R104-R2 — migrated destructive popconfirm (real antd DOM)', () => {
  it('capabilities mobile delete: cancel keeps capability; confirm calls onRemove', async () => {
    const onRemove = vi.fn();
    mount(
      <CapabilitiesMobileList
        capabilities={[cap]}
        isLoading={false}
        error={null}
        admin
        pendingToggleIds={new Set()}
        toggleErrors={{}}
        onEdit={vi.fn()}
        onToggle={vi.fn()}
        onRemove={onRemove}
        onTransfer={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('cap-mobile-delete-demo.skill'));
    await screen.findByRole('button', { name: '确认删除' });
    expect(onRemove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^取\s*消$/ }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '确认删除' })).toBeNull());
    expect(onRemove).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('cap-mobile-delete-demo.skill'));
    fireEvent.click(await screen.findByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(onRemove).toHaveBeenCalledWith(cap));
  });

  it('workbench pin unpin: cancel keeps pin; confirm calls deletePin', async () => {
    mount(<WorkbenchPinsPanel />);
    await screen.findByText('/me/todo');

    fireEvent.click(screen.getByRole('button', { name: /^取消置顶$/ }));
    await screen.findByRole('button', { name: /^确认取消置顶$/ });
    fireEvent.click(screen.getByRole('button', { name: /^关\s*闭$/ }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^确认取消置顶$/ })).toBeNull());
    expect(deletePin).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /^取消置顶$/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^确认取消置顶$/ }));
    await waitFor(() => expect(deletePin).toHaveBeenCalledWith('pin-1'));
  });
});

describe('R104-R2 — migrated files source guards', () => {
  const repoFile = (rel: string) => path.resolve(process.cwd(), rel);

  const fullyMigrated: Array<[string, number]> = [
    ['src/pages/agent-autonomy/DeliveryTab.tsx', 1],
    ['src/pages/capabilities-page/columns-r30.tsx', 1],
    ['src/pages/capabilities-page/CapabilitiesMobileList.tsx', 1],
    ['src/pages/capabilities-page/CapabilitiesInstallsSection.tsx', 1],
    ['src/pages/mcp-servers/McpServersPage.tsx', 1],
    ['src/pages/mcp-servers/McpHubProfilesPanel.tsx', 2],
    ['src/pages/im-warroom/ImWarRoomPanel.tsx', 1],
    ['src/pages/cost-attribution/QuotaGuardrailsAndCachePanel.tsx', 1],
    ['src/pages/shift-roster/ShiftRosterPage.tsx', 1],
    ['src/pages/workbench-pins/WorkbenchPinsPanel.tsx', 1],
  ];

  it.each(fullyMigrated)('%s uses dangerPopconfirm only (no <Popconfirm> left)', (rel, count) => {
    const src = readFileSync(repoFile(rel), 'utf8');
    expect(src).toMatch(/from '(\.\.\/)+utils\/dangerPopconfirm'/);
    expect(src.match(/dangerPopconfirm\(\{/g)?.length ?? 0).toBe(count);
    expect(src).not.toContain('<Popconfirm');
    expect(src).not.toMatch(/window\.confirm\s*\(/);
  });

  const partiallyMigrated: Array<[string, number]> = [
    ['src/pages/settings/llm-gateway/LlmShadowAndCatalogPanel.tsx', 1],
    ['src/pages/settings/RuntimeOpsPanel.tsx', 1],
  ];

  it.each(partiallyMigrated)('%s migrates only the destructive site (other Popconfirm kept)', (rel, count) => {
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
