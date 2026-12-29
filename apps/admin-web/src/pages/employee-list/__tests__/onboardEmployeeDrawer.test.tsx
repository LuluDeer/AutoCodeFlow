/**
 * W63-5 · 一句话雇员工抽屉单测（单测 / 内存替身级，不触网）。
 *
 * 覆盖：描述 → 生成草稿 → 确认创建（两次 API 调用与 payload 形状）、名称必填拦截、
 * 生成失败/创建失败错误态、启发式兜底提示、能力勾选裁剪，以及 onboardingTypes 纯函数归一。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../../../i18n';
import onboardingZh from '../../../locales/groups/employeeOnboarding.zh';
import { message } from '../../../utils/toast';
import OnboardEmployeeDrawer from '../OnboardEmployeeDrawer';
import {
  buildOnboardingApplyPayload,
  normalizeOnboardingApplyResult,
  normalizeOnboardingDraft,
  onboardingDraftErrorReason,
  type OnboardingDraft,
} from '../onboardingTypes';

const mocks = vi.hoisted(() => ({
  createOnboardingDraft: vi.fn(),
  applyOnboardingDraft: vi.fn(),
}));

vi.mock('../../../api/employeeOnboarding', () => mocks);
vi.mock('../../../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn() },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const DRAFT = {
  draftId: 'eyJkIjoiMSJ9.sig-abc',
  name: '告警日报员',
  title: '告警总结',
  personaPrompt: '每天早上总结昨日告警，发现 P1 立即上报。',
  capabilitySet: ['kb.search', 'alert.query'],
  triggerConfig: [{ kind: 'cron', expression: '0 9 * * *', timezone: 'Asia/Shanghai' }],
  memoryPolicy: {},
  approvalPolicy: {},
  grantRequests: [{ capabilityKey: 'alert.query', reason: '需要读取告警' }],
  risks: ['发布后仍需逐项申请授权'],
  source: 'ai',
};

beforeEach(() => {
  i18n.addResourceBundle('zh', 'translation', onboardingZh, true, true);
  void i18n.changeLanguage('zh');
  mocks.createOnboardingDraft.mockReset();
  mocks.applyOnboardingDraft.mockReset();
  vi.mocked(message.success).mockReset();
  vi.mocked(message.error).mockReset();
});

afterEach(() => {
  cleanup();
});

function renderDrawer(extra: { onCreated?: (id: string) => void } = {}) {
  const onClose = vi.fn();
  render(
    <OnboardEmployeeDrawer
      open
      onClose={onClose}
      onCreated={extra.onCreated}
    />,
  );
  return { onClose };
}

async function generateDraft() {
  mocks.createOnboardingDraft.mockResolvedValue(DRAFT);
  fireEvent.change(screen.getByTestId('onboard-description'), {
    target: { value: '每天早上 9 点总结告警' },
  });
  fireEvent.click(screen.getByTestId('onboard-generate'));
  await screen.findByTestId('onboard-draft-card');
}

describe('OnboardEmployeeDrawer · 主路径', () => {
  it('描述 → 生成草稿 → 确认创建：两次 API 调用与 payload 形状正确', async () => {
    const onCreated = vi.fn();
    mocks.applyOnboardingDraft.mockResolvedValue({
      employeeId: 'emp-9',
      versionId: 'ver-1',
      pendingGrants: ['alert.query'],
    });
    renderDrawer({ onCreated });

    expect((screen.getByTestId('onboard-generate') as HTMLButtonElement).disabled).toBe(true);
    await generateDraft();
    expect(mocks.createOnboardingDraft).toHaveBeenCalledWith({
      description: '每天早上 9 点总结告警',
    });
    expect(screen.getByTestId('onboard-draft-source').textContent).toContain('AI 生成');
    expect(screen.getByTestId('onboard-draft-persona').textContent).toContain('P1');
    expect(screen.getByTestId('onboard-trigger-list').textContent).toContain('0 9 * * *');
    expect(screen.getByTestId('onboard-grant-list').textContent).toContain('alert.query');
    expect(screen.getByTestId('onboard-risk-list').textContent).toContain('授权');

    fireEvent.click(screen.getByTestId('onboard-apply'));
    await screen.findByTestId('onboard-result');
    expect(mocks.applyOnboardingDraft).toHaveBeenCalledWith(DRAFT.draftId, {
      confirmName: '告警日报员',
      acceptCapabilityKeys: ['kb.search', 'alert.query'],
    });
    expect(message.success).toHaveBeenCalled();
    expect(screen.getByTestId('onboard-result-grants').textContent).toContain('alert.query');

    fireEvent.click(screen.getByTestId('onboard-go-detail'));
    expect(onCreated).toHaveBeenCalledWith('emp-9');
  });

  it('取消勾选的能力不进入 apply payload', async () => {
    mocks.applyOnboardingDraft.mockResolvedValue({
      employeeId: 'emp-9',
      versionId: 'ver-1',
      pendingGrants: [],
    });
    renderDrawer();
    await generateDraft();
    const group = screen.getByTestId('onboard-capability-group');
    const boxes = group.querySelectorAll('input[type="checkbox"]');
    expect(boxes.length).toBe(2);
    fireEvent.click(boxes[1]);
    fireEvent.click(screen.getByTestId('onboard-apply'));
    await waitFor(() => expect(mocks.applyOnboardingDraft).toHaveBeenCalled());
    expect(mocks.applyOnboardingDraft).toHaveBeenCalledWith(DRAFT.draftId, {
      confirmName: '告警日报员',
      acceptCapabilityKeys: ['kb.search'],
    });
  });

  it('名称为空时拦截提交并提示，不发 apply 请求', async () => {
    renderDrawer();
    await generateDraft();
    fireEvent.change(screen.getByTestId('onboard-draft-name'), { target: { value: '   ' } });
    fireEvent.click(screen.getByTestId('onboard-apply'));
    expect(await screen.findByTestId('onboard-name-error')).toBeTruthy();
    expect(mocks.applyOnboardingDraft).not.toHaveBeenCalled();
  });
});

describe('OnboardEmployeeDrawer · 降级与错误态', () => {
  it('生成失败显示错误提示，不进入草稿卡', async () => {
    mocks.createOnboardingDraft.mockRejectedValue(new Error('网关超时'));
    renderDrawer();
    fireEvent.change(screen.getByTestId('onboard-description'), { target: { value: '帮我招个员工' } });
    fireEvent.click(screen.getByTestId('onboard-generate'));
    expect(await screen.findByTestId('onboard-draft-error')).toBeTruthy();
    expect(screen.queryByTestId('onboard-draft-card')).toBeNull();
    expect(message.error).toHaveBeenCalled();
  });

  it('响应缺 draftId 视为失败（不渲染半张草稿卡）', async () => {
    mocks.createOnboardingDraft.mockResolvedValue({ name: '缺令牌' });
    renderDrawer();
    fireEvent.change(screen.getByTestId('onboard-description'), { target: { value: '缺令牌' } });
    fireEvent.click(screen.getByTestId('onboard-generate'));
    expect(await screen.findByTestId('onboard-draft-error')).toBeTruthy();
    expect(screen.queryByTestId('onboard-draft-card')).toBeNull();
  });

  it('创建失败显示错误提示并停留在草稿卡，可重试', async () => {
    mocks.applyOnboardingDraft.mockRejectedValueOnce(new Error('冲突'));
    renderDrawer();
    await generateDraft();
    fireEvent.click(screen.getByTestId('onboard-apply'));
    expect(await screen.findByTestId('onboard-apply-error')).toBeTruthy();
    expect(screen.getByTestId('onboard-draft-card')).toBeTruthy();
    expect(message.error).toHaveBeenCalled();
  });

  it('启发式兜底时显示来源标签与提示', async () => {
    mocks.createOnboardingDraft.mockResolvedValue({ ...DRAFT, source: 'heuristic' });
    renderDrawer();
    fireEvent.change(screen.getByTestId('onboard-description'), { target: { value: '告警日报' } });
    fireEvent.click(screen.getByTestId('onboard-generate'));
    await screen.findByTestId('onboard-draft-card');
    expect(screen.getByTestId('onboard-draft-source').textContent).toContain('规则生成');
    expect(screen.getByTestId('onboard-source-hint')).toBeTruthy();
  });
});

describe('OnboardEmployeeDrawer · 草稿过期恢复', () => {
  const EXPIRED_ERR = {
    errorCode: 'VALIDATION_FAILED',
    message: '参数校验失败：draftId 已过期，请重新生成草稿',
    params: { detail: 'draftId 已过期，请重新生成草稿', reason: 'DRAFT_EXPIRED' },
  };

  async function openReviewWithApplyFailure(err: unknown) {
    mocks.applyOnboardingDraft.mockRejectedValueOnce(err);
    renderDrawer();
    fireEvent.change(screen.getByTestId('onboard-description'), {
      target: { value: '每天早上 9 点总结告警' },
    });
    mocks.createOnboardingDraft.mockResolvedValue(DRAFT);
    fireEvent.click(screen.getByTestId('onboard-generate'));
    await screen.findByTestId('onboard-draft-card');
    fireEvent.click(screen.getByTestId('onboard-apply'));
  }

  it('草稿过期时出现「重新生成草稿」按钮，点击后复用原描述重新生成并清除过期态', async () => {
    mocks.createOnboardingDraft
      .mockResolvedValueOnce(DRAFT)
      .mockResolvedValueOnce({ ...DRAFT, draftId: 'eyJkIjoiMiJ9.sig-def', name: '告警日报员二号' });
    await openReviewWithApplyFailure(EXPIRED_ERR);
    expect(await screen.findByTestId('onboard-draft-expired')).toBeTruthy();
    expect(screen.queryByTestId('onboard-apply-error')).toBeNull();

    fireEvent.click(screen.getByTestId('onboard-regenerate'));
    await waitFor(() => expect(mocks.createOnboardingDraft).toHaveBeenCalledTimes(2));
    expect(mocks.createOnboardingDraft).toHaveBeenLastCalledWith({
      description: '每天早上 9 点总结告警',
    });
    await waitFor(() => expect(screen.queryByTestId('onboard-draft-expired')).toBeNull());
    expect((screen.getByTestId('onboard-draft-name') as HTMLInputElement).value).toBe('告警日报员二号');
    expect(screen.getByTestId('onboard-draft-card')).toBeTruthy();
  });

  it('重新生成失败时错误可见且可再试一次', async () => {
    mocks.createOnboardingDraft
      .mockResolvedValueOnce(DRAFT)
      .mockRejectedValueOnce(new Error('网关超时'))
      .mockResolvedValueOnce({ ...DRAFT, draftId: 'eyJkIjoiMyJ9.sig-ghi', name: '告警日报员三号' });
    await openReviewWithApplyFailure(EXPIRED_ERR);
    expect(await screen.findByTestId('onboard-draft-expired')).toBeTruthy();

    fireEvent.click(screen.getByTestId('onboard-regenerate'));
    expect(await screen.findByTestId('onboard-regenerate-error')).toBeTruthy();
    expect(screen.getByTestId('onboard-draft-expired')).toBeTruthy();

    fireEvent.click(screen.getByTestId('onboard-regenerate'));
    await waitFor(() => expect(mocks.createOnboardingDraft).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByTestId('onboard-regenerate-error')).toBeNull());
    expect(screen.queryByTestId('onboard-draft-expired')).toBeNull();
  });

  it('非过期错误不出现「重新生成草稿」按钮，保持原有错误展示', async () => {
    await openReviewWithApplyFailure({
      errorCode: 'VALIDATION_FAILED',
      message: '参数校验失败：draftId 无效，请重新生成草稿',
      params: { detail: 'draftId 无效，请重新生成草稿', reason: 'DRAFT_INVALID' },
    });
    expect(await screen.findByTestId('onboard-apply-error')).toBeTruthy();
    expect(screen.queryByTestId('onboard-draft-expired')).toBeNull();
    expect(screen.queryByTestId('onboard-regenerate')).toBeNull();
  });
});

describe('onboardingDraftErrorReason 纯函数', () => {
  it('只认 VALIDATION_FAILED + params.reason 的草稿错误，其余返回 null', () => {
    expect(
      onboardingDraftErrorReason({
        errorCode: 'VALIDATION_FAILED',
        params: { reason: 'DRAFT_EXPIRED' },
      }),
    ).toBe('DRAFT_EXPIRED');
    expect(
      onboardingDraftErrorReason({
        response: { data: { errorCode: 'VALIDATION_FAILED', params: { reason: 'DRAFT_INVALID' } } },
      }),
    ).toBe('DRAFT_INVALID');
    expect(onboardingDraftErrorReason({ errorCode: 'VALIDATION_FAILED', params: {} })).toBeNull();
    expect(
      onboardingDraftErrorReason({
        errorCode: 'EMPLOYEE_CAPABILITY_NOT_FOUND',
        params: { reason: 'DRAFT_EXPIRED' },
      }),
    ).toBeNull();
    expect(onboardingDraftErrorReason(new Error('冲突'))).toBeNull();
    expect(onboardingDraftErrorReason(null)).toBeNull();
  });
});

describe('onboardingTypes 归一纯函数', () => {
  it('normalizeOnboardingDraft 收敛不可信字段并保留合法草稿', () => {
    const normalized = normalizeOnboardingDraft({
      ...DRAFT,
      capabilitySet: ['kb.search', 'kb.search', 42, '', '  alert.query  '],
      risks: ['风险一', 7, '风险二'],
      triggerConfig: [DRAFT.triggerConfig[0], { kind: 'cron' }],
      source: 'unknown',
    });
    expect(normalized?.capabilitySet).toEqual(['kb.search', 'alert.query']);
    expect(normalized?.risks).toEqual(['风险一', '风险二']);
    expect(normalized?.triggerConfig).toHaveLength(1);
    expect(normalized?.source).toBe('ai');
  });

  it('normalizeOnboardingDraft 缺 draftId 或 name 返回 null', () => {
    expect(normalizeOnboardingDraft({ ...DRAFT, draftId: '' })).toBeNull();
    expect(normalizeOnboardingDraft({ ...DRAFT, name: '  ' })).toBeNull();
    expect(normalizeOnboardingDraft(null)).toBeNull();
  });

  it('buildOnboardingApplyPayload 只保留草稿能力并去空白名称', () => {
    const draft = DRAFT as OnboardingDraft;
    expect(buildOnboardingApplyPayload(draft, '  新名字  ', ['alert.query', 'unknown', 'alert.query'])).toEqual({
      confirmName: '新名字',
      acceptCapabilityKeys: ['alert.query'],
    });
    expect(buildOnboardingApplyPayload(draft, '   ', [])).toEqual({ acceptCapabilityKeys: [] });
  });

  it('normalizeOnboardingApplyResult 缺 employeeId 返回 null', () => {
    expect(normalizeOnboardingApplyResult({ versionId: 'v' })).toBeNull();
    expect(normalizeOnboardingApplyResult({ employeeId: 'emp-1', pendingGrants: ['a', 'a'] })).toEqual({
      employeeId: 'emp-1',
      versionId: '',
      pendingGrants: ['a'],
    });
  });
});
