/**
 * MEDIA-ERR-01 反证（调用方）：`viewClarificationMedia` 捕获媒体查看失败后必须走
 * `showApiError`——有 errorCode 取本地化字典、无码回落后端 message，不再用裸
 * `catch { message.error(t('sops.mediaViewFailed')) }` 把原因吞成泛化提示。
 *
 * viewMedia 已在 api 层把 blob 错误体解析成同形对象（见 sops-media-view-error.test.ts），
 * 这里钉住「解析出来的对象确实被 render 成具体文案」这一环。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '../i18n';
import { setLanguage } from '../i18n';
import SopsPage from '../pages/SopsPage';
import { sopsApi } from '../api/sops';
import { message } from '../utils/toast';
import type { Sop, SopAssignment, SopClarification, AssignableExecutor } from '../api/sops';

vi.mock('../api/sops', () => ({
  sopsApi: {
    list: vi.fn(),
    get: vi.fn(),
    draft: vi.fn(),
    updateDraft: vi.fn(),
    publish: vi.fn(),
    deprecate: vi.fn(),
    restore: vi.fn(),
    cancelAssignments: vi.fn(),
    assign: vi.fn(),
    versions: vi.fn(),
    assignments: vi.fn(),
    assignment: vi.fn(),
    replyClarification: vi.fn(),
    listAssignableExecutors: vi.fn(),
    assignmentMedia: vi.fn(),
    viewMedia: vi.fn(),
  },
}));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const sop: Sop = {
  id: 'sop-1', slug: 'demo', title: 'Demo SOP', status: 'published', currentVersion: '1.0.0',
  applicationId: null, frontMatterJson: {}, bodyMarkdown: 'body', createdBy: 'tester',
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
};

const assignment: SopAssignment = {
  id: 'asg-1', sopId: 'sop-1', sopVersion: '1.0.0', targetExecutorId: 'exec-1',
  targetAgentSessionId: null, status: 'in_progress', clarificationRound: 1, maxRounds: 5,
  resultJson: null, parentSessionId: null, pulledAt: '2026-01-01T01:00:00Z',
  lastProgressAt: null, progressJson: null, attempt: 1, lastReplyDeliveredAt: null,
  capabilitySnapshotJson: null, permissionProfileAtPull: null, assignedBy: 'tester',
  verificationStatus: null, verificationSessionId: null,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T02:00:00Z',
};

/** 澄清里挂一个媒体引用 ⇒ 渲染出走 viewClarificationMedia 的「查看 · 截图」按钮。 */
const clarification: SopClarification = {
  id: 'clr-1', clientClarificationId: null, assignmentId: 'asg-1', round: 1,
  question: '第 3 步弹窗点不动', questionContextJson: null, answer: null, resolution: null,
  newSopVersion: null,
  mediaRefsJson: [{ kind: 'screenshot', url: '/api/sop/media/m-missing' }],
  reviewSessionId: null,
  createdAt: '2026-01-01T01:30:00Z', updatedAt: '2026-01-01T01:30:00Z',
};

const executor: AssignableExecutor = {
  id: 'exec-1', appName: 'alpha-app', address: '10.0.0.1', status: 'online',
  lastHeartbeat: null, agentCapabilities: ['shell'],
};

beforeEach(async () => {
  await setLanguage('zh');
  vi.mocked(sopsApi.list).mockReset().mockResolvedValue({ items: [sop], total: 1 });
  vi.mocked(sopsApi.versions).mockReset().mockResolvedValue([]);
  vi.mocked(sopsApi.assignments).mockReset().mockResolvedValue([assignment]);
  vi.mocked(sopsApi.assignment).mockReset().mockResolvedValue({ assignment, clarifications: [clarification] });
  vi.mocked(sopsApi.assignmentMedia).mockReset().mockResolvedValue([]);
  vi.mocked(sopsApi.replyClarification).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(sopsApi.assign).mockReset().mockResolvedValue({} as never);
  vi.mocked(sopsApi.listAssignableExecutors).mockReset().mockResolvedValue([executor]);
  vi.mocked(sopsApi.viewMedia).mockReset().mockResolvedValue(undefined);
  vi.mocked(message.success).mockReset();
  vi.mocked(message.error).mockReset();
  vi.mocked(message.warning).mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('MEDIA-ERR-01 — 媒体查看失败走 showApiError，不吞成泛化提示', () => {
  it('有 errorCode：展示本地化文案，不再补「媒体打开失败」通用条', async () => {
    // viewMedia 已把 blob 错误体解析成这个同形对象（api 层反证见另一 spec）
    vi.mocked(sopsApi.viewMedia).mockRejectedValueOnce({
      errorCode: 'SOP_MEDIA_NOT_FOUND',
      message: 'Media m-missing not found',
      params: { id: 'm-missing' },
    });

    render(<MemoryRouter><SopsPage /></MemoryRouter>);
    await screen.findByText('Demo SOP');
    fireEvent.click(screen.getByText('详 情'));
    await screen.findByText('指派与澄清');
    fireEvent.click(screen.getByText('指派与澄清'));

    const viewBtn = await screen.findByRole('button', { name: /查看 · 截图/ });
    fireEvent.click(viewBtn);

    await waitFor(() => expect(sopsApi.viewMedia).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(message.error).toHaveBeenCalledWith('媒体 m-missing 不存在'),
    );
    expect(message.error).not.toHaveBeenCalledWith('媒体打开失败');
  });

  it('无码但有后端 message：回落后端原文，同样不弹泛化提示', async () => {
    vi.mocked(sopsApi.viewMedia).mockRejectedValueOnce({
      message: '媒体已被保留期清理',
    });

    render(<MemoryRouter><SopsPage /></MemoryRouter>);
    await screen.findByText('Demo SOP');
    fireEvent.click(screen.getByText('详 情'));
    await screen.findByText('指派与澄清');
    fireEvent.click(screen.getByText('指派与澄清'));

    fireEvent.click(await screen.findByRole('button', { name: /查看 · 截图/ }));

    await waitFor(() => expect(message.error).toHaveBeenCalledWith('媒体已被保留期清理'));
    expect(message.error).not.toHaveBeenCalledWith('媒体打开失败');
  });
});
