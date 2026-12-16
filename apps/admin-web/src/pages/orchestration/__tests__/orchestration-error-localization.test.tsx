/**
 * 写操作错误条本地化（干预 / 建行）：
 *  ① errorCode 命中生成词条 `err.<CODE>` → 按当前界面语言显示，不直出服务端中文 message；
 *  ② 未知 errorCode / 无 errorCode → 回退按 status 的 orch.* 文案；
 *  ③ en 下错误条不出现 CJK；失败保留旧数据/表单输入（不乐观更新、不重拉）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { setLanguage } from '../../../i18n';
import { orchestrationApi } from '../api';
import OrchestrationGraphDetailPage from '../OrchestrationGraphDetailPage';
import { nodeRun, renderAt, resetApiMock, run, runRow, T } from './helpers';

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
      createNodeRun: vi.fn(),
    },
  };
});

const CJK_RE = /[\u3400-\u9fff]/;
const createdNodeRunId = '88888888-8888-4888-8888-888888888888';

beforeEach(async () => {
  await setLanguage('zh');
  resetApiMock();
  vi.mocked(orchestrationApi.createNodeRun).mockReset();
  vi.mocked(orchestrationApi.createNodeRun).mockResolvedValue(
    nodeRun('created', createdNodeRunId),
  );
  vi.mocked(orchestrationApi.listRuns).mockResolvedValue({
    data: [runRow],
    total: 1,
    page: 1,
    pageSize: 50,
  });
});

afterEach(async () => {
  cleanup();
  vi.clearAllMocks();
  await setLanguage('zh');
});

async function openIntervention(state: string): Promise<HTMLElement> {
  vi.mocked(orchestrationApi.getRun).mockResolvedValue({
    ...run,
    nodeRuns: [nodeRun(state)],
  });
  renderAt(
    `/orchestration-graphs/${T.g1}`,
    '/orchestration-graphs/:id',
    <OrchestrationGraphDetailPage />,
  );
  await waitFor(() => expect(screen.getAllByTestId('orch-node').length).toBeGreaterThan(0));
  fireEvent.click(
    document.querySelector('[data-testid="orch-node"][data-node-key="employee-a"]') as Element,
  );
  const drawer = await screen.findByTestId('orch-node-drawer');
  await waitFor(() => expect(within(drawer).getByTestId('orch-act-retry')).toBeTruthy());
  fireEvent.click(within(drawer).getByTestId('orch-act-retry'));
  await screen.findByTestId('orch-intervention-dialog');
  fireEvent.change(screen.getByTestId('orch-intervention-reason'), { target: { value: 'retry' } });
  return drawer;
}

async function openNodeRunCreate(): Promise<HTMLElement> {
  renderAt(
    `/orchestration-graphs/${T.g1}`,
    '/orchestration-graphs/:id',
    <OrchestrationGraphDetailPage />,
  );
  await waitFor(() => expect(screen.getAllByTestId('orch-node').length).toBeGreaterThan(0));
  fireEvent.click(
    document.querySelector('[data-testid="orch-node"][data-node-key="employee-a"]') as Element,
  );
  const drawer = await screen.findByTestId('orch-node-drawer');
  const trigger = await within(drawer).findByTestId('orch-node-run-create-open');
  trigger.focus();
  fireEvent.click(trigger);
  await screen.findByTestId('orch-node-run-create-dialog');
  fireEvent.change(screen.getByTestId('orch-node-run-create-node-key'), {
    target: { value: 'approval-1' },
  });
  await waitFor(() => expect(screen.getByTestId('orch-run-node')).toBeTruthy());
  return drawer;
}

function confirmIntervention(language: 'zh' | 'en') {
  fireEvent.click(
    within(screen.getByTestId('orch-intervention-dialog')).getByRole('button', {
      name: language === 'en' ? 'Confirm' : '确认执行',
    }),
  );
}

async function interventionAlert() {
  const dialog = screen.getByTestId('orch-intervention-dialog');
  const alert = await within(dialog).findByRole('alert');
  expect(document.activeElement).toBe(alert);
  expect(screen.queryByTestId('orch-action-error')).toBeNull();
  expect((within(dialog).getByTestId('orch-intervention-reason') as HTMLTextAreaElement).value).toBe('retry');
  return alert;
}

describe('错误条本地化：优先 errorCode 生成词条，再回退 status 文案', () => {
  it('en：干预 409 + RESOURCE_LEASE_FENCED 显示生成英文词条，不直出中文 message，旧数据不重拉', async () => {
    await setLanguage('en');
    const drawer = await openIntervention('failed');
    vi.mocked(orchestrationApi.nodeAction).mockRejectedValue({
      __status: 409,
      errorCode: 'RESOURCE_LEASE_FENCED',
      message: '资源租约已失效（fencing token 不匹配或已过期），本次写入被拒绝',
    });
    const runCalls = vi.mocked(orchestrationApi.getRun).mock.calls.length;

    confirmIntervention('en');

    const banner = await interventionAlert();
    expect(banner.textContent).toContain('The resource lease is stale');
    expect(banner.textContent).not.toMatch(CJK_RE);
    expect(banner.textContent).not.toContain('资源租约已失效');
    expect(vi.mocked(orchestrationApi.getRun).mock.calls.length).toBe(runCalls);
    expect(screen.getByTestId('orch-node-drawer')).toBeTruthy();
    expect(within(drawer).getByTestId('orch-act-retry')).toBeTruthy();
    await act(async () => setLanguage('zh'));
    expect(banner.textContent).toContain('资源租约已失效');
    expect(document.activeElement).toBe(banner);
  });

  it('en：网络中断时弹框内保留可读提示，不泄露底层中文异常', async () => {
    await setLanguage('en');
    await openIntervention('failed');
    vi.mocked(orchestrationApi.nodeAction).mockRejectedValue(new Error('连接中断'));
    confirmIntervention('en');
    const alert = await interventionAlert();
    expect(alert.textContent).toContain('Network error');
    expect(alert.textContent).not.toMatch(CJK_RE);
  });

  it.each([
    [
      '未知 errorCode',
      { __status: 409, errorCode: 'BRAND_NEW_CODE_FROM_BACKEND', message: '节点租约已被他人占用' },
      'This intervention conflicts with the current state (409)',
    ],
    [
      '无 errorCode',
      { __status: 409, message: '节点租约已被他人占用' },
      'This intervention conflicts with the current state (409)',
    ],
    [
      '403 无 errorCode',
      { __status: 403, message: '无权执行该干预' },
      'You are not allowed to perform this intervention (403).',
    ],
  ])('en：干预 %s → status fallback 英文且不直出中文 message', async (_label, rejected, expected) => {
    await setLanguage('en');
    await openIntervention('failed');
    vi.mocked(orchestrationApi.nodeAction).mockRejectedValue(rejected);

    confirmIntervention('en');

    const banner = rejected.__status === 403
      ? await screen.findByTestId('orch-action-error')
      : await interventionAlert();
    expect(banner.textContent).toContain(expected);
    expect(banner.textContent).not.toMatch(CJK_RE);
    expect(banner.textContent).not.toContain('节点租约已被他人占用');
  });

  it('zh：errorCode 命中生成中文词条时优先于服务端 message', async () => {
    await openIntervention('failed');
    vi.mocked(orchestrationApi.nodeAction).mockRejectedValue({
      __status: 409,
      errorCode: 'RESOURCE_LEASE_FENCED',
      message: '服务端中文兜底文案',
    });

    confirmIntervention('zh');

    const banner = await interventionAlert();
    expect(banner.textContent).toContain('资源租约已失效');
    expect(banner.textContent).not.toContain('服务端中文兜底文案');
  });

  it('zh：未知 errorCode 回退 status 文案，不直出服务端 message', async () => {
    await openIntervention('failed');
    vi.mocked(orchestrationApi.nodeAction).mockRejectedValue({
      __status: 409,
      errorCode: 'BRAND_NEW_CODE_FROM_BACKEND',
      message: '服务端中文兜底文案',
    });

    confirmIntervention('zh');

    const banner = await interventionAlert();
    expect(banner.textContent).toContain('该干预与当前状态冲突（409）');
    expect(banner.textContent).not.toContain('服务端中文兜底文案');
  });

  it('en：建行 409 + RESOURCE_LEASE_FENCED 显示生成英文词条，保留输入且不重拉', async () => {
    await setLanguage('en');
    await openNodeRunCreate();
    vi.mocked(orchestrationApi.createNodeRun).mockRejectedValue({
      __status: 409,
      errorCode: 'RESOURCE_LEASE_FENCED',
      message: '资源租约已失效（fencing token 不匹配或已过期），本次写入被拒绝',
    });
    const runCalls = vi.mocked(orchestrationApi.getRun).mock.calls.length;

    fireEvent.click(
      within(screen.getByTestId('orch-node-run-create-dialog')).getByRole('button', {
        name: 'Create node run',
      }),
    );

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('The resource lease is stale');
    expect(alert.textContent).not.toMatch(CJK_RE);
    expect(alert.textContent).not.toContain('资源租约已失效');
    expect(screen.getByTestId('orch-node-run-create-dialog')).toBeTruthy();
    expect(
      (screen.getByTestId('orch-node-run-create-node-key') as HTMLInputElement).value,
    ).toBe('approval-1');
    expect(vi.mocked(orchestrationApi.getRun).mock.calls.length).toBe(runCalls);
  });

  it.each([
    [
      '未知 errorCode',
      { __status: 409, errorCode: 'BRAND_NEW_CODE_FROM_BACKEND', message: '节点尝试次数超限' },
    ],
    ['无 errorCode', { __status: 409, message: '节点尝试次数超限' }],
  ])('en：建行 %s → status fallback 英文且不直出中文 message', async (_label, rejected) => {
    await setLanguage('en');
    await openNodeRunCreate();
    vi.mocked(orchestrationApi.createNodeRun).mockRejectedValue(rejected);
    const runCalls = vi.mocked(orchestrationApi.getRun).mock.calls.length;

    fireEvent.click(
      within(screen.getByTestId('orch-node-run-create-dialog')).getByRole('button', {
        name: 'Create node run',
      }),
    );

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('This action conflicts with the current state (409).');
    expect(alert.textContent).not.toMatch(CJK_RE);
    expect(alert.textContent).not.toContain('节点尝试次数超限');
    expect(screen.getByTestId('orch-node-run-create-dialog')).toBeTruthy();
    expect(
      (screen.getByTestId('orch-node-run-create-node-key') as HTMLInputElement).value,
    ).toBe('approval-1');
    expect(vi.mocked(orchestrationApi.getRun).mock.calls.length).toBe(runCalls);
  });
});
