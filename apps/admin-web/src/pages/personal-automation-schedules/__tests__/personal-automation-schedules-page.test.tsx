/**
 * W14-3：个人自动化调度计划页面组件测试。
 *
 * mock `api/personalAutomationSchedules` 与 `api/personalAutomations`：
 *  1. 渲染计划并关联出规则名 + cron + 下次运行（含未关联规则的回退展示）；
 *  2. 点击立即运行调用 API、成功后刷新并出现成功提示；
 *  3. 空态；
 *  4. 加载失败显示 StateError 且重试可恢复。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import i18n from '../../../i18n';
import PersonalAutomationSchedulesPage from '../PersonalAutomationSchedulesPage';
import {
  listPersonalAutomationSchedules,
  runPersonalAutomationSchedule,
} from '../../../api/personalAutomationSchedules';
import { listPersonalAutomations } from '../../../api/personalAutomations';
import { message } from '../../../utils/toast';
import { formatDateTime } from '../../../utils/timeFormat';
import personalAutomationSchedulesZh from '../../../locales/groups/personalAutomationSchedules.zh';
import personalAutomationSchedulesEn from '../../../locales/groups/personalAutomationSchedules.en';
import type { PersonalAutomation } from '../../personal-automations/types';
import type { PersonalAutomationSchedule } from '../types';

vi.mock('../../../api/personalAutomationSchedules', () => ({
  listPersonalAutomationSchedules: vi.fn(),
  runPersonalAutomationSchedule: vi.fn(),
}));

vi.mock('../../../api/personalAutomations', () => ({
  listPersonalAutomations: vi.fn(),
}));

const mockedListSchedules = vi.mocked(listPersonalAutomationSchedules);
const mockedRunSchedule = vi.mocked(runPersonalAutomationSchedule);
const mockedListRules = vi.mocked(listPersonalAutomations);

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const NEXT_RUN_AT = '2026-12-26T01:00:00.000Z';

function schedule(overrides: Partial<PersonalAutomationSchedule> = {}): PersonalAutomationSchedule {
  return {
    id: 'sched-1',
    automationId: 'rule-1',
    ownerUserId: 'user-1',
    cron: '0 9 * * *',
    enabled: true,
    nextRunAt: NEXT_RUN_AT,
    lastRunAt: null,
    lastStatus: null,
    lastError: null,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
}

function rule(overrides: Partial<PersonalAutomation> = {}): PersonalAutomation {
  return {
    id: 'rule-1',
    name: '晨间巡检通知',
    description: null,
    ownerUserId: 'user-1',
    triggerType: 'schedule',
    triggerConfig: { cron: '0 9 * * *' },
    actionType: 'notify',
    actionConfig: { title: '巡检' },
    enabled: true,
    lastRunAt: null,
    runCount: 0,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
}

function pageOf(
  items: PersonalAutomationSchedule[],
  overrides: { page?: number; pageSize?: number; total?: number } = {},
) {
  const page = overrides.page ?? 1;
  const pageSize = overrides.pageSize ?? 20;
  const total = overrides.total ?? items.length;
  return {
    items,
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
  };
}

function renderPage() {
  return render(
    <MemoryRouter>
      <PersonalAutomationSchedulesPage />
    </MemoryRouter>,
  );
}

describe('W14-3 PersonalAutomationSchedulesPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    i18n.addResourceBundle('zh', 'translation', personalAutomationSchedulesZh, true, true);
    i18n.addResourceBundle('en', 'translation', personalAutomationSchedulesEn, true, true);
    void i18n.changeLanguage('zh');
    mockedListRules.mockResolvedValue({ items: [rule()] });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('zh/en 词条键集合逐字一致，且不包含 nav.* / palette.* 键', () => {
    expect(Object.keys(personalAutomationSchedulesEn).sort()).toEqual(
      Object.keys(personalAutomationSchedulesZh).sort(),
    );
    for (const key of Object.keys(personalAutomationSchedulesZh)) {
      expect(key.startsWith('personalAutomationSchedules.')).toBe(true);
    }
  });

  it('渲染计划并关联出规则名 + cron + 下次运行（未关联规则回退 automationId）', async () => {
    const orphanAutomationId = 'unlinked-automation-id-9999';
    mockedListSchedules.mockResolvedValue(
      pageOf([
        schedule(),
        schedule({
          id: 'sched-2',
          automationId: orphanAutomationId,
          cron: '*/15 * * * *',
          enabled: false,
          lastRunAt: '2026-12-25T01:00:00.000Z',
          lastStatus: 'failed',
          lastError: '执行超时超过 60s',
        }),
      ]),
    );

    renderPage();

    expect(await screen.findByText('晨间巡检通知')).toBeTruthy();
    expect(screen.getByTestId('personal-automation-schedules-page')).toBeTruthy();
    expect(screen.getByTestId('personal-automation-schedules-table')).toBeTruthy();
    expect(screen.getByText(personalAutomationSchedulesZh['personalAutomationSchedules.title'])).toBeTruthy();
    expect(screen.getByText('0 9 * * *')).toBeTruthy();
    expect(screen.getByText('*/15 * * * *')).toBeTruthy();
    expect(screen.getAllByText(formatDateTime(NEXT_RUN_AT)).length).toBeGreaterThan(0);
    expect(screen.getByText('执行超时超过 60s')).toBeTruthy();
    expect(screen.getByText(personalAutomationSchedulesZh['personalAutomationSchedules.status.failed'])).toBeTruthy();
    expect(screen.getByText(personalAutomationSchedulesZh['personalAutomationSchedules.ruleMissing'])).toBeTruthy();
    expect(screen.getByText(`${orphanAutomationId.slice(0, 8)}…`)).toBeTruthy();
    expect(mockedListSchedules).toHaveBeenCalledWith({ page: 1, pageSize: 20 }, expect.any(AbortSignal));
    expect(mockedListRules).toHaveBeenCalledWith(expect.any(AbortSignal));
    expect(
      screen.getByTestId('personal-automation-schedules-total').textContent,
    ).toContain('2');
  });

  it('点击立即运行调用 API、成功后刷新并出现成功提示', async () => {
    const updatedNext = '2026-12-26T02:30:00.000Z';
    mockedListSchedules
      .mockResolvedValueOnce(pageOf([schedule()]))
      .mockResolvedValueOnce(pageOf([schedule({ nextRunAt: updatedNext })]));
    mockedRunSchedule.mockResolvedValue({
      schedule: schedule({ nextRunAt: updatedNext, lastStatus: 'ok' }),
      status: 'ok',
      lastError: null,
      matched: 1,
    });
    const successSpy = vi.spyOn(message, 'success').mockImplementation(() => undefined as never);

    renderPage();
    const button = await screen.findByTestId('schedule-run-now-sched-1');
    fireEvent.click(button);

    await waitFor(() => {
      expect(mockedRunSchedule).toHaveBeenCalledWith('sched-1');
    });
    await waitFor(() => {
      expect(successSpy).toHaveBeenCalledWith(
        personalAutomationSchedulesZh['personalAutomationSchedules.runSuccess'],
      );
    });
    await waitFor(() => {
      expect(mockedListSchedules).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText(formatDateTime(updatedNext))).toBeTruthy();
  });

  it('空态展示 Empty 与 i18n 空态文案', async () => {
    mockedListSchedules.mockResolvedValue(pageOf([], { total: 0 }));

    renderPage();

    expect(
      await screen.findByText(personalAutomationSchedulesZh['personalAutomationSchedules.empty']),
    ).toBeTruthy();
    expect(screen.getByTestId('personal-automation-schedules-table')).toBeTruthy();
    expect(screen.queryByTestId('state-error')).toBeNull();
    expect(screen.queryByTestId('schedule-run-now-sched-1')).toBeNull();
  });

  it('加载失败展示 StateError，点击重试后恢复列表', async () => {
    mockedListSchedules
      .mockRejectedValueOnce(new Error('schedule service unavailable'))
      .mockResolvedValueOnce(pageOf([schedule()]));

    renderPage();

    const errorBlock = await screen.findByTestId('state-error');
    expect(errorBlock.textContent).toContain('schedule service unavailable');
    expect(
      screen.getByText(personalAutomationSchedulesZh['personalAutomationSchedules.loadFailed']),
    ).toBeTruthy();
    expect(screen.queryByTestId('personal-automation-schedules-table')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /重\s*试|Retry/ }));

    expect(await screen.findByText('晨间巡检通知')).toBeTruthy();
    expect(screen.queryByTestId('state-error')).toBeNull();
    expect(mockedListSchedules).toHaveBeenCalledTimes(2);
  });
});
