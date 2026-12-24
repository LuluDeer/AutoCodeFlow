/**
 * W6-3 入职清单页面挂载用例（单测级：mock api 模块 + 真实组件树）。
 *
 * 只钉两件事：
 *  ① 页面默认渲染「入职清单」Tab 且列表行来自 GET /onboarding/runs（视角/状态
 *     过滤参数下推给后端，前端不二次过滤）；
 *  ② 切到「入职模板」Tab 时按 ADMIN 身份拉模板列表并渲染表格行。
 *
 * 不覆盖真实网络 / 真实 PG（属浏览器级与真栈级验证，见切片报告的验收分级）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import i18n from '../../../i18n';
import OnboardingPage from '../OnboardingPage';
import onboardingZh from '../../../locales/groups/onboarding.zh';
import { useAuthStore } from '../../../store/auth';
import { listOnboardingRuns, listOnboardingTemplates } from '../../../api/onboarding';
import type {
  OnboardingRunListResponse,
  OnboardingTemplateListResponse,
} from '../types';

vi.mock('../../../api/onboarding', () => ({
  listOnboardingRuns: vi.fn(),
  listOnboardingTemplates: vi.fn(),
  createOnboardingTemplate: vi.fn(),
  updateOnboardingTemplate: vi.fn(),
  deleteOnboardingTemplate: vi.fn(),
  createOnboardingRun: vi.fn(),
  getOnboardingRun: vi.fn(),
  getOnboardingRunProgress: vi.fn(),
  patchOnboardingRunItem: vi.fn(),
  completeOnboardingRun: vi.fn(),
  cancelOnboardingRun: vi.fn(),
}));

const mockedRuns = vi.mocked(listOnboardingRuns);
const mockedTemplates = vi.mocked(listOnboardingTemplates);

// jsdom 缺口 polyfill：antd Tabs / Table 在 jsdom 下需要 ResizeObserver。
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const runFixture = {
  id: 'run-1',
  templateId: 'tpl-1',
  employeeUserId: '2',
  managerUserId: '3',
  status: 'active' as const,
  startedAt: '2026-12-01T00:00:00.000Z',
  dueAt: '2026-12-04T00:00:00.000Z',
  items: [
    {
      key: 'account',
      title: '开通账号',
      description: null,
      ownerRole: 'hr',
      dueOffsetDays: 0,
      dueAt: '2026-12-01T00:00:00.000Z',
      done: true,
      doneAt: '2026-12-01T01:00:00.000Z',
      note: null,
    },
    {
      key: 'device',
      title: '领设备',
      description: null,
      ownerRole: 'it',
      dueOffsetDays: 3,
      dueAt: '2026-12-04T00:00:00.000Z',
      done: false,
      doneAt: null,
      note: null,
    },
  ],
  completedAt: null,
  createdByUserId: '1',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const runsResponse: OnboardingRunListResponse = { items: [runFixture] };

const templatesResponse: OnboardingTemplateListResponse = {
  items: [
    {
      id: 'tpl-1',
      name: '标准入职',
      description: null,
      department: '研发',
      roleKey: null,
      items: [
        {
          key: 'account',
          title: '开通账号',
          description: null,
          ownerRole: 'hr',
          dueOffsetDays: 0,
        },
      ],
      enabled: true,
      createdByUserId: '1',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
  ],
};

function renderPage() {
  return render(
    <MemoryRouter>
      <OnboardingPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  i18n.addResourceBundle('zh', 'translation', onboardingZh, true, true);
  void i18n.changeLanguage('zh');
  useAuthStore.setState({
    user: { id: 1, username: 'admin', role: 'admin' },
  });
  mockedRuns.mockResolvedValue(runsResponse);
  mockedTemplates.mockResolvedValue(templatesResponse);
});

afterEach(() => {
  cleanup();
});

describe('OnboardingPage 挂载', () => {
  it('默认渲染入职清单：列表行来自 GET /onboarding/runs，未传视角/状态过滤', async () => {
    renderPage();

    await waitFor(() => {
      expect(mockedRuns).toHaveBeenCalled();
    });
    expect(mockedRuns.mock.calls[0][0]).toEqual({ mine: undefined, status: undefined });

    await waitFor(() => {
      expect(screen.getByText('2')).toBeTruthy();
    });
    // 行内进度用 items 现算：1/2 已完成。
    expect(screen.getByText('已完成 1 / 2 项')).toBeTruthy();
  });

  it('切到入职模板 Tab 时按当前身份拉模板列表并渲染行', async () => {
    renderPage();

    const tab = await screen.findByRole('tab', { name: '入职模板' });
    // fireEvent 自带 act 包裹，避免 antd Tabs 的受控更新触发 act() 告警。
    fireEvent.click(tab);

    await waitFor(() => {
      expect(mockedTemplates).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(screen.getByText('标准入职')).toBeTruthy();
    });
    expect(screen.getByText('研发')).toBeTruthy();
  });
});
