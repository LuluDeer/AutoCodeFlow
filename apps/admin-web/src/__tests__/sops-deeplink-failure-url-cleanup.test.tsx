/**
 * R20/task-82 B：Sops 深链**加载失败**时 URL 必须清掉 `sop` / `assignment`。
 *
 * ## 判定（不是默认选一个）
 *
 * 旧行为（R3 失败态）在 `sopsApi.get` reject 后保留 `?sop=<id>`。判定为**无意遗留**：
 *   · 失败时抽屉没有打开，URL 却声称它是打开的——与 R19 closeDetail「URL 必须
 *     反映抽屉状态」的口径矛盾；
 *   · 页内 StateError 已有显式「重试」入口，不需要整页刷新来重试；
 *   · 404 等永久失败下 URL 被永久污染，每次刷新都重复打同一发失败请求；
 *   · 仓内没有任何注释/测试把「保留 URL 供刷新重试」钉成有意语义（R19 交接
 *     文档把它列为未收口项，而非产品裁决）。
 *
 * 修复后：失败只删 `sop` / `assignment`（保留 `project` / `keep` 等其它键），
 * StateError 与错误文案保持可见；重试走 `failedDeepLink` 记住的目标，不依赖 URL。
 *
 * 反证：删掉 `loadDeepLinkTarget` catch 里的 setSearchParams 清理块 ⇒ 本文件
 * 「sop/assignment 为 null」断言转红。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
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

const PROJECT_UUID = '7c2e1b90-bbbb-4bcd-8e2f-0123456789ab';
const ASSIGNMENT_UUID = '8d3f2ca1-cccc-4cde-9f30-123456789abc';

const sop: Sop = {
  id: 'sop-1', slug: 'demo', title: 'Demo SOP', status: 'published', currentVersion: '1.0.0',
  applicationId: null, frontMatterJson: {}, bodyMarkdown: 'body', createdBy: 'tester',
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
};

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location-probe">{location.search}</div>;
}

function searchOf(): string {
  return screen.getByTestId('location-probe').textContent ?? '';
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(sopsApi.list).mockResolvedValue({ items: [], total: 0 });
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

describe('R20 · Sops 深链加载失败清 URL', () => {
  it('失败后只删 sop/assignment，保留 project/keep 与错误态；重试仍可打开抽屉', async () => {
    vi.mocked(sopsApi.get).mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(sop);

    render(
      <MemoryRouter initialEntries={[`/sops?sop=sop-remote&assignment=${ASSIGNMENT_UUID}&project=${PROJECT_UUID}&keep=me`]}>
        <SopsPage />
        <LocationProbe />
      </MemoryRouter>,
    );

    expect(await screen.findByTestId('state-error')).toBeTruthy();
    await waitFor(() => {
      const params = new URLSearchParams(searchOf());
      expect(params.get('sop')).toBeNull();
      expect(params.get('assignment')).toBeNull();
      expect(params.get('project')).toBe(PROJECT_UUID);
      expect(params.get('keep')).toBe('me');
    });
    expect(document.querySelector('.ant-drawer-open')).toBeNull();

    // 重试是显式动作：目标由 failedDeepLink 记住，不依赖已清空的 URL。
    fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
    await waitFor(() => expect(sopsApi.get).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('demo 1.0.0')).toBeTruthy();
    expect(screen.queryByTestId('state-error')).toBeNull();
    // 从列表/重试打开的抽屉本来就不写 sop 深链，URL 保持干净。
    expect(new URLSearchParams(searchOf()).get('sop')).toBeNull();
  });
});
