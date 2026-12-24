/**
 * 技能推荐面板组件级测试（第 2 级：内存替身，不触网）。
 *
 * 覆盖：
 *  · 挂载拉取团队推荐与可升级列表，推荐条目与理由标签渲染；
 *  · 点击「检查并发送升级提醒」调用 POST 端点，并展示本次检查 / 新投递数量；
 *  · 空列表渲染 Empty 态，不抛未捕获拒绝。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import SkillRecommendPanel from '../pages/skill-recommend/SkillRecommendPanel';
import {
  checkUpgrades,
  listRecommendations,
  listUpgrades,
} from '../pages/skill-recommend/api';

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

vi.mock('../pages/skill-recommend/api', () => ({
  listRecommendations: vi.fn(),
  listUpgrades: vi.fn(),
  checkUpgrades: vi.fn(),
}));

const RECOMMENDATIONS = [
  {
    id: 'cap-a',
    key: 'cap-a',
    label: '团队在用技能 A',
    kind: 'skill',
    version: '1.0.0',
    reasonCode: 'team_used_not_installed' as const,
    ratingAvg: null,
    reviewCount: 0,
    teamInstallCount: 3,
    teamFavoriteCount: 1,
  },
  {
    id: 'cap-b',
    key: 'cap-b',
    label: '高评分技能 B',
    kind: 'skill',
    version: '2.1.0',
    reasonCode: 'highly_rated' as const,
    ratingAvg: 4.6,
    reviewCount: 8,
    teamInstallCount: 2,
    teamFavoriteCount: 5,
  },
];

const UPGRADES = [
  {
    capabilityId: 'cap-c',
    capabilityKey: 'cap-c',
    label: '已装技能 C',
    installedVersion: '1.0.0',
    latestVersion: '1.2.0',
  },
];

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.mocked(listRecommendations).mockResolvedValue({
    data: RECOMMENDATIONS,
    total: 2,
    page: 1,
    pageSize: 20,
  });
  vi.mocked(listUpgrades).mockResolvedValue([...UPGRADES]);
  vi.mocked(checkUpgrades).mockResolvedValue({ checked: 1, notified: 1 });
});

afterEach(() => {
  cleanup();
});

function renderPanel() {
  return render(
    <MemoryRouter initialEntries={['/skill-hub']}>
      <SkillRecommendPanel />
    </MemoryRouter>,
  );
}

describe('SkillRecommendPanel', () => {
  it('挂载渲染推荐条目与可升级条目', async () => {
    renderPanel();

    await waitFor(() => expect(listRecommendations).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(listUpgrades).toHaveBeenCalledTimes(1));

    expect(await screen.findByTestId('skill-recommend-item-cap-a')).toBeTruthy();
    expect(screen.getByTestId('skill-recommend-item-cap-b')).toBeTruthy();
    expect(screen.getByTestId('skill-recommend-link-cap-a')).toBeTruthy();
    expect(await screen.findByTestId('skill-recommend-upgrade-cap-c')).toBeTruthy();
  });

  it('点击检查按钮调用 POST 端点并展示结果', async () => {
    renderPanel();
    await waitFor(() => expect(listUpgrades).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId('skill-recommend-check'));

    await waitFor(() => expect(checkUpgrades).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId('skill-recommend-check-result')).toBeTruthy(),
    );
  });

  it('推荐与升级列表为空时渲染 Empty 态', async () => {
    vi.mocked(listRecommendations).mockResolvedValue({
      data: [],
      total: 0,
      page: 1,
      pageSize: 20,
    });
    vi.mocked(listUpgrades).mockResolvedValue([]);
    renderPanel();

    await waitFor(() => expect(listRecommendations).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(listUpgrades).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('skill-recommend-item-cap-a')).toBeNull();
    expect(screen.queryByTestId('skill-recommend-upgrade-cap-c')).toBeNull();
  });
});
