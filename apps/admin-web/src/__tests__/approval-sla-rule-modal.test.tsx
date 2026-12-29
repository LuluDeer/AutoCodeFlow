/**
 * SLA 规则弹窗 · 第 4 源 app_deployment 可选项。
 *
 * 词条 `approvalCenter.source.app_deployment` 已存在；弹窗 sourceOptions 必须包含
 * 该来源，选中提交后 body.source = 'app_deployment'。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { RuleModal } from '../pages/approval-center/components/RuleModal';
import * as api from '../pages/approval-center/api';

vi.mock('../pages/approval-center/api', () => ({
  createSlaRule: vi.fn(),
  updateSlaRule: vi.fn(),
}));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

const createSlaRule = vi.mocked(api.createSlaRule);

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage('zh');
  if (!globalThis.ResizeObserver) {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
});

afterEach(() => cleanup());

function dropdownOptions(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('.ant-select-item-option')];
}

describe('SLA 规则弹窗 · app_deployment 来源', () => {
  it('source 下拉包含「应用部署审批」，选中提交 source=app_deployment', async () => {
    createSlaRule.mockResolvedValue({} as never);
    render(<RuleModal open initial={null} onClose={vi.fn()} onSaved={vi.fn()} />);
    const modal = (await screen.findByText('适用来源').then(() =>
      document.querySelector('.ant-modal'),
    )) as HTMLElement;

    const select = modal.querySelector('.ant-select');
    expect(select).toBeTruthy();
    fireEvent.mouseDown(select as Element);
    await waitFor(() => expect(dropdownOptions().length).toBeGreaterThan(0));
    const labels = dropdownOptions().map((o) => o.textContent?.trim());
    expect(labels).toEqual(
      expect.arrayContaining([
        '全部来源',
        'Agent 工具审批',
        '员工授权申请',
        '员工裁决请示',
        '应用部署审批',
      ]),
    );

    const target = dropdownOptions().find(
      (o) => o.textContent?.trim() === '应用部署审批',
    );
    fireEvent.click(target as HTMLElement);

    const nameInput = modal.querySelector('.ant-input') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: '部署超时催办' } });
    const ok = modal.querySelector('.ant-modal-footer .ant-btn-primary');
    fireEvent.click(ok as Element);

    await waitFor(() =>
      expect(createSlaRule).toHaveBeenCalledWith(
        expect.objectContaining({
          name: '部署超时催办',
          source: 'app_deployment',
        }),
      ),
    );
  });
});
