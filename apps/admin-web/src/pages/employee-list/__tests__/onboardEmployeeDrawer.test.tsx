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
