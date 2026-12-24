/**
 * W3-5 · IM 审批卡片面板回归。
 *
 * 替身层级：mock `../pages/approval-im/api` —— 只证明面板装配、发送表单提交参数
 * 与行内按钮锁定来源 / 单号；不证明真实 HTTP / 后端契约。
 *
 * 覆盖：
 * ① 卡片记录列表渲染（来源 / 渠道 / 状态 / 单号）；
 * ② 面板发送弹窗：source / approvalId / channel 落进 sendCard body；
 * ③ 行内按钮：props 锁定 source 与单号，提交不被表单覆盖。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import i18n from '../i18n';
import approvalImZh from '../locales/groups/approvalIm.zh';
import ApprovalImCardsPanel from '../pages/approval-im/ApprovalImCardsPanel';
import SendApprovalImCardButton from '../pages/approval-im/SendApprovalImCardButton';
import { listCards, sendCard } from '../pages/approval-im/api';

vi.mock('../pages/approval-im/api', () => ({
  listCards: vi.fn(),
  sendCard: vi.fn(),
}));

const api = vi.mocked({ listCards, sendCard });

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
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

const card = {
  id: 'card-1',
  source: 'agent_approval' as const,
  approvalId: 'apr-100',
  channel: 'feishu' as const,
  recipient: 'alice-im',
  title: '生产部署审批',
  summary: '会话官网部署',
  status: 'pending' as const,
  decisionReason: null,
  delivery: { feishu: 'sent' },
  expiresAt: '2026-12-25T08:00:00.000Z',
  createdAt: '2026-12-24T08:00:00.000Z',
};

function inputByLabel(modal: HTMLElement, label: string): HTMLInputElement {
  const labelEl = Array.from(modal.querySelectorAll('div')).find(
    (d) => d.textContent?.trim() === label,
  );
  const wrap = labelEl?.parentElement;
  const inputs = [...(wrap?.querySelectorAll('input') ?? [])].filter(
    (i) => !i.closest('.ant-select'),
  );
  const input = inputs[0];
  if (!input) throw new Error(`input for ${label} not found`);
  return input as HTMLInputElement;
}

/** antd v6 下拉用 mouseDown 展开，选项按类名定位（无可访问 role）。 */
async function openSelect(select: Element): Promise<HTMLElement[]> {
  fireEvent.mouseDown(select);
  await waitFor(() => {
    const opts = [...document.querySelectorAll<HTMLElement>('.ant-select-item-option')];
    if (opts.length === 0) throw new Error('dropdown not open');
  });
  return [...document.querySelectorAll<HTMLElement>('.ant-select-item-option')];
}

async function clickOption(select: Element, label: string) {
  const opts = await openSelect(select);
  const target = opts.find((o) => o.textContent?.trim() === label);
  if (!target) throw new Error(`option ${label} not found`);
  fireEvent.click(target);
}

/** 点弹窗底部确认键（主按钮；footer 首键是取消）。 */
function clickModalOk(modal: HTMLElement) {
  const ok = modal.querySelector('.ant-modal-footer .ant-btn-primary');
  if (!ok) throw new Error('modal ok button not found');
  fireEvent.click(ok);
}

beforeEach(() => {
  vi.clearAllMocks();
  i18n.addResourceBundle('zh', 'translation', approvalImZh, true, true);
  act(() => {
    i18n.changeLanguage('zh');
  });
  api.listCards.mockResolvedValue([card]);
});

afterEach(() => cleanup());

describe('W3-5 ApprovalImCardsPanel', () => {
  it('卡片记录列表渲染', async () => {
    render(<ApprovalImCardsPanel />);
    expect(await screen.findByText('apr-100')).toBeTruthy();
    expect(screen.getByText('Agent 审批')).toBeTruthy();
    expect(screen.getByText('飞书')).toBeTruthy();
    expect(screen.getByText('待处理')).toBeTruthy();
  });

  it('发送弹窗：source / approvalId / channel 落进 sendCard body', async () => {
    render(<ApprovalImCardsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: /推送卡片/ }));

    const modal = (await screen.findByText('审批来源').then(() =>
      document.querySelector('.ant-modal'),
    )) as HTMLElement;

    // 来源下拉选「Agent 审批」。
    const sourceSelect = modal.querySelectorAll('.ant-select')[0];
    await clickOption(sourceSelect, 'Agent 审批');

    const idInput = inputByLabel(modal, '审批单号');
    fireEvent.change(idInput, { target: { value: 'apr-200' } });

    // 渠道选 Webhook。
    const channelSelect = modal.querySelectorAll('.ant-select')[1];
    await clickOption(channelSelect, 'Webhook');

    clickModalOk(modal);
    await waitFor(() => expect(api.sendCard).toHaveBeenCalledTimes(1));

    const body = api.sendCard.mock.calls[0][0];
    expect(body.source).toBe('agent_approval');
    expect(body.id).toBe('apr-200');
    expect(body.channel).toBe('webhook');
  });

  it('行内按钮：props 锁定来源与单号，提交不被覆盖', async () => {
    render(
      <SendApprovalImCardButton source="employee_grant_request" sourceId="gr-88" />,
    );
    fireEvent.click(await screen.findByRole('button', { name: /推送审批卡片/ }));

    const modal = (await screen.findByText('审批来源').then(() =>
      document.querySelector('.ant-modal'),
    )) as HTMLElement;
    const idInput = inputByLabel(modal, '审批单号');
    await waitFor(() => expect(idInput.value).toBe('gr-88'));
    expect(idInput.disabled).toBe(true);

    clickModalOk(modal);
    await waitFor(() => expect(api.sendCard).toHaveBeenCalledTimes(1));
    expect(api.sendCard.mock.calls[0][0]).toMatchObject({
      source: 'employee_grant_request',
      id: 'gr-88',
    });
  });
});
