/**
 * W4-5：计划卡与授权范围面板组件测试。
 *
 * mock `pages/workbench-plan/api.ts`：
 *  - 提议中卡渲染状态 Tag / 步骤 / 范围；
 *  - 批准提交携带当前卡摘要指纹（digest）与收紧后的范围；
 *  - 已批准卡展示授权生效提示条；无活跃卡时进入计划模式。
 * 本文件是切片 W4-5 独占测试，不改既有测试。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
  act,
  within,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../i18n';
import PlanCardPanel from '../pages/workbench-plan/PlanCardPanel';
import { planApi } from '../pages/workbench-plan/api';
import type { PlanCard } from '../pages/workbench-plan/api';
import agentPlanZh from '../locales/groups/agentPlan.zh';

vi.mock('../pages/workbench-plan/api', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../pages/workbench-plan/api')>();
  return {
    ...actual,
    planApi: {
      active: vi.fn(),
      enter: vi.fn(),
      exit: vi.fn(),
      approve: vi.fn(),
      reject: vi.fn(),
    },
  };
});

const mocked = vi.mocked(planApi);

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const proposedCard = (over: Partial<PlanCard> = {}): PlanCard => ({
  id: 'c1111111-1111-4111-8111-111111111111',
  sessionId: 'sess-1',
  planDigest: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  version: 1,
  status: 'proposed',
  baseMode: 'build',
  steps: [{ title: '读取资料', detail: '汇总本周记录' }],
  resources: ['知识库 A'],
  sideEffects: ['更新摘要'],
  allowedScope: { tools: ['filesystem.write'], pathPrefixes: ['/tmp/plan'] },
  approvedBy: null,
  approvedAt: null,
  ...over,
});

function renderPanel(sessionId: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <PlanCardPanel sessionId={sessionId} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  i18n.addResourceBundle('zh', 'translation', agentPlanZh, true, true);
  act(() => {
    i18n.changeLanguage('zh');
  });
});

afterEach(() => {
  cleanup();
});

describe('PlanCardPanel', () => {
  it('渲染提议中卡：状态、步骤、资源、副作用与范围', async () => {
    mocked.active.mockResolvedValue({ card: proposedCard(), grant: null });
    renderPanel('sess-1');

    await waitFor(() => {
      expect(screen.getByText('提议中')).toBeTruthy();
    });
    expect(screen.getByText('读取资料')).toBeTruthy();
    expect(screen.getByText('知识库 A')).toBeTruthy();
    expect(screen.getByText('更新摘要')).toBeTruthy();
    expect(screen.getByText('filesystem.write')).toBeTruthy();
    expect(screen.getByText('/tmp/plan')).toBeTruthy();
    expect(screen.getByText(/0123456789ab/)).toBeTruthy();
  });

  it('批准提交携带当前卡摘要指纹与范围', async () => {
    const card = proposedCard();
    mocked.active.mockResolvedValue({ card, grant: null });
    mocked.approve.mockResolvedValue({ ...card, status: 'approved' });
    renderPanel('sess-1');

    await waitFor(() => {
      expect(screen.getByText('提议中')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('批准此计划与权限范围'));
    const approveModal = await screen.findByRole('dialog');
    const okButton = approveModal.querySelector('.ant-modal-footer .ant-btn-primary');
    expect(okButton).toBeTruthy();
    fireEvent.click(okButton!);

    await waitFor(() => {
      expect(mocked.approve).toHaveBeenCalledWith(card.id, {
        digest: card.planDigest,
        allowedScope: { tools: ['filesystem.write'], pathPrefixes: ['/tmp/plan'] },
      });
    });
  });

  it('已批准卡展示授权生效提示条与退出按钮', async () => {
    mocked.active.mockResolvedValue({
      card: proposedCard({ status: 'approved' }),
      grant: {
        cardId: 'c1111111-1111-4111-8111-111111111111',
        digest: '0123456789abcdef',
        version: 1,
        allowedScope: { tools: ['filesystem.write'], pathPrefixes: ['/tmp/plan'] },
        approvedBy: 'user:1',
        approvedAt: '2026-12-24T01:00:00.000Z',
      },
    });
    renderPanel('sess-1');

    await waitFor(() => {
      expect(screen.getByText('当前工具写操作受此范围约束')).toBeTruthy();
    });
    expect(screen.getByText('退出计划模式恢复')).toBeTruthy();
  });

  it('无活跃卡时进入计划模式', async () => {
    mocked.active.mockResolvedValue({ card: null, grant: null });
    mocked.enter.mockResolvedValue(proposedCard());
    renderPanel('sess-1');

    await waitFor(() => {
      expect(screen.getByText('进入计划模式')).toBeTruthy();
    });
    fireEvent.click(screen.getByText('进入计划模式'));
    const enterModal = await screen.findByRole('dialog');
    fireEvent.change(within(enterModal).getByPlaceholderText('简要描述本次计划要完成的事'), {
      target: { value: '整理本周记录' },
    });
    const enterOk = enterModal.querySelector('.ant-modal-footer .ant-btn-primary');
    expect(enterOk).toBeTruthy();
    fireEvent.click(enterOk!);

    await waitFor(() => {
      expect(mocked.enter).toHaveBeenCalledWith('sess-1', { goal: '整理本周记录' });
    });
  });
});
