/** P4-C DAG：节点按 kind 着色/标签、边显示分支键与条件、键盘可达、无写操作。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import i18n from '../../../i18n';
import { formatDateTime } from '../../../utils/timeFormat';
import { orchestrationApi } from '../api';
import OrchestrationGraphDetailPage from '../OrchestrationGraphDetailPage';
import { graph, nodeRun, renderAt, resetApiMock, run, runRow, T } from './helpers';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    orchestrationApi: {
      listGraphs: vi.fn(),
      createGraph: vi.fn(),
      getGraph: vi.fn(),
      listRuns: vi.fn(),
      getRun: vi.fn(),
      getTrace: vi.fn(),
      pauseRun: vi.fn(),
      resumeRun: vi.fn(),
      nodeAction: vi.fn(),
    },
  };
});

beforeEach(resetApiMock);
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('zh');
  vi.clearAllMocks();
});

function renderDetail() {
  return renderAt(
    `/orchestration-graphs/${T.g1}`,
    '/orchestration-graphs/:id',
    <OrchestrationGraphDetailPage />,
  );
}

describe('P4-C 图详情 DAG 视图', () => {
  it('渲染节点与边：kind 着色、节点键标签、分支键与脱敏条件', async () => {
    renderDetail();
    await waitFor(() => expect(screen.getAllByTestId('orch-node')).toHaveLength(2));

    const employee = document.querySelector('[data-testid="orch-node"][data-node-key="employee-a"]') as Element;
    expect(employee.getAttribute('data-kind')).toBe('employee_node');
    expect(employee.getAttribute('class')).toContain('acf-orch-node--employee');
    expect(employee.textContent).toContain('employee-a');

    const approval = document.querySelector('[data-testid="orch-node"][data-node-key="approval-1"]') as Element;
    expect(approval.getAttribute('class')).toContain('acf-orch-node--approval');

    expect(screen.getByTestId('orch-edge').getAttribute('data-branch-key')).toBe('approved');
    expect(screen.getByTestId('orch-edge-label').textContent).toContain('approved');
    expect(screen.getByTestId('orch-edge-label').textContent).toContain('verdict=allow');
    expect(orchestrationApi.createGraph).not.toHaveBeenCalled();
  });

  it('DAG 的可见状态和读屏描述、抽屉的检查点与 SLA 随界面语言切换', async () => {
    const queued = nodeRun('queued');
    vi.mocked(orchestrationApi.getGraph).mockResolvedValue({
      ...graph,
      nodes: graph.nodes?.map((node) => ({ ...node, slaMs: 62_000 })),
    });
    vi.mocked(orchestrationApi.listRuns).mockResolvedValue({ data: [runRow], total: 1, page: 1, pageSize: 50 });
    vi.mocked(orchestrationApi.getRun).mockResolvedValue({ ...run, nodeRuns: [queued] });
    renderDetail();

    const dag = await screen.findByTestId('orch-dag');
    // R33 聚合：单 attempt 的 queued 也属于「全排队/未开始」，DAG 上折叠为 pending；
    // 抽屉里的节点实例仍显示精确状态「已入队」。
    const employee = await within(dag).findByRole('button', { name: /employee-a/, description: '待运行' });
    expect(employee.textContent).toContain('待运行');
    expect(employee.textContent).not.toContain('queued');
    expect(within(dag).getByRole('button', { name: /approval-1/ }).hasAttribute('aria-describedby')).toBe(false);
    fireEvent.click(employee);
    const drawer = await screen.findByTestId('orch-node-drawer');
    expect(drawer.textContent).toContain('检查点 2');
    expect(within(drawer).getByText('SLA 时限').nextElementSibling?.textContent).toBe('1分2秒');
    expect(drawer.textContent).toContain(`SLA 到期 ${formatDateTime(queued.slaAt)}`);
    expect(drawer.textContent).not.toContain(queued.slaAt);
    expect(screen.queryByTestId('orch-escalation-age')).toBeNull();

    await act(async () => { await i18n.changeLanguage('en'); });
    expect(employee.textContent).toContain('Pending');
    expect(drawer.textContent).toContain('Checkpoint 2');
    expect(within(drawer).getByText('SLA duration').nextElementSibling?.textContent).toBe('1m 2s');
    expect(drawer.textContent).toContain(`SLA due ${formatDateTime(queued.slaAt)}`);
  });

  it('键盘 Enter 聚焦节点 → 打开只读详情抽屉；Escape 关闭', async () => {
    renderDetail();
    await waitFor(() => expect(screen.getAllByTestId('orch-node')).toHaveLength(2));
    const employee = document.querySelector('[data-testid="orch-node"][data-node-key="employee-a"]') as Element;
    expect(employee.getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(employee, { key: 'Enter' });

    await waitFor(() => expect(screen.getByTestId('orch-node-drawer')).toBeTruthy());
    expect(screen.getByTestId('orch-node-id').textContent).toBe(T.nr1);
    expect(orchestrationApi.createGraph).not.toHaveBeenCalled();
  });

  it('鼠标点击节点 → 打开详情抽屉（同样不触发写）', async () => {
    renderDetail();
    await waitFor(() => expect(screen.getAllByTestId('orch-node')).toHaveLength(2));
    fireEvent.click(document.querySelector('[data-testid="orch-node"][data-node-key="approval-1"]') as Element);
    await waitFor(() => expect(screen.getByTestId('orch-node-drawer')).toBeTruthy());
    expect(screen.getByTestId('orch-node-id').textContent).toBe(T.nr2);
  });

  it('无节点 → 明确空态，不显示伪造的 DAG', async () => {
    vi.mocked(orchestrationApi.getGraph).mockResolvedValue({ ...graph, nodes: [], edges: [] });
    renderDetail();
    await waitFor(() => expect(screen.getByTestId('orch-dag-empty')).toBeTruthy());
    expect(screen.queryByTestId('orch-dag')).toBeNull();
    expect(screen.getByTestId('orch-edges-empty')).toBeTruthy();
  });

  it('图加载失败 → 错误态与重试（与空态可区分）', async () => {
    vi.mocked(orchestrationApi.getGraph).mockRejectedValue(Object.assign(new Error('boom'), { message: 'boom' }));
    renderDetail();
    await waitFor(() => expect(screen.getByTestId('orch-detail-error')).toBeTruthy());
    expect(screen.getByText('编排图详情加载失败')).toBeTruthy();
    expect(screen.queryByTestId('orch-dag-empty')).toBeNull();
  });
});
