/**
 * W3-5 · 值班与告警路由页面回归。
 *
 * 替身层级：mock `../pages/oncall/api` —— 只证明页面装配、表单提交参数、
 * 告警触发、ack 调用口径与列表读请求交错；不证明真实 HTTP / 后端契约（后端面已由真 PG spec 覆盖）。
 *
 * 覆盖：
 * ① 值班表 / 规则 / 当前值班渲染；
 * ② 规则表单提交参数：名称、渠道多选落进 createRule body；
 * ③ 手动触发告警：routeAlert 入参 title/source/severity；结果行 ack 按钮调 ackAlert。
 * ④ 不同规则的写操作完成后，只有当前列表读取可以更新表格、错误和加载态。
 */
import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import i18n from '../i18n';
import oncallZh from '../locales/groups/oncall.zh';
import OncallPage from '../pages/oncall/OncallPage';
import { RulesTab } from '../pages/oncall/RulesTab';
import {
  listSchedules,
  listRules,
  getCurrent,
  listOverrides,
  createRule,
  updateRule,
  listAlertLogs,
  routeAlert,
  ackAlert,
} from '../pages/oncall/api';
import { usersApi } from '../api/users';
import type { AlertRouteRule } from '../pages/oncall/types';
import { message } from '../utils/toast';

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
  listAlertLogs: vi.fn(),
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
  updateRule,
  listAlertLogs,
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
  api.listRules.mockReset().mockResolvedValue([rule]);
  api.updateRule.mockReset();
  api.listAlertLogs.mockReset().mockResolvedValue([]);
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
    api.ackAlert.mockResolvedValue({ ...log, status: 'acknowledged', ackedAt: log.createdAt });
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

const otherRule = { ...rule, id: 'rule-2', name: '数据库告警规则' };
const disabledRule = { ...rule, enabled: false };
const disabledOtherRule = { ...otherRule, enabled: false };
const oldSnapshot = [disabledRule, otherRule];
const currentSnapshot = [disabledRule, disabledOtherRule];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function ruleSwitch(name: string) {
  return within(screen.getByRole('row', { name: new RegExp(name) })).getByRole<HTMLButtonElement>('switch');
}

function checkedRule(name: string) {
  return ruleSwitch(name).getAttribute('aria-checked');
}

function busyRulesTable(panel: HTMLElement) {
  return panel.querySelector('.ant-spin[aria-busy="true"]');
}

const acknowledgedLog = {
  ...log,
  id: 'log-ack',
  title: '复核记录：ACK 读取夹具',
  status: 'acknowledged' as const,
  ackedAt: '2026-12-24T08:05:00.000Z',
};

const escalatedLog = {
  ...log,
  id: 'log-escalated',
  title: '已升级告警',
  status: 'escalated' as const,
};

describe('告警处理状态筛选读取归属', () => {
  it('状态切换 pending 时不继续显示上一条件的日志行', async () => {
    const pending = deferred<typeof acknowledgedLog[]>();
    api.listAlertLogs
      .mockResolvedValueOnce([log])
      .mockReturnValueOnce(pending.promise);

    renderPage();
    fireEvent.click(await screen.findByRole('tab', { name: /告警处理/ }));
    await screen.findByText(log.title);

    const filter = screen.getByTestId('oncall-alert-status-filter');
    await clickOption(filter, '已确认');
    await waitFor(() => expect(api.listAlertLogs).toHaveBeenCalledTimes(2));

    const oldRowVisibleWhilePending = screen.queryByText(log.title) !== null;
    const refreshLoadingWhilePending = screen
      .getByTestId('oncall-alert-logs-refresh')
      .className.includes('ant-btn-loading');

    await act(async () => pending.resolve([acknowledgedLog]));
    expect(await screen.findByText(acknowledgedLog.title)).toBeTruthy();
    expect(oldRowVisibleWhilePending).toBe(false);
    expect(refreshLoadingWhilePending).toBe(true);
  });

  it('较旧成功响应不能回退最新状态筛选结果', async () => {
    const oldRead = deferred<typeof acknowledgedLog[]>();
    const latestRead = deferred<typeof escalatedLog[]>();
    api.listAlertLogs
      .mockResolvedValueOnce([log])
      .mockReturnValueOnce(oldRead.promise)
      .mockReturnValueOnce(latestRead.promise);

    renderPage();
    fireEvent.click(await screen.findByRole('tab', { name: /告警处理/ }));
    await screen.findByText(log.title);
    const filter = screen.getByTestId('oncall-alert-status-filter');

    await clickOption(filter, '已确认');
    await waitFor(() => expect(api.listAlertLogs).toHaveBeenCalledTimes(2));
    expect(api.listAlertLogs.mock.calls[1]).toEqual([
      { status: 'acknowledged', limit: 100 },
    ]);
    await clickOption(filter, '已升级');
    await waitFor(() => expect(api.listAlertLogs).toHaveBeenCalledTimes(3));
    expect(api.listAlertLogs.mock.calls[2]).toEqual([
      { status: 'escalated', limit: 100 },
    ]);

    await act(async () => {
      latestRead.resolve([escalatedLog]);
      await Promise.resolve();
    });
    const latestRowVisibleBeforeOld = screen.queryByText(escalatedLog.title) !== null;
    await act(async () => {
      oldRead.resolve([acknowledgedLog]);
      await Promise.resolve();
    });

    expect(latestRowVisibleBeforeOld).toBe(true);
    expect(screen.queryByText(escalatedLog.title)).not.toBeNull();
    expect(screen.queryByText(acknowledgedLog.title)).toBeNull();
  });

  it('迟到旧错误不清掉当前 loading；最新失败 toast 后同条件刷新可恢复', async () => {
    const oldRead = deferred<typeof acknowledgedLog[]>();
    const latestRead = deferred<typeof escalatedLog[]>();
    const recoveryRead = deferred<typeof escalatedLog[]>();
    api.listAlertLogs
      .mockResolvedValueOnce([log])
      .mockReturnValueOnce(oldRead.promise)
      .mockReturnValueOnce(latestRead.promise)
      .mockReturnValueOnce(recoveryRead.promise);
    const toastSpy = vi.spyOn(message, 'error').mockImplementation(() => undefined as never);

    renderPage();
    fireEvent.click(await screen.findByRole('tab', { name: /告警处理/ }));
    await screen.findByText(log.title);
    const filter = screen.getByTestId('oncall-alert-status-filter');
    await clickOption(filter, '已确认');
    await waitFor(() => expect(api.listAlertLogs).toHaveBeenCalledTimes(2));
    expect(api.listAlertLogs.mock.calls[1]).toEqual([
      { status: 'acknowledged', limit: 100 },
    ]);
    await clickOption(filter, '已升级');
    await waitFor(() => expect(api.listAlertLogs).toHaveBeenCalledTimes(3));
    expect(api.listAlertLogs.mock.calls[2]).toEqual([
      { status: 'escalated', limit: 100 },
    ]);

    await act(async () => {
      oldRead.reject(new Error('迟到旧错误'));
      await Promise.resolve();
    });
    const loadingAfterOldError = screen
      .getByTestId('oncall-alert-logs-refresh')
      .className.includes('ant-btn-loading');
    const toastAfterOldError = toastSpy.mock.calls.length;

    await act(async () => {
      latestRead.reject({ __status: 403, message: '最新读取失败' });
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.getByTestId('oncall-alert-logs-refresh').className).not.toContain(
        'ant-btn-loading',
      ),
    );
    expect(toastSpy).toHaveBeenCalledTimes(1);
    expect(toastSpy.mock.calls[0]?.[0]).toContain('最新读取失败');

    fireEvent.click(screen.getByTestId('oncall-alert-logs-refresh'));
    await waitFor(() => expect(api.listAlertLogs).toHaveBeenCalledTimes(4));
    expect(api.listAlertLogs.mock.calls[3]).toEqual([
      { status: 'escalated', limit: 100 },
    ]);
    await act(async () => recoveryRead.resolve([escalatedLog]));
    expect(await screen.findByText(escalatedLog.title)).toBeTruthy();
    expect(loadingAfterOldError).toBe(true);
    expect(toastAfterOldError).toBe(0);
    toastSpy.mockRestore();
  });

  it('清空状态筛选发送 all GET，迟到旧筛选响应不能覆盖全表', async () => {
    const filteredRead = deferred<typeof acknowledgedLog[]>();
    const allRead = deferred<Array<typeof log | typeof acknowledgedLog>>();
    api.listAlertLogs
      .mockResolvedValueOnce([log, acknowledgedLog])
      .mockReturnValueOnce(filteredRead.promise)
      .mockReturnValueOnce(allRead.promise);

    renderPage();
    fireEvent.click(await screen.findByRole('tab', { name: /告警处理/ }));
    await screen.findByText(log.title);
    expect(api.listAlertLogs.mock.calls[0]).toEqual([
      { status: undefined, limit: 100 },
    ]);
    const filter = screen.getByTestId('oncall-alert-status-filter');
    await clickOption(filter, '已确认');
    await waitFor(() => expect(api.listAlertLogs).toHaveBeenCalledTimes(2));
    fireEvent.click(filter.querySelector('.ant-select-clear') as HTMLElement);
    await waitFor(() => expect(api.listAlertLogs).toHaveBeenCalledTimes(3));
    expect(api.listAlertLogs.mock.calls[2]).toEqual([
      { status: undefined, limit: 100 },
    ]);

    await act(async () => {
      allRead.resolve([log, acknowledgedLog]);
      await Promise.resolve();
    });
    await act(async () => {
      filteredRead.resolve([acknowledgedLog]);
      await Promise.resolve();
    });
    expect(screen.queryByText(log.title)).not.toBeNull();
    expect(screen.queryByText(acknowledgedLog.title)).not.toBeNull();
  });
});

async function startOverlappingRuleReads() {
  const firstWrite = deferred<AlertRouteRule>();
  const secondWrite = deferred<AlertRouteRule>();
  const older = deferred<AlertRouteRule[]>();
  const latest = deferred<AlertRouteRule[]>();
  api.updateRule.mockReturnValueOnce(firstWrite.promise).mockReturnValueOnce(secondWrite.promise);
  api.listRules
    .mockResolvedValueOnce([rule, otherRule])
    .mockReturnValueOnce(older.promise)
    .mockReturnValueOnce(latest.promise);

  renderPage();
  fireEvent.click(await screen.findByRole('tab', { name: /告警路由/ }));
  await screen.findByText(otherRule.name);
  const panel = screen.getByRole('tabpanel', { name: /告警路由/ });

  // 两次用户点击都发生在写请求仍挂起、表格尚未开始重新加载的时候。
  for (const target of [rule, otherRule]) {
    expect(busyRulesTable(panel)).toBeNull();
    const toggle = ruleSwitch(target.name);
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);
  }
  expect(api.updateRule.mock.calls).toEqual([
    [rule.id, { enabled: false }],
    [otherRule.id, { enabled: false }],
  ]);
  expect(api.listRules).toHaveBeenCalledTimes(1);

  await act(async () => firstWrite.resolve(disabledRule));
  expect(api.listRules).toHaveBeenCalledTimes(2);
  await act(async () => secondWrite.resolve(disabledOtherRule));
  expect(api.listRules).toHaveBeenCalledTimes(3);
  await waitFor(() => expect(busyRulesTable(panel)).not.toBeNull());
  return { panel, older, latest };
}

describe('告警路由列表读取归属', () => {
  it('较旧成功响应不能回退已显示的规则状态', async () => {
    const { older, latest } = await startOverlappingRuleReads();
    await act(async () => latest.resolve(currentSnapshot));
    expect(checkedRule(otherRule.name)).toBe('false');
    await act(async () => older.resolve(oldSnapshot));
    expect(checkedRule(rule.name)).toBe('false');
    expect(checkedRule(otherRule.name)).toBe('false');
  });

  it('较旧失败响应不能用 StateError 盖住成功的新列表', async () => {
    const { panel, older, latest } = await startOverlappingRuleReads();
    await act(async () => latest.resolve(currentSnapshot));
    expect(checkedRule(otherRule.name)).toBe('false');
    await act(async () => older.reject(new Error('旧列表读取失败')));
    expect(within(panel).queryByRole('alert')).toBeNull();
    expect(checkedRule(otherRule.name)).toBe('false');
  });

  it('较旧请求结束时不能清除仍挂起的新请求的加载态', async () => {
    const { panel, older, latest } = await startOverlappingRuleReads();
    await act(async () => older.resolve(oldSnapshot));
    expect(busyRulesTable(panel)).not.toBeNull();
    expect(checkedRule(rule.name)).toBe('true');
    await act(async () => latest.resolve(currentSnapshot));
    await waitFor(() => expect(busyRulesTable(panel)).toBeNull());
    expect(checkedRule(otherRule.name)).toBe('false');
  });

  it('当前权限错误仍显示并可重试，重试结果不会被旧请求回退', async () => {
    const { panel, older, latest } = await startOverlappingRuleReads();
    const retry = deferred<AlertRouteRule[]>();
    api.listRules.mockReturnValueOnce(retry.promise);
    const permissionMessage = '没有权限读取告警路由规则';
    // 模拟 client 归一化后的错误形态，不经过真实 HTTP 拦截器。
    await act(async () => latest.reject({ __status: 403, message: permissionMessage }));
    const alert = within(panel).getByRole('alert');
    expect(alert.textContent).toContain(permissionMessage);
    const retryButton = within(alert).getByRole<HTMLButtonElement>('button', { name: /重试/ });
    expect(retryButton.disabled).toBe(false);
    fireEvent.click(retryButton);
    expect(api.listRules).toHaveBeenCalledTimes(4);
    expect(within(panel).queryByRole('alert')).toBeNull();
    await act(async () => retry.resolve(currentSnapshot));
    expect(checkedRule(otherRule.name)).toBe('false');
    await act(async () => older.resolve(oldSnapshot));
    expect(checkedRule(otherRule.name)).toBe('false');
  });

  it('StrictMode 第二次 effect 加载正常，第一次加载的迟到失败不再显示', async () => {
    const first = deferred<AlertRouteRule[]>();
    const second = deferred<AlertRouteRule[]>();
    api.listRules.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { container } = render(<StrictMode><RulesTab /></StrictMode>);
    expect(api.listRules).toHaveBeenCalledTimes(2);
    await act(async () => second.resolve(currentSnapshot));
    expect(checkedRule(otherRule.name)).toBe('false');
    await act(async () => first.reject(new Error('已清理的 effect 请求失败')));
    expect(within(container).queryByRole('alert')).toBeNull();
    expect(checkedRule(otherRule.name)).toBe('false');
  });
});

const scheduleB = {
  ...schedule,
  id: 'sch-2',
  name: '值班表 B',
};

const overrideA = {
  id: 'ovr-a',
  scheduleId: schedule.id,
  userId: 7,
  startsAt: '2026-12-29T00:00:00.000Z',
  endsAt: '2026-12-30T00:00:00.000Z',
  reason: 'A-only override',
};

const overrideB = {
  ...overrideA,
  id: 'ovr-b',
  scheduleId: scheduleB.id,
  reason: 'B-only override',
};

async function chooseSchedule(label: string) {
  const select = document.querySelector('.ant-select');
  if (!select) throw new Error('schedule select not found');
  fireEvent.mouseDown(select);
  await waitFor(() => {
    if (document.querySelectorAll('.ant-select-item-option').length === 0) {
      throw new Error('schedule dropdown not open');
    }
  });
  const option = [...document.querySelectorAll<HTMLElement>('.ant-select-item-option')].find(
    (entry) => entry.textContent?.trim() === label,
  );
  if (!option) throw new Error(`schedule option ${label} not found`);
  fireEvent.click(option);
}

describe('值班表覆盖窗口选择归属（formal old-red）', () => {
  it('切换到 B pending 时不应继续显示 A 的覆盖行', async () => {
    const first = deferred<typeof overrideA[]>();
    const second = deferred<typeof overrideB[]>();
    api.listSchedules.mockResolvedValue([schedule, scheduleB]);
    api.listOverrides.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    renderPage();
    await screen.findByText(scheduleB.name);
    await act(async () => first.resolve([overrideA]));
    await screen.findByText(overrideA.reason);

    await chooseSchedule(scheduleB.name);
    expect(api.listOverrides.mock.calls).toEqual([[schedule.id], [scheduleB.id]]);
    expect(screen.queryByText(overrideA.reason)).toBeNull();
  });

  it('A→B 冷切换的迟到 A 响应不能覆盖 B', async () => {
    const first = deferred<typeof overrideA[]>();
    const second = deferred<typeof overrideB[]>();
    api.listSchedules.mockResolvedValue([schedule, scheduleB]);
    api.listOverrides.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    renderPage();
    await screen.findByText(scheduleB.name);
    await chooseSchedule(scheduleB.name);
    expect(api.listOverrides.mock.calls).toEqual([[schedule.id], [scheduleB.id]]);

    await act(async () => second.resolve([overrideB]));
    await screen.findByText(overrideB.reason);
    // B is visible before the older A request is allowed to finish.
    await act(async () => first.resolve([overrideA]));
    expect(screen.getByText(overrideB.reason)).toBeTruthy();
    expect(screen.queryByText(overrideA.reason)).toBeNull();
  });

  it('清空 Select 会清掉覆盖行且不再发起 GET', async () => {
    api.listSchedules.mockResolvedValue([schedule, scheduleB]);
    const pending = deferred<typeof overrideA[]>();
    api.listOverrides.mockReturnValueOnce(pending.promise);

    renderPage();
    await screen.findByText(scheduleB.name);
    await waitFor(() => expect(api.listOverrides.mock.calls).toHaveLength(1));
    const select = document.querySelector('.ant-select');
    if (!select) throw new Error('schedule select not found');
    const clear = select.querySelector<HTMLElement>('.ant-select-clear');
    if (!clear) throw new Error('schedule select clear button not found');
    const callsBeforeClear = api.listOverrides.mock.calls.length;
    fireEvent.click(clear);
    await act(async () => pending.resolve([overrideA]));
    await waitFor(() => expect(screen.queryByText(overrideA.reason)).toBeNull());
    expect(api.listOverrides.mock.calls).toHaveLength(callsBeforeClear);
  });

  it('当前 B 403 不应显示旧 A 行，只走一次原始 toast 且无重试态', async () => {
    const failure = deferred<typeof overrideB[]>();
    api.listSchedules.mockResolvedValue([schedule, scheduleB]);
    api.listOverrides.mockResolvedValueOnce([overrideA]).mockReturnValueOnce(failure.promise);
    const toastSpy = vi.spyOn(message, 'error').mockImplementation(() => undefined as never);

    renderPage();
    await screen.findByText(overrideA.reason);
    await waitFor(() => expect(api.listOverrides.mock.calls).toHaveLength(1));
    await chooseSchedule(scheduleB.name);
    await act(async () => failure.reject({ __status: 403, message: '没有权限读取 B 覆盖窗口' }));

    expect(screen.queryByText(overrideA.reason)).toBeNull();
    expect(screen.queryByTestId('state-error')).toBeNull();
    expect(toastSpy).toHaveBeenCalledTimes(1);
    expect(toastSpy.mock.calls[0]?.[0]).toContain('没有权限读取 B 覆盖窗口');
    toastSpy.mockRestore();
  });

  it('迟到 A 失败不会盖住已显示的 B 行且不应重复 toast', async () => {
    const first = deferred<typeof overrideA[]>();
    const second = deferred<typeof overrideB[]>();
    api.listSchedules.mockResolvedValue([schedule, scheduleB]);
    api.listOverrides.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const toastSpy = vi.spyOn(message, 'error').mockImplementation(() => undefined as never);

    renderPage();
    await screen.findByText(scheduleB.name);
    await waitFor(() => expect(api.listOverrides.mock.calls).toHaveLength(1));
    await chooseSchedule(scheduleB.name);
    await act(async () => second.resolve([overrideB]));
    await screen.findByText(overrideB.reason);
    await act(async () => first.reject(new Error('迟到 A 失败')));

    expect(screen.getByText(overrideB.reason)).toBeTruthy();
    expect(toastSpy).not.toHaveBeenCalled();
    toastSpy.mockRestore();
  });

  it('A→B→A 应由最新 A 拥有：旧 A 与 B 迟到均不得覆盖', async () => {
    const firstA = deferred<typeof overrideA[]>();
    const b = deferred<typeof overrideB[]>();
    const secondA = deferred<typeof overrideA[]>();
    const secondAResult = { ...overrideA, id: 'ovr-a-2', reason: 'A-second-read' };
    api.listSchedules.mockResolvedValue([schedule, scheduleB]);
    api.listOverrides
      .mockReturnValueOnce(firstA.promise)
      .mockReturnValueOnce(b.promise)
      .mockReturnValueOnce(secondA.promise);

    renderPage();
    await screen.findByText(scheduleB.name);
    await waitFor(() => expect(api.listOverrides.mock.calls).toHaveLength(1));
    await chooseSchedule(scheduleB.name);
    await chooseSchedule(schedule.name);
    expect(api.listOverrides.mock.calls).toEqual([[schedule.id], [scheduleB.id], [schedule.id]]);

    await act(async () => secondA.resolve([secondAResult]));
    await screen.findByText(secondAResult.reason);
    await act(async () => firstA.resolve([overrideA]));
    await act(async () => b.resolve([overrideB]));
    expect(screen.getByText(secondAResult.reason)).toBeTruthy();
    expect(screen.queryByText(overrideA.reason)).toBeNull();
    expect(screen.queryByText(overrideB.reason)).toBeNull();
  });
});
