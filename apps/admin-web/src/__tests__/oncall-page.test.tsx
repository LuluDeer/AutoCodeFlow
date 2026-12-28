/**
 * W3-5 · 值班与告警路由页面回归。
 *
 * 替身层级：mock `../pages/oncall/api` —— 只证明页面装配、表单提交参数、
 * 告警触发与 ack 调用口径；不证明真实 HTTP / 后端契约（后端面已由真 PG spec 覆盖）。
 *
 * 覆盖：
 * ① 值班表 / 规则 / 当前值班渲染；
 * ② 规则表单提交参数：名称、渠道多选落进 createRule body；
 * ③ 手动触发告警：routeAlert 入参 title/source/severity；结果行 ack 按钮调 ackAlert。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import i18n from '../i18n';
import oncallZh from '../locales/groups/oncall.zh';
import OncallPage from '../pages/oncall/OncallPage';
import {
  listSchedules,
  listRules,
  getCurrent,
  listOverrides,
  createRule,
  routeAlert,
  ackAlert,
} from '../pages/oncall/api';
import { usersApi } from '../api/users';
import type { AlertRouteRule } from '../pages/oncall/types';

vi.mock('../pages/oncall/api', () => ({
  listSchedules: vi.fn(),
  listRules: vi.fn(),
  getCurrent: vi.fn(),
  listOverrides: vi.fn(),
  createSchedule: vi.fn(),
  updateSchedule: vi.fn(),
  deleteSchedule: vi.fn(),
  createOverride: vi.fn(),
  createRule: vi.fn(),
  updateRule: vi.fn(),
  deleteRule: vi.fn(),
  routeAlert: vi.fn(),
  ackAlert: vi.fn(),
}));

vi.mock('../api/users', () => ({
  usersApi: { listAll: vi.fn() },
}));

const api = vi.mocked({
  listSchedules,
  listRules,
  getCurrent,
  listOverrides,
  createRule,
  routeAlert,
  ackAlert,
});

// jsdom 缺失 antd Table / Select 依赖的浏览器 API（既有页面测试先例）。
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

const schedule = {
  id: 'sch-1',
  name: '值班表 A',
  timezone: 'Asia/Shanghai',
  rotationPeriod: 'daily' as const,
  anchorAt: '2026-01-01T00:00:00.000Z',
  enabled: true,
  members: [{ id: 'm-1', scheduleId: 'sch-1', userId: 7, position: 0 }],
  overrides: [],
  createdAt: '2026-12-24T08:00:00.000Z',
  updatedAt: '2026-12-24T08:00:00.000Z',
};

const rule: AlertRouteRule = {
  id: 'rule-1',
  name: 'critical 告警规则',
  minSeverity: 'critical',
  keywords: [],
  sourcePrefixes: ['api-'],
  channels: ['dingtalk', 'inbox'],
  escalateAfterMinutes: 30,
  cooldownMinutes: 15,
  priority: 1,
  escalateToUserId: null,
  scheduleId: null,
  enabled: true,
  createdAt: '2026-12-24T08:00:00.000Z',
  updatedAt: '2026-12-24T08:00:00.000Z',
};

const log = {
  id: 'log-1',
  fingerprint: 'fp-1',
  ruleId: 'rule-1',
  ruleName: 'critical 告警规则',
  severity: 'warning' as const,
  source: 'worker-1',
  title: '磁盘满',
  oncallUserId: 7,
  delivery: {},
  status: 'routed' as const,
  dedupCount: 0,
  ackedAt: null,
  escalatedAt: null,
  createdAt: '2026-12-24T08:00:00.000Z',
};

function renderPage() {
  return render(<OncallPage />);
}

async function openRuleModal() {
  fireEvent.click(await screen.findByRole('button', { name: /新建规则/ }));
  await waitFor(() => {
    const modal = document.querySelector('.ant-modal');
    if (!modal) throw new Error('rule modal not found');
  });
  const modal = document.querySelector('.ant-modal');
  if (!modal) throw new Error('rule modal not found');
  return modal as HTMLElement;
}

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
async function clickOption(select: Element, label: string) {
  fireEvent.mouseDown(select);
  await waitFor(() => {
    const opts = [...document.querySelectorAll<HTMLElement>('.ant-select-item-option')];
    if (opts.length === 0) throw new Error('dropdown not open');
  });
  const opts = [...document.querySelectorAll<HTMLElement>('.ant-select-item-option')];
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
  i18n.addResourceBundle('zh', 'translation', oncallZh, true, true);
  act(() => {
    i18n.changeLanguage('zh');
  });
  api.listSchedules.mockResolvedValue([schedule]);
  api.listRules.mockResolvedValue([rule]);
  api.getCurrent.mockResolvedValue([
    { scheduleId: 'sch-1', name: '值班表 A', userId: 7, nextRotationAt: null, via: 'rotation' },
  ]);
  api.listOverrides.mockResolvedValue([]);
  vi.mocked(usersApi).listAll.mockResolvedValue([]);
});

afterEach(() => cleanup());

describe('W3-5 OncallPage', () => {
  it('值班表 / 规则 / 当前值班渲染', async () => {
    renderPage();
    expect((await screen.findAllByText('值班表 A')).length).toBeGreaterThanOrEqual(2);
    fireEvent.click(await screen.findByRole('tab', { name: /告警路由/ }));
    expect(await screen.findAllByText('critical 告警规则')).toHaveLength(1);
    await waitFor(() => expect(api.getCurrent).toHaveBeenCalled());
  });

  it('规则表单提交：名称与渠道多选落进 createRule body', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('tab', { name: /告警路由/ }));
    const modal = await openRuleModal();

    const nameInput = inputByLabel(modal, '规则名称');
    fireEvent.change(nameInput, { target: { value: '数据库告警' } });

    // 渠道多选：打开下拉后勾选「钉钉」。
    const channelSelect = modal.querySelectorAll('.ant-select')[1];
    await clickOption(channelSelect, '钉钉');

    clickModalOk(modal);
    await waitFor(() => expect(api.createRule).toHaveBeenCalledTimes(1));

    const body = api.createRule.mock.calls[0][0];
    expect(body.name).toBe('数据库告警');
    expect(body.channels).toContain('dingtalk');
    expect(body.minSeverity).toBe('info');
  });

  it('告警触发：routeAlert 入参正确；结果行 ack 调 ackAlert', async () => {
    api.routeAlert.mockResolvedValue({ log, deduped: false, routed: true });
    renderPage();

    fireEvent.click(await screen.findByRole('tab', { name: /告警处理/ }));

    const titleInput = await screen.findByPlaceholderText('告警标题');
    fireEvent.change(titleInput, { target: { value: 'CPU 过载' } });
    const sourceInput = screen.getByPlaceholderText('来源（可选）');
    fireEvent.change(sourceInput, { target: { value: 'worker-9' } });

    fireEvent.click(screen.getByRole('button', { name: /上报测试告警/ }));
    await waitFor(() => expect(api.routeAlert).toHaveBeenCalledTimes(1));
    expect(api.routeAlert.mock.calls[0][0]).toEqual({
      title: 'CPU 过载',
      source: 'worker-9',
      severity: 'warning',
    });

    const ackBtns = await screen.findAllByRole('button', { name: /确认告警/ });
    fireEvent.click(ackBtns[0]);
    await waitFor(() => expect(api.ackAlert).toHaveBeenCalledWith('log-1'));
  });
});
