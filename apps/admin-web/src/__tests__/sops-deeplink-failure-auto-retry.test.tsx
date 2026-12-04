/**
 * 深链 /sops?sop=<id> 单取失败后，页内 StateError **必须稳定可见**，不能被
 * 一次自动重试闪掉。
 *
 * ## 缺陷现场（真实用户路径）
 *
 * `SopsPage` 的深链 effect 依赖数组里有 `items`（列表行）与 `openDetail`
 * （`useCallback([t])`）。而 catch 分支为了「让重试按钮能重新走到这条拉取路径」
 * 把 `deepLinkApplied.current` **复位成 null**：
 *
 * ```ts
 * .catch((err) => {
 *   deepLinkApplied.current = null;   // ← 去重键被清掉
 *   setDeepLinkError(err);
 * });
 * ```
 *
 * 于是只要 effect 的任一依赖在失败**之后**再变一次，effect 就会重新进入，
 * 而 `deepLinkApplied.current === deepLink.key` 的去重判据已经失效 ⇒ **自动重拉
 * 一次**。真实时序里这几乎必然发生：深链 effect 与列表 `load()` 同时起跑，
 * 单取先失败（列表还在飞），随后 `load()` 落地 ⇒ `items` 变化 ⇒ effect 重跑。
 *
 * 结果取决于第二次请求的成败，而这**不由用户决定**：
 *   · 第二次也失败 ⇒ StateError 重新出现（看起来正常，只是白打一发）；
 *   · 第二次成功（服务端抖动恢复 / 与列表请求的时序差）⇒ 抽屉自动打开、
 *     StateError **一闪而过**。用户看到的是「点链接 → 页面闪一下 → 什么都没
 *     发生或直接跳进抽屉」，且**没有任何重试入口**——这正是深链失败态要解决的
 *     那个问题本身。
 *
 * ## 本文件钉住什么
 *
 * 单取**持续失败**时，列表加载完成（`items` 变化）**不得**触发第二次单取：
 * `sopsApi.get` 必须恰好 1 次，StateError 保持可见。修复后「重试」按钮仍然是
 * 唯一的第二次请求入口（用户显式动作）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Modal } from 'antd';
import '../i18n';
import SopsPage from '../pages/SopsPage';
import { sopsApi } from '../api/sops';
import type { Sop } from '../api/sops';

vi.mock('../api/sops', () => ({
  sopsApi: {
    list: vi.fn(), get: vi.fn(), draft: vi.fn(), updateDraft: vi.fn(), publish: vi.fn(),
    deprecate: vi.fn(), restore: vi.fn(), cancelAssignments: vi.fn(), assign: vi.fn(),
    versions: vi.fn(), assignments: vi.fn(), assignment: vi.fn(), replyClarification: vi.fn(),
    listAssignableExecutors: vi.fn(), assignmentMedia: vi.fn(), viewMedia: vi.fn(),
  },
}));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const sop: Sop = {
  id: 'sop-1', slug: 'demo', title: 'Demo SOP', status: 'published', currentVersion: '1.0.0',
  applicationId: null, frontMatterJson: {}, bodyMarkdown: 'body', createdBy: 'tester',
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(sopsApi.versions).mockResolvedValue([]);
  vi.mocked(sopsApi.assignments).mockResolvedValue([]);
  vi.mocked(sopsApi.assignment).mockResolvedValue({ assignment: null, clarifications: [] } as never);
  vi.mocked(sopsApi.assignmentMedia).mockResolvedValue([]);
  vi.mocked(sopsApi.listAssignableExecutors).mockResolvedValue([]);
});

afterEach(() => {
  Modal.destroyAll();
  cleanup();
  vi.restoreAllMocks();
});

describe('深链单取失败不得被自动重试闪掉', () => {
  it('单取持续失败时，列表加载完成不触发第二次 get；StateError 与重试入口保持可见', async () => {
    // 列表先挂起，模拟「深链单取先失败、列表后落地」的真实时序。
    let releaseList!: (v: { items: Sop[]; total: number }) => void;
    vi.mocked(sopsApi.list).mockReturnValue(
      new Promise((resolve) => { releaseList = resolve; }) as never,
    );
    // 单取**持续**失败（不是 mockRejectedValueOnce）：自动重试会暴露成第 2 次调用。
    vi.mocked(sopsApi.get).mockRejectedValue(new Error('boom'));

    render(
      <MemoryRouter initialEntries={['/sops?sop=sop-remote']}>
        <SopsPage />
      </MemoryRouter>,
    );

    // 第一次单取失败 ⇒ 页内错误态出现。
    expect(await screen.findByTestId('state-error')).toBeTruthy();
    expect(sopsApi.get).toHaveBeenCalledTimes(1);

    // 列表此刻才落地（items 变化 —— 正是触发 effect 重跑的依赖）。
    releaseList({ items: [sop], total: 1 });
    await waitFor(() => expect(screen.getByText('demo')).toBeTruthy());

    // 关键断言：不得因为列表落地而**偷偷**重打一次单取。
    expect(sopsApi.get).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('state-error')).toBeTruthy();

    // 重试仍然是用户显式动作，且只发一次。
    fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
    await waitFor(() => expect(sopsApi.get).toHaveBeenCalledTimes(2));
  });
});
