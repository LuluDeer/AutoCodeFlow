/**
 * URL-SYNC-02（审计 P2，2026-10-17）：ExecutionsPage 的**外部深链**。
 *
 * 缺陷现场（URL-SYNC-01 的单向同步）：
 *   · state 的初始值读 URL；
 *   · 之后由一个回写 effect 单向覆盖 URL。
 * 于是组件**已挂载**时从外部改 URL（通知铃铛「查看失败」链到
 * `/executions?status=failed`、Dashboard「全部失败」、浏览器前进/后退）：
 * searchParams 变了但 state 不变，紧接着回写 effect 又把 URL 覆盖回旧 state。
 * 净效果 = 深链完全失效：地址栏闪过 `?status=failed` 随即被抹掉，列表仍显示
 * 全量数据。用户以为链接坏了。
 *
 * 本 spec 用**真实路由导航**（MemoryRouter + 一个外部按钮 push 新 URL）复现
 * 这个场景——这正是单元测试最容易漏掉的形态：同组件内点按钮改 state 一直
 * 是好的，只有外部导航才暴露。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useNavigate, useSearchParams } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ExecutionsPage from '../pages/ExecutionsPage';
import { tasksApi } from '../api/tasks';
import type { TaskExecution } from '../api/tasks';

vi.mock('../api/tasks', () => ({
  tasksApi: {
    allExecutions: vi.fn(),
    killExecution: vi.fn(),
  },
}));
const mockedTasks = vi.mocked(tasksApi, true);

// jsdom 缺失 antd 依赖的浏览器 API（既有先例 shim）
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

const pageFixture = (items: TaskExecution[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});


/**
 * 外部导航触发器：模拟通知铃铛/Dashboard 的链接。
 * 与页面同级渲染（不在页面内部），点击即 push 一个新 URL——这正是
 * 「组件已挂载时 URL 变化」的现场。
 */
function ExternalNav() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  return (
    <>
      <button type="button" onClick={() => navigate('/executions?status=failed')}>
        goto-failed-deeplink
      </button>
      <output data-testid="exec-query">{params.toString()}</output>
    </>
  );
}

function renderPage(initialUrl = '/executions') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialUrl]}>
        <ExternalNav />
        <Routes>
          <Route path="/executions" element={<ExecutionsPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** 取最后一次列表请求的参数（allExecutions 的唯一入参对象）。 */
const lastCall = () =>
  mockedTasks.allExecutions.mock.calls[
    mockedTasks.allExecutions.mock.calls.length - 1
  ]?.[0];

describe('ExecutionsPage 外部深链（URL-SYNC-02）', () => {
  beforeEach(() => {
    mockedTasks.allExecutions.mockReset();
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([]));
  });
  afterEach(() => cleanup());

  it('初始 URL 带 ?status=failed → 首屏即按 failed 请求（既有能力，回归护栏）', async () => {
    renderPage('/executions?status=failed');
    await waitFor(() => {
      expect(lastCall()?.status).toBe('failed');
    });
  });

  it('组件已挂载时外部导航到 ?status=failed → 列表按新筛选重取（修复前失效）', async () => {
    renderPage();
    await screen.findByText('暂无执行记录');
    // 首屏是无筛选请求
    expect(lastCall()?.status).toBeUndefined();

    fireEvent.click(screen.getByText('goto-failed-deeplink'));

    // 核心断言：外部导航必须驱动一次带 status=failed 的请求。
    // 修复前：state 不更新，URL 又被回写抹掉，这里永远看不到 failed。
    await waitFor(() => {
      expect(lastCall()?.status).toBe('failed');
    });
  });

  it('外部深链的筛选值会反映到 UI（状态选择器显示「失败」）', async () => {
    renderPage();
    await screen.findByText('暂无执行记录');
    fireEvent.click(screen.getByText('goto-failed-deeplink'));

    // antd Select 的选中项文本：外部导航生效后应显示「失败」而非「全部状态」
    await waitFor(() => {
      expect(
        document.body.textContent?.includes('全部状态'),
      ).toBe(false);
    });
  });

  it('外部深链不会被回写 effect 抹掉（地址栏保留 status=failed）', async () => {
    renderPage();
    await screen.findByText('暂无执行记录');
    fireEvent.click(screen.getByText('goto-failed-deeplink'));

    await waitFor(() => {
      expect(lastCall()?.status).toBe('failed');
    });
    // 回写是 replace 语义：若 state 没跟上，URL 会被清回裸 /executions，
    // 后续所有请求又会变回无筛选——这里再取一次仍应是 failed。
    await new Promise((r) => setTimeout(r, 50));
    expect(lastCall()?.status).toBe('failed');
  });

  it('Dashboard 失败卡深链 ?status=failed,timeout&from&to → 映射为 createdAt 范围（口径闭环）', async () => {
    const from = '2026-10-31T00:00:00.000Z';
    const to = '2026-11-30T00:00:00.000Z';
    renderPage(
      `/executions?status=failed%2Ctimeout&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    );
    await waitFor(() => {
      expect(lastCall()?.status).toBe('failed,timeout');
    });
    // 核心：Dashboard 传来的 from/to 必须还原到请求的 startTime/endTime，
    // 否则卡片「近 30 天失败 N」与列表全量 M 仍然对不上。
    await waitFor(() => {
      expect(lastCall()?.startTime).toBe(from);
      expect(lastCall()?.endTime).toBe(to);
    });
  });

  it('清除 Dashboard 时间范围后，刷新链接不会再带回旧日期；非筛选参数原样保留', async () => {
    renderPage('/executions?from=2026-11-01&to=2026-11-30&source=dashboard');
    const query = () => new URLSearchParams(screen.getByTestId('exec-query').textContent ?? '');
    await waitFor(() => expect(query().get('startTime')).toBeTruthy());
    expect(query().get('endTime')).toBeTruthy();
    expect(query().has('from')).toBe(false);
    expect(query().has('to')).toBe(false);
    fireEvent.click(screen.getAllByText('清除筛选')[0]);
    await waitFor(() => expect(query().toString()).toBe('source=dashboard'));
    await waitFor(() => expect(lastCall()?.startTime).toBeUndefined());
    expect(lastCall()?.endTime).toBeUndefined();
  });

  it('已挂载的带日期列表导航至仅按状态筛选的深链，不继承原时间范围', async () => {
    renderPage('/executions?startTime=2026-11-01&endTime=2026-11-30');
    await waitFor(() => expect(lastCall()?.startTime).toBeTruthy());
    fireEvent.click(screen.getByText('goto-failed-deeplink'));
    await waitFor(() => expect(lastCall()?.status).toBe('failed'));
    expect(lastCall()?.startTime).toBeUndefined();
    expect(lastCall()?.endTime).toBeUndefined();
  });

  it('?page=99999 → 首帧请求 page=10000，全程不发 >10000 的请求', async () => {
    renderPage('/executions?page=99999');
    await waitFor(() => {
      expect(mockedTasks.allExecutions.mock.calls.length).toBeGreaterThan(0);
      expect(lastCall()?.page).toBe(10000);
    });
    const calls = mockedTasks.allExecutions.mock.calls;
    expect(calls.every(([params]) => ((params as { page?: number })?.page ?? 1) <= 10000)).toBe(true);
  });

  it('?page=abc → 非法深链回落 1', async () => {
    renderPage('/executions?page=abc');
    await waitFor(() => {
      expect(mockedTasks.allExecutions.mock.calls.length).toBeGreaterThan(0);
      expect(lastCall()?.page).toBe(1);
    });
  });
});

/**
 * URL 枚举参数健壮性回归（前轮 audit-url-params-robustness 的同型残留）。
 *
 * 反证对象：AllExecutionsQueryDto.runtime 挂 @IsEnum(TaskRuntime)
 * （python/node/shell），畸形值必吃 400 让整页落错误态；triggerType 与 status
 * 虽是自由字符串，原型污染键/bogus 同样不该原样进请求。修复前
 * `searchParams.get('runtime') || undefined` 从 URL 取出后原样进 GET
 * `/tasks/executions/all`。断言落在**请求边界**（api.allExecutions 入参），
 * 不读源码文本：畸形值不进请求、合法值与后端枚举全值深链不回归。
 */
describe('ExecutionsPage URL 枚举参数白名单（反证）', () => {
  beforeEach(() => {
    mockedTasks.allExecutions.mockReset();
    mockedTasks.allExecutions.mockResolvedValue(pageFixture([]));
  });
  afterEach(() => cleanup());

  /** 首帧 + URL→state 二次同步发出的所有请求参数；逐条断言，避免只看最后一次漏掉首帧。 */
  const sentParams = () =>
    mockedTasks.allExecutions.mock.calls.map(
      ([params]) =>
        (params ?? {}) as { runtime?: string; triggerType?: string; status?: string },
    );

  /** 外部改 URL 的按钮：复现组件已挂载时被写入畸形枚举（URL→state 第二入口）。 */
  function UrlMutator() {
    const [, setSearchParams] = useSearchParams();
    return (
      <button
        type="button"
        data-testid="mutate-enum-url"
        onClick={() => setSearchParams({ runtime: '<script>', triggerType: 'evil', status: 'bogus' })}
      >
        mutate-enum
      </button>
    );
  }

  it('畸形值 + 原型污染键不进 GET /tasks/executions/all（不会触发后端 400）', async () => {
    renderPage('/executions?runtime=__proto__&triggerType=constructor&status=bogus');
    await waitFor(() => expect(mockedTasks.allExecutions).toHaveBeenCalled());
    await waitFor(() => {
      const params = sentParams();
      expect(params.length).toBeGreaterThan(0);
      expect(
        params.every(
          (p) => p.runtime === undefined && p.triggerType === undefined && p.status === undefined,
        ),
      ).toBe(true);
    });
  });

  it('合法深链原样透传，枚举语义不回归', async () => {
    renderPage('/executions?runtime=node&triggerType=cron&status=failed');
    await waitFor(() => {
      expect(
        sentParams().some(
          (p) => p.runtime === 'node' && p.triggerType === 'cron' && p.status === 'failed',
        ),
      ).toBe(true);
    });
  });

  it.each(['python', 'node', 'shell'])('runtime 后端枚举全值仍可深链：%s', async (runtime) => {
    renderPage(`/executions?runtime=${runtime}`);
    await waitFor(() => {
      expect(sentParams().some((p) => p.runtime === runtime)).toBe(true);
    });
  });

  it.each([
    'cron', 'fixed_rate', 'api', 'manual', // TaskTriggerType 枚举全值
    'misfire', 'dependency', 'rollback', 'webhook', 'agent', // 执行行实测值
  ])('triggerType 全值仍可深链：%s', async (triggerType) => {
    renderPage(`/executions?triggerType=${triggerType}`);
    await waitFor(() => {
      expect(sentParams().some((p) => p.triggerType === triggerType)).toBe(true);
    });
  });

  it.each([
    'pending', 'running', 'waiting', 'success', 'failed', 'timeout', 'killed', 'cancelled',
  ])('status 后端枚举全值仍可深链：%s', async (status) => {
    renderPage(`/executions?status=${status}`);
    await waitFor(() => {
      expect(sentParams().some((p) => p.status === status)).toBe(true);
    });
  });

  it('URL→state 二次同步也归一：外部改 URL 成畸形值不会让请求带坏枚举', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/executions']}>
          <Routes>
            <Route path="/executions" element={<><UrlMutator /><ExecutionsPage /></>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(mockedTasks.allExecutions).toHaveBeenCalled());
    act(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="mutate-enum-url"]')!.click();
    });
    await waitFor(() => {
      const params = sentParams();
      expect(params.length).toBeGreaterThan(0);
      expect(
        params.every(
          (p) => p.runtime === undefined && p.triggerType === undefined && p.status === undefined,
        ),
      ).toBe(true);
    });
  });
});
