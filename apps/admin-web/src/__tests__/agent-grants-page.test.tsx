/**
 * R310 · 全局免审授权盘点页（`AgentGrantsPage`）回归。
 *
 * 替身层级：mock `../api/agent` 的 `getAgentGrantInventory` —— 只证明页面装配、
 * 交互、URL 同步与三态渲染；不证明真实 HTTP / 后端契约（后端面 R309 已测）。
 *
 * 覆盖：
 * ① 首屏请求 `{page:1,pageSize:20}`，未传的过滤键不出现；四张汇总卡 + 两行数据；
 * ② 发起人输入 + Enter ⇒ 请求带 `username` 且 page 回 1；重置 ⇒ 清空过滤、回第 1 页，
 *    pageSize 保持；
 * ③ 翻页 / 改 pageSize ⇒ 请求参数正确且 URL 同步；非法深链数字回落默认；
 * ④ 错误态 → 点重试成功；旧数据不被当成成功态；
 * ⑤ `summary.unknown > 0` ⇒ warning 条出现；`usable:false` 行 ⇒「不可用」出现；
 * ⑥ 竞态：先发慢请求、后发快请求，最终渲染快请求的数据（慢响应不得覆盖）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, cleanup, waitFor, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useSearchParams } from 'react-router-dom';
import AgentGrantsPage from '../pages/AgentGrantsPage';
import {
  agentApi,
  type AgentGrantInventoryItem,
  type AgentGrantInventoryResponse,
} from '../api/agent';
import { message } from '../utils/toast';
import { setLanguage } from '../i18n';

vi.mock('../api/agent', () => ({
  agentApi: { getAgentGrantInventory: vi.fn(), downloadGrantInventoryCsv: vi.fn() },
}));

const api = vi.mocked(agentApi, true);

// jsdom 缺失 antd Table / Select 依赖的浏览器 API（既有页面测试先例）。
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
window.matchMedia = ((q: string) => ({
  matches: false, media: q, onchange: null,
  addListener: () => {}, removeListener: () => {},
  addEventListener: () => {}, removeEventListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const itemOf = (over: Partial<AgentGrantInventoryItem> = {}): AgentGrantInventoryItem => ({
  approvalKey: 'aprs-' + Math.random().toString(36).slice(2, 10),
  sessionId: 'sess-1111222233334444',
  sessionTitle: '官网部署会话',
  sessionCreatedBy: 'user:alice',
  toolName: 'bash',
  decidedBy: 'admin',
  decidedAt: '2026-12-10T08:00:00Z',
  expiresAt: '2026-12-11T08:00:00Z',
  createdAt: '2026-12-10T07:00:00Z',
  policyState: 'current',
  usable: true,
  ...over,
});

const responseOf = (
  items: AgentGrantInventoryItem[],
  summaryOver: Partial<AgentGrantInventoryResponse['summary']> = {},
  total: number = items.length,
): AgentGrantInventoryResponse => ({
  items,
  total,
  page: 1,
  pageSize: 20,
  summary: {
    total: items.length,
    current: 1,
    stale: 0,
    unknown: 0,
    expiringSoon: 0,
    ...summaryOver,
  },
});

/** URL 探针：断言 state → URL 回写（replace 历史）。 */
function UrlProbe() {
  const [params] = useSearchParams();
  return <div data-testid="url-probe">{params.toString()}</div>;
}

function renderPage(entry = '/agent-grants') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/agent-grants" element={<><UrlProbe /><AgentGrantsPage /></>} />
      </Routes>
    </MemoryRouter>,
  );
}

const sentParams = () => api.getAgentGrantInventory.mock.calls.map(([p]) => p ?? {});
const lastParam = () => sentParams()[sentParams().length - 1];

beforeEach(async () => {
  await setLanguage('zh');
  cleanup();
  vi.clearAllMocks();
});

afterEach(() => cleanup());

describe('R310 · AgentGrantsPage', () => {
  it('① 首屏请求 page=1/pageSize=20，过滤键不出现；汇总卡与两行数据渲染', async () => {
    api.getAgentGrantInventory.mockResolvedValue(
      responseOf([
        itemOf({ approvalKey: 'aprs-1', toolName: 'bash' }),
        itemOf({ approvalKey: 'aprs-2', toolName: 'git_push', sessionTitle: null, sessionCreatedBy: null }),
      ]),
    );
    renderPage();

    expect(await screen.findByText('bash')).toBeTruthy();
    expect(await screen.findByText('git_push')).toBeTruthy();

    const first = sentParams()[0];
    expect(first).toEqual({ page: 1, pageSize: 20 });
    expect(first).not.toHaveProperty('username');
    expect(first).not.toHaveProperty('toolName');

    // 四张汇总卡：标签 + 数值（total=2 / current=1 / stale=0 / expiringSoon=0）。
    const cardByLabel = (label: string) =>
      screen.getByText(label).closest('.cx-kpi') as HTMLElement;
    expect(within(cardByLabel('生效授权')).getByText('2')).toBeTruthy();
    expect(within(cardByLabel('策略一致')).getByText('1')).toBeTruthy();
    expect(within(cardByLabel('策略已失效')).getByText('0')).toBeTruthy();
    expect(within(cardByLabel('24h 内到期')).getByText('0')).toBeTruthy();

    // 策略状态 Tag：current → 一致（两行均为 current）。
    expect(screen.getAllByText('一致').length).toBeGreaterThanOrEqual(1);

    // 会话跳转走 react-router Link（渲染 <a>），href 直达审批 tab，不抢筛选 URL 状态。
    // accessible name 已带会话标题/短码，按前缀正则匹配。
    const viewLinks = screen.getAllByRole('link', { name: /查看会话/ });
    expect(viewLinks.length).toBeGreaterThanOrEqual(1);
    for (const link of viewLinks) {
      expect(link.getAttribute('href')).toContain('tab=approvals');
      expect(link.getAttribute('href')).toContain('session=');
    }
  });

  it('② 发起人输入 + Enter ⇒ 请求带 username、page 回 1；重置清过滤且 pageSize 保持', async () => {
    api.getAgentGrantInventory.mockResolvedValue(responseOf([itemOf()]));
    renderPage();
    await screen.findByText('bash');

    const usernameInput = screen.getByPlaceholderText('按发起人过滤，如 alice');
    fireEvent.change(usernameInput, { target: { value: 'alice' } });
    // 回车只走 form onSubmit 一条路径（Input 上不再挂 onPressEnter，无双触发）。
    fireEvent.keyDown(usernameInput, { key: 'Enter', code: 'Enter', keyCode: 13 });
    // jsdom 不实现浏览器隐式提交：Enter 在真实浏览器等价于提交该 form，这里补发 submit 事件。
    fireEvent.submit(document.querySelector('form')!);

    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(2));
    const last = lastParam();
    expect(last).toEqual({ page: 1, pageSize: 20, username: 'alice' });
    const probe = screen.getByTestId('url-probe').textContent ?? '';
    expect(probe).toContain('username=alice');

    // 重置：清空 username/toolName、回第 1 页，pageSize 不动。
    fireEvent.click(screen.getByRole('button', { name: /重\s*置/ }));
    await waitFor(() => {
      const last = lastParam();
      expect(last).toEqual({ page: 1, pageSize: 20 });
      expect(last).not.toHaveProperty('username');
      expect(last).not.toHaveProperty('toolName');
    });
  });

  it('③ 翻页与改 pageSize ⇒ 请求参数正确；深链非法数字回落默认值', async () => {
    api.getAgentGrantInventory.mockResolvedValue(responseOf([itemOf()], { total: 120 }, 120));
    renderPage('/agent-grants?page=2&pageSize=50');

    await waitFor(() => {
      const first = sentParams()[0];
      expect(first.page).toBe(2);
      expect(first.pageSize).toBe(50);
    });

    // 首屏请求已发出 ≠ 响应已回并完成渲染：必须先等数据行进 DOM，分页器才会挂载。
    // 否则在 mockResolvedValue 的微任务落地前 querySelector('.ant-pagination-next')
    // 会拿到 null（PR #240 CI admin-web-test shard 2/4 偶发：Cannot read properties of null）。
    expect(await screen.findByText('bash')).toBeTruthy();

    // 下一页 ⇒ page 3，pageSize 保持 50。
    fireEvent.click(document.querySelector('.ant-pagination-next')!.querySelector('button')!);
    await waitFor(() => {
      const last = lastParam();
      expect(last.page).toBe(3);
      expect(last.pageSize).toBe(50);
    });

    // 非法深链数字（NaN/0/负数/超上限）回落默认 1 / 20，不崩。
    cleanup();
    api.getAgentGrantInventory.mockClear();
    api.getAgentGrantInventory.mockResolvedValue(responseOf([itemOf()]));
    renderPage('/agent-grants?page=abc&pageSize=999');
    await waitFor(() => {
      const first = sentParams()[0];
      expect(first.page).toBe(1);
      expect(first.pageSize).toBe(20);
    });
  });

  it('④ 错误态 → 点重试成功；失败不把旧数据当成功态', async () => {
    api.getAgentGrantInventory
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(responseOf([itemOf({ toolName: 'bash' })]));
    renderPage();

    // 首拍失败：呈现错误标题 + 重试，不渲染行数据。
    expect(await screen.findByText('免审授权盘点失败')).toBeTruthy();
    expect(screen.queryByText('bash')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
    expect(await screen.findByText('bash')).toBeTruthy();
    expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(2);
  });

  it('⑤ unknown>0 ⇒ warning 条；usable:false 行 ⇒「不可用」', async () => {
    api.getAgentGrantInventory.mockResolvedValue(
      responseOf([
        itemOf({ approvalKey: 'aprs-u1', policyState: 'unknown', usable: null }),
        itemOf({ approvalKey: 'aprs-u2', policyState: 'stale', usable: false, toolName: 'docker_build' }),
      ], { unknown: 1, stale: 1, current: 0 }),
    );
    renderPage();

    expect(await screen.findByText('策略快照不可用，无法判定状态')).toBeTruthy();
    expect(await screen.findByText('docker_build')).toBeTruthy();
    expect(screen.getByText('不可用')).toBeTruthy();
    expect(screen.getByText('已失效')).toBeTruthy();
    expect(screen.getByText('未知')).toBeTruthy();
  });

  it('⑥ 竞态：慢先发、快后发，最终渲染快请求的数据', async () => {
    let resolveSlow!: (v: AgentGrantInventoryResponse) => void;
    const slowPromise = new Promise<AgentGrantInventoryResponse>((res) => { resolveSlow = res; });
    api.getAgentGrantInventory
      .mockReturnValueOnce(slowPromise as never)
      .mockResolvedValue(responseOf([itemOf({ approvalKey: 'aprs-fast', toolName: 'git_later' })]));

    renderPage();
    // 第二发：键入发起人并提交，触发新请求。
    const usernameInput = screen.getByPlaceholderText('按发起人过滤，如 alice');
    fireEvent.change(usernameInput, { target: { value: 'bob' } });
    fireEvent.keyDown(usernameInput, { key: 'Enter', code: 'Enter', keyCode: 13 });
    fireEvent.submit(document.querySelector('form')!);

    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(2));
    // 快请求先回来：渲染其行。
    expect(await screen.findByText('git_later')).toBeTruthy();

    // 慢请求随后 resolve，其旧数据不得覆盖快请求结果。
    resolveSlow(responseOf([itemOf({ approvalKey: 'aprs-slow', toolName: 'stale_tool' })]));
    await waitFor(() => {
      expect(screen.queryByText('stale_tool')).toBeNull();
      expect(screen.getByText('git_later')).toBeTruthy();
    });
  });

  it('⑦ 点「策略已失效」卡 ⇒ 请求带 policyState=stale 且 page=1；再点 ⇒ 不带该键回全部', async () => {
    api.getAgentGrantInventory.mockResolvedValue(
      responseOf([itemOf({ policyState: 'stale', usable: false, toolName: 'docker_build' })], { stale: 1, current: 0 }),
    );
    renderPage();
    await screen.findByText('docker_build');

    const staleCard = screen.getByRole('button', { name: /策\s*略\s*已\s*失\s*效/ });
    fireEvent.click(staleCard);
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(2));
    let last = lastParam();
    expect(last).toEqual({ page: 1, pageSize: 20, policyState: 'stale' });
    expect(staleCard.getAttribute('aria-pressed')).toBe('true');

    // 再点 = 取消：回到全部，请求不带 policyState。
    fireEvent.click(staleCard);
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(3));
    last = lastParam();
    expect(last).toEqual({ page: 1, pageSize: 20 });
    expect(last).not.toHaveProperty('policyState');
    expect(staleCard.getAttribute('aria-pressed')).toBe('false');
  });

  it('⑧ 深链 ?policyState=current ⇒ 首屏请求带 current，且该卡 aria-pressed=true', async () => {
    api.getAgentGrantInventory.mockResolvedValue(responseOf([itemOf()]));
    renderPage('/agent-grants?policyState=current');
    await waitFor(() => {
      expect(sentParams()[0].policyState).toBe('current');
    });
    const currentCard = screen.getByRole('button', { name: /策\s*略\s*一\s*致/ });
    expect(currentCard.getAttribute('aria-pressed')).toBe('true');
  });

  it('⑨ 深链 ?policyState=weird ⇒ 视为未筛选（请求不带该键，不留脏 state、不崩）', async () => {
    api.getAgentGrantInventory.mockResolvedValue(responseOf([itemOf()]));
    renderPage('/agent-grants?policyState=weird');
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(1));
    const first = sentParams()[0];
    expect(first).not.toHaveProperty('policyState');
    // 非法值被回写清出 URL，不反复改写抖动。
    const probe = screen.getByTestId('url-probe').textContent ?? '';
    expect(probe).not.toContain('policyState=weird');
  });

  it('⑩ 关闭筛选 Tag ⇒ 请求不带 policyState', async () => {
    api.getAgentGrantInventory.mockResolvedValue(
      responseOf([itemOf({ policyState: 'stale', toolName: 'docker_build' })]),
    );
    renderPage('/agent-grants?policyState=stale');
    await screen.findByText('docker_build');

    const tag = screen.getByText(/策\s*略\s*状态：已\s*失效/).closest('.ant-tag') as HTMLElement;
    const closeIcon = tag.querySelector('.ant-tag-close-icon') as HTMLElement;
    fireEvent.click(closeIcon);
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(2));
    expect(lastParam()).not.toHaveProperty('policyState');
  });

  it('⑪ 「生效授权」卡在有 state 时点击 ⇒ 清除 state 回到全部', async () => {
    api.getAgentGrantInventory.mockResolvedValue(
      responseOf([itemOf({ policyState: 'stale', toolName: 'docker_build' })]),
    );
    renderPage('/agent-grants?policyState=stale');
    await screen.findByText('docker_build');

    const totalCard = screen.getByRole('button', { name: /生\s*效\s*授\s*权/ });
    // 深链 stale 下「生效授权」未激活。
    expect(totalCard.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(totalCard);
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(2));
    expect(lastParam()).not.toHaveProperty('policyState');
    expect(totalCard.getAttribute('aria-pressed')).toBe('true');
  });

  it('⑫ 「24h 内到期」卡不可点（不是 button）', async () => {
    api.getAgentGrantInventory.mockResolvedValue(responseOf([itemOf()]));
    renderPage();
    await screen.findByText('bash');
    const expiringCard = screen.getByText(/24h\s*内\s*到\s*期/).closest('.cx-kpi') as HTMLElement;
    expect(expiringCard.tagName.toLowerCase()).not.toBe('button');
    expect(screen.queryByRole('button', { name: /24h\s*内\s*到\s*期/ })).toBeNull();
  });

  it('⑬ summary 不受 state 影响：点卡前后四卡 KPI 数字一致', async () => {
    const summary = { total: 3, current: 2, stale: 1, unknown: 0, expiringSoon: 1 };
    api.getAgentGrantInventory.mockResolvedValue(responseOf([itemOf()], summary, 3));
    renderPage();
    await screen.findByText('bash');

    const cardValue = (label: string) =>
      within(screen.getByText(label).closest('.cx-kpi') as HTMLElement)
        .getByText(/^\d+$/).textContent;
    const before = ['生效授权', '策略一致', '策略已失效', '24h 内到期'].map(cardValue);
    expect(before).toEqual(['3', '2', '1', '1']);

    fireEvent.click(screen.getByRole('button', { name: /策\s*略\s*已\s*失\s*效/ }));
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(2));
    const after = ['生效授权', '策略一致', '策略已失效', '24h 内到期'].map(cardValue);
    expect(after).toEqual(before);
  });

  it('⑭ 切换 state 时保留 username/toolName（请求仍含 username）', async () => {
    api.getAgentGrantInventory.mockResolvedValue(
      responseOf([itemOf({ sessionCreatedBy: 'user:alice', toolName: 'bash' })]),
    );
    renderPage();
    await screen.findByText('bash');

    const usernameInput = screen.getByPlaceholderText('按发起人过滤，如 alice');
    fireEvent.change(usernameInput, { target: { value: 'alice' } });
    fireEvent.keyDown(usernameInput, { key: 'Enter', code: 'Enter', keyCode: 13 });
    fireEvent.submit(document.querySelector('form')!);
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(2));
    expect(lastParam()).toEqual({ page: 1, pageSize: 20, username: 'alice' });

    // 再切策略态：username 保留，附带 policyState，page 回 1。
    fireEvent.click(screen.getByRole('button', { name: /策\s*略\s*已\s*失\s*效/ }));
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(3));
    const last = lastParam();
    expect(last.username).toBe('alice');
    expect(last.policyState).toBe('stale');
    expect(last.page).toBe(1);
  });

  it('⑮ 重置一并清策略态：点重置后请求不带 policyState/username/toolName，Tag 消失、生效授权卡激活', async () => {
    api.getAgentGrantInventory.mockResolvedValue(responseOf([itemOf()]));
    renderPage();
    await screen.findByText('bash');

    // 先进 stale 策略态。
    fireEvent.click(screen.getByRole('button', { name: /策\s*略\s*已\s*失\s*效/ }));
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(2));
    expect(lastParam().policyState).toBe('stale');

    // 点重置：清掉全部筛选，page 回 1，pageSize 不动。
    fireEvent.click(screen.getByRole('button', { name: /重\s*置/ }));
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(3));
    const resetLast = lastParam();
    expect(resetLast).toEqual({ page: 1, pageSize: 20 });
    expect(resetLast).not.toHaveProperty('policyState');
    expect(resetLast).not.toHaveProperty('username');
    expect(resetLast).not.toHaveProperty('toolName');

    // 策略态 Tag 消失；回到全部，「生效授权」卡激活。
    expect(screen.queryByText(/策\s*略\s*状态：已\s*失效/)).toBeNull();
    const totalCard = screen.getByRole('button', { name: /生\s*效\s*授\s*权/ });
    expect(totalCard.getAttribute('aria-pressed')).toBe('true');
  });

  it('⑯ 两个筛选输入可按 aria-label 定位，提交后请求带对应参数', async () => {
    api.getAgentGrantInventory.mockResolvedValue(responseOf([itemOf()]));
    renderPage();
    await screen.findByText('bash');

    const creatorInput = screen.getByLabelText('发起人');
    const toolInput = screen.getByLabelText('工具');
    fireEvent.change(creatorInput, { target: { value: 'alice' } });
    fireEvent.change(toolInput, { target: { value: 'pause_task' } });
    fireEvent.keyDown(creatorInput, { key: 'Enter', code: 'Enter', keyCode: 13 });
    fireEvent.submit(document.querySelector('form')!);
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(2));
    const last = lastParam();
    expect(last.username).toBe('alice');
    expect(last.toolName).toBe('pause_task');
  });

  it('⑰ 两行「查看会话」链接 accessible name 不雷同（带标题或短码）', async () => {
    api.getAgentGrantInventory.mockResolvedValue(responseOf([
      itemOf({ approvalKey: 'aprs-1', toolName: 'bash', sessionTitle: '官网部署会话' }),
      itemOf({ approvalKey: 'aprs-2', toolName: 'git_push', sessionTitle: null }),
    ]));
    renderPage();
    await screen.findByText('bash');

    const links = screen.getAllByRole('link', { name: /查看会话/ });
    expect(links).toHaveLength(2);
    const names = links.map((l) => l.getAttribute('aria-label') ?? l.textContent ?? '');
    expect(names[0]).toContain('官网部署会话');
    expect(names[1]).toContain('sess-111');
    expect(names[0]).not.toBe(names[1]);
  });

  it('⑱ 点工具条「导出 CSV」⇒ 调用导出接口，参数带已应用筛选、不带 page/pageSize', async () => {
    api.getAgentGrantInventory.mockResolvedValue(
      responseOf([itemOf({ sessionCreatedBy: 'user:alice', toolName: 'pause_task', policyState: 'stale' })], { stale: 1, current: 0 }),
    );
    api.downloadGrantInventoryCsv.mockResolvedValue({ truncated: false, limit: null });
    renderPage();
    await screen.findByText('pause_task');

    // 先应用筛选：发起人 alice、工具 pause_task、策略态 stale。
    const creatorInput = screen.getByLabelText('发起人');
    const toolInput = screen.getByLabelText('工具');
    fireEvent.change(creatorInput, { target: { value: 'alice' } });
    fireEvent.change(toolInput, { target: { value: 'pause_task' } });
    fireEvent.keyDown(creatorInput, { key: 'Enter', code: 'Enter', keyCode: 13 });
    fireEvent.submit(document.querySelector('form')!);
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: /策\s*略\s*已\s*失\s*效/ }));
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(3));

    fireEvent.click(screen.getByRole('button', { name: /导\s*出\s*CSV/ }));
    await waitFor(() => expect(api.downloadGrantInventoryCsv).toHaveBeenCalledTimes(1));
    const exportParams = api.downloadGrantInventoryCsv.mock.calls[0][0];
    expect(exportParams).toEqual({ username: 'alice', toolName: 'pause_task', policyState: 'stale' });
    expect(exportParams).not.toHaveProperty('page');
    expect(exportParams).not.toHaveProperty('pageSize');
  });

  it('⑲ 导出失败 ⇒ toast「导出失败，请重试」，按钮结束后恢复可点', async () => {
    const errorSpy = vi.spyOn(message, 'error').mockImplementation((() => undefined) as never);
    api.getAgentGrantInventory.mockResolvedValue(responseOf([itemOf()]));
    api.downloadGrantInventoryCsv.mockRejectedValueOnce(new Error('boom'));
    renderPage();
    await screen.findByText('bash');

    fireEvent.click(screen.getByRole('button', { name: /导\s*出\s*CSV/ }));
    await waitFor(() => expect(errorSpy).toHaveBeenCalled());
    expect(errorSpy.mock.calls[0][0]).toBe('导出失败，请重试');

    const exportBtn = screen.getByRole('button', { name: /导\s*出\s*CSV/ });
    await waitFor(() => expect(exportBtn.hasAttribute('disabled')).toBe(false));
    errorSpy.mockRestore();
  });

  it('⑳ 未提交的草稿不进导出：仅改输入不提交 ⇒ 导出参数为空对象', async () => {
    api.getAgentGrantInventory.mockResolvedValue(responseOf([itemOf()]));
    api.downloadGrantInventoryCsv.mockResolvedValue({ truncated: false, limit: null });
    renderPage();
    await screen.findByText('bash');

    // 只改草稿，不按 Enter、不 submit：username/toolName 状态仍是 undefined，不得进导出参数。
    fireEvent.change(screen.getByLabelText('发起人'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('工具'), { target: { value: 'pause_task' } });

    fireEvent.click(screen.getByRole('button', { name: /导\s*出\s*CSV/ }));
    await waitFor(() => expect(api.downloadGrantInventoryCsv).toHaveBeenCalledTimes(1));
    const exportParams = api.downloadGrantInventoryCsv.mock.calls[0][0];
    expect(exportParams).toEqual({});
    expect(exportParams).not.toHaveProperty('username');
    expect(exportParams).not.toHaveProperty('toolName');
  });

  it('㉑ 导出在途防重入：连续点两次只发一次；结束后解锁，再点才第二次', async () => {
    api.getAgentGrantInventory.mockResolvedValue(responseOf([itemOf()]));
    let resolveExport!: () => void;
    const exportPromise = new Promise<{ truncated: boolean; limit: number | null }>((res) => { resolveExport = () => res({ truncated: false, limit: null }); });
    api.downloadGrantInventoryCsv.mockReturnValue(exportPromise as never);
    renderPage();
    await screen.findByText('bash');

    const exportBtn = screen.getByRole('button', { name: /导\s*出\s*CSV/ });
    fireEvent.click(exportBtn);
    fireEvent.click(exportBtn); // 在途第二次点击被守卫拦下
    expect(api.downloadGrantInventoryCsv).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(exportBtn.hasAttribute('disabled')).toBe(true));

    await act(async () => { resolveExport(); }); // 结束导出：解锁，不是永久锁死
    await waitFor(() => expect(exportBtn.hasAttribute('disabled')).toBe(false));
    fireEvent.click(exportBtn);
    await waitFor(() => expect(api.downloadGrantInventoryCsv).toHaveBeenCalledTimes(2));
  });

  it('㉒ 导出返回截断元数据 ⇒ warning 明确 10000 行上限，不误报失败', async () => {
    const warnSpy = vi.spyOn(message, 'warning').mockImplementation((() => undefined) as never);
    api.getAgentGrantInventory.mockResolvedValue(responseOf([itemOf()]));
    api.downloadGrantInventoryCsv.mockResolvedValue({ truncated: true, limit: 10000 });
    renderPage();
    await screen.findByText('bash');

    fireEvent.click(screen.getByRole('button', { name: /导\s*出\s*CSV/ }));
    await waitFor(() => expect(warnSpy).toHaveBeenCalled());
    const text = String(warnSpy.mock.calls[0][0]);
    expect(text).toContain('仅包含前 10000 行');
    expect(text).toContain('分批导出');
    warnSpy.mockRestore();
  });
});
