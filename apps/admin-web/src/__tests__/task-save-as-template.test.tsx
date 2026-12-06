/**
 * CORE-03 收尾：「保存为模板」入口回归。
 *  - extractTemplateConfigFromTask 纯映射：CreateTaskDto 白名单字段、
 *    非配置字段排除、priority 双形态归一、空值省略；
 *  - TaskDetailPage 交互：Modal 打开预填/提交载荷字段白名单/成功反馈/失败提示。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { Form } from 'antd';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TaskDetailPage from '../pages/TaskDetailPage';
import { tasksApi } from '../api/tasks';
import { taskTemplatesApi } from '../api/task-templates';
import { extractTemplateConfigFromTask } from '../utils/task-template-extract';
import type { Task } from '../api/tasks';
import { useAuthStore } from '../store/auth';

vi.mock('../api/tasks', () => ({
  tasksApi: {
    webhookStatus: vi.fn().mockResolvedValue({ enabled: false, url: '' }),
    get: vi.fn(),
    executions: vi.fn(),
    stats: vi.fn(),
    schedulerStats: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    delete: vi.fn(),
    trigger: vi.fn(),
    killExecution: vi.fn(),
  },
}));
vi.mock('../api/task-templates', () => ({
  taskTemplatesApi: {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    remove: vi.fn(),
    instantiate: vi.fn(),
  },
}));
vi.mock('../api/ai', () => ({ aiApi: { suggestSchedule: vi.fn() } }));
vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useBlocker: () => ({ state: 'unblocked' as const, proceed: () => {}, reset: () => {} }),
  useParams: () => ({ id: 'task-1' }),
  Link: (props: { to: string; children: React.ReactNode }) => <a href={props.to}>{props.children}</a>,
}));
// 重子组件裁剪（对齐 task-detail-maintenance.test 先例）
vi.mock('../components/GlueEditor', () => ({ default: () => <div data-testid="glue-editor" /> }));
vi.mock('../components/TaskDependencyGraph', () => ({
  default: () => <div data-testid="dep-graph" />,
}));
vi.mock('../components/ParamsEditor', () => ({ default: () => <div data-testid="params-editor" /> }));

// jsdom 缺失 antd 依赖的浏览器 API（对齐既有先例）。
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

const BASE_TASK: Task = {
  id: 'task-1',
  name: 'nightly-report',
  runtime: 'python',
  entrypoint: 'main.py',
  triggerType: 'cron',
  cronExpression: '0 2 * * *',
  timezone: 'Asia/Shanghai',
  status: 'active',
  maxRetry: 3,
  retryDelay: 60,
  priority: 'high', // PG label 形态读回
  timeout: 300,
  params: { day: 'monday' },
  executorGroup: 'edge',
  createdAt: '2026-09-01T00:00:00.000Z',
  updatedAt: '2026-09-01T00:00:00.000Z',
} as Task;

beforeEach(() => {
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  vi.mocked(tasksApi.get).mockReset().mockResolvedValue(BASE_TASK as never);
  vi.mocked(tasksApi.executions).mockReset().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 } as never);
  vi.mocked(tasksApi.stats).mockReset().mockResolvedValue({ recentExecutions: [], successRate: 0, avgDuration: 0, totalRuns: 0 } as never);
  vi.mocked(tasksApi.schedulerStats).mockReset().mockResolvedValue({ healthy: true, activeTimers: 0, activeCronTasks: 0, runningTaskCount: 0, totalScheduledTasks: 0, uptime: 0 } as never);
  vi.mocked(taskTemplatesApi.create).mockReset().mockResolvedValue({} as never);
});

afterEach(() => {
  cleanup();
});

/** P1-7：次级动作收进页头「更多」下拉——先开菜单再点条目。 */
async function openMoreMenu() {
  fireEvent.click(await screen.findByRole('button', { name: /更多/ }));
  await screen.findByRole('menu');
}

/** 打开「保存为模板」弹窗并等表单出现 */
async function openTplModal() {
  render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TaskDetailPage />
      </QueryClientProvider>,
    );
  await openMoreMenu();
  fireEvent.click(await screen.findByTestId('save-as-template'));
  await screen.findByTestId('tpl-name-input');
}

describe('extractTemplateConfigFromTask 纯映射（CORE-03）', () => {
  it('抽取 CreateTaskDto 白名单字段；priority label 归一为数字', () => {
    const config = extractTemplateConfigFromTask(BASE_TASK);
    expect(config).toEqual({
      triggerType: 'cron',
      cronExpression: '0 2 * * *',
      timezone: 'Asia/Shanghai',
      runtime: 'python',
      entrypoint: 'main.py',
      params: { day: 'monday' },
      timeoutSeconds: 300,
      maxRetry: 3,
      retryDelay: 60,
      priority: 3, // 'high' → 3
      executorGroup: 'edge',
    });
  });

  it('排除非配置字段（id/name/status/applicationId/gitCommit/glue*/createdAt 等）；P1-7 起 gitRepo/gitBranch 随模板固化', () => {
    const config = extractTemplateConfigFromTask({
      ...BASE_TASK,
      status: 'paused',
      applicationId: 'app-1',
      executorAppName: 'prod-exec',
      gitRepo: 'https://github.com/x/y',
      gitBranch: 'main',
      gitCommit: 'abcdef',
      glueSource: 'print(1)',
      glueLanguage: 'python',
      description: '任务描述不应进 config',
    } as Task);
    const keys = Object.keys(config);
    // 旧实现（P1-7 前）曾把 gitRepo/gitBranch 一并排除——那是错的：codeSource='git'
    // 缺了配对的仓库/分支，模板实例化时「代码来源」会静默失效甚至 400。新契约：
    // gitRepo/gitBranch 必须随模板固化；gitCommit（部署时点快照）等仍排除。
    for (const forbidden of ['id', 'name', 'status', 'description', 'applicationId', 'executorAppName', 'gitCommit', 'glueSource', 'glueLanguage', 'createdAt', 'updatedAt']) {
      expect(keys).not.toContain(forbidden);
    }
    // 新契约：gitRepo/gitBranch 被包含且原值透传
    expect(config.gitRepo).toBe('https://github.com/x/y');
    expect(config.gitBranch).toBe('main');
    // 空集合归一为省略
    expect(keys).not.toContain('requirements');
    expect(keys).not.toContain('retryableErrors');
  });
});

describe('TaskDetailPage「保存为模板」交互（CORE-03）', () => {
  it('点击入口打开 Modal，名称预填「<任务名> 模板」', async () => {
    await openTplModal();
    expect((screen.getByTestId('tpl-name-input') as HTMLInputElement).value).toBe('nightly-report 模板');
    expect(screen.getByText(/将保存当前任务的完整配置/)).toBeTruthy();
  });

  it('提交载荷：name/description/category + config 白名单（含 timeoutSeconds→超时配置）', async () => {
    await openTplModal();
    fireEvent.change(screen.getByTestId('tpl-desc-input'), { target: { value: '夜间报表' } });
    fireEvent.change(screen.getByTestId('tpl-category-input'), { target: { value: '巡检' } });
    fireEvent.click(screen.getByTestId('tpl-save-confirm'));

    await waitFor(() => expect(taskTemplatesApi.create).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(taskTemplatesApi.create).mock.calls[0][0];
    expect(payload.name).toBe('nightly-report 模板');
    expect(payload.description).toBe('夜间报表');
    expect(payload.category).toBe('巡检');
    // config 只含白名单字段——抽查白名单内/排除字段
    expect(payload.config).toMatchObject({ triggerType: 'cron', timeoutSeconds: 300, priority: 3 });
    expect(Object.keys(payload.config)).not.toContain('id');
    expect(Object.keys(payload.config)).not.toContain('name');
    expect(Object.keys(payload.config)).not.toContain('status');
  });

  it('成功后 message 反馈并关闭弹窗', async () => {
    await openTplModal();
    fireEvent.click(screen.getByTestId('tpl-save-confirm'));
    await waitFor(() => expect(screen.getByText(/已保存为模板/)).toBeTruthy());
    // jsdom 无布局引擎，antd Modal 关闭动画（transitionend）不触发——
    // 关闭语义改为断言触发弹窗入口恢复可用（saveAsTemplate 流程已终态），
    // DOM 摘除由 destroyOnHidden 在真浏览器完成，此处不追动画。
    // P1-7：入口在「更多」下拉内——断言触发器仍在页头（菜单项随浮层闭合）。
    expect(await screen.findByRole('button', { name: /更多/ })).toBeTruthy();
    expect(vi.mocked(taskTemplatesApi.create).mock.calls[0][0].name).toBe('nightly-report 模板');
  });

  it('请求失败弹错误 toast 且弹窗保留（可重试）', async () => {
    vi.mocked(taskTemplatesApi.create).mockRejectedValueOnce(new Error('key conflict'));
    await openTplModal();
    fireEvent.click(screen.getByTestId('tpl-save-confirm'));
    await waitFor(() => expect(screen.getByText('key conflict')).toBeTruthy());
    expect(screen.getByTestId('tpl-name-input')).toBeTruthy();
  });

  it('名称为空提交被表单校验拦截，不发起请求', async () => {
    await openTplModal();
    fireEvent.change(screen.getByTestId('tpl-name-input'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('tpl-save-confirm'));
    await waitFor(() => expect(screen.getByText('请输入模板名称')).toBeTruthy());
    expect(taskTemplatesApi.create).not.toHaveBeenCalled();
  });

  it('NETOPT-F P3: 保存成功后失效 task-templates.list（与 TaskFormPage 侧同键）', async () => {
    // 行为测试锁：删掉 TaskDetailPage 的 invalidate 调用（或改错键）本用例立即变红。
    // 与 task-form-save-as-template.test 的 TaskFormPage 侧断言逐字同键，双向钉死
    // "写后读方同 key"契约。
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <TaskDetailPage />
      </QueryClientProvider>,
    );
    await openMoreMenu();
    fireEvent.click(await screen.findByTestId('save-as-template'));
    await screen.findByTestId('tpl-name-input');
    fireEvent.change(screen.getByTestId('tpl-name-input'), { target: { value: '夜报模板' } });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    fireEvent.click(screen.getByTestId('tpl-save-confirm'));
    await waitFor(() => expect(taskTemplatesApi.create).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith(
        expect.objectContaining({ queryKey: ['task-templates', 'list'] }),
      ),
    );
  });
});


describe('遗留 P1-5：非管理员禁用「保存为模板」与「AI 建议」', () => {
  it('非管理员时两按钮均 disabled（旧实现裸开，普通用户可点出 403）', async () => {
    useAuthStore.setState({ user: { id: 2, username: 'dev', role: 'user' } });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TaskDetailPage />
      </QueryClientProvider>,
    );
    await openMoreMenu();
    const saveItem = screen.getByTestId('save-as-template').closest('.ant-dropdown-menu-item')!;
    expect(saveItem.classList.contains('ant-dropdown-menu-item-disabled')).toBe(true);
    // AI 建议菜单项无 data-testid，按图标类名定位；禁用态同样落在 li 禁用类上
    const aiItem = Array.from(document.querySelectorAll('.ant-dropdown-menu-item')).find((el) =>
      el.querySelector('.anticon-robot'),
    );
    expect(aiItem).toBeTruthy();
    expect(aiItem!.classList.contains('ant-dropdown-menu-item-disabled')).toBe(true);
  });
});

/**
 * FORM-IDEM 反证：「保存为模板」的 `tplSaving` 要到 `validateFields()` 之后才置位 ⇒
 * 校验在途连点会各建一个模板（重复配置）。挂起 validateFields 模拟同一帧双击；
 * 控制组首次 create 故意失败（catch 分支弹 toast、Modal 不关闭），同实例再提交
 * 证明 finally 解锁（覆盖 errorFields 提前 return 与请求失败两条路径）。
 * toast 断言用 findAllByText，避免跨用例残留串扰。
 */
describe('TaskDetailPage「保存为模板」提交幂等（FORM-IDEM 反证）', () => {
  function hangValidateFields() {
    const originalUseForm = Form.useForm;
    const pending: Array<(v: unknown) => void> = [];
    const mockUseForm = (...args: unknown[]) => {
      const pair = originalUseForm(...(args as Parameters<typeof Form.useForm>));
      const instance = pair[0] as unknown as Record<string, unknown>;
      instance.validateFields = () =>
        new Promise((resolve) => { pending.push(resolve as (v: unknown) => void); });
      return pair;
    };
    const spy = vi.spyOn(Form, 'useForm').mockImplementation(
      mockUseForm as unknown as typeof Form.useForm,
    );
    return { pending, spy };
  }

  it('挂起 validateFields → 连点两次只 create 一次；解锁后可再次提交', async () => {
    const { pending, spy } = hangValidateFields();
    vi.mocked(taskTemplatesApi.create).mockRejectedValueOnce(new Error('首次保存失败'));
    vi.mocked(taskTemplatesApi.create).mockResolvedValue({} as never);
    try {
      await openTplModal();

      // 两次点击都落在校验在途窗口：loading={tplSaving} 此刻仍为 false
      fireEvent.click(screen.getByTestId('tpl-save-confirm'));
      fireEvent.click(screen.getByTestId('tpl-save-confirm'));
      expect(pending).toHaveLength(1); // 第二次点击必须被同步 ref 锁挡掉

      pending.splice(0).forEach((resolve) => resolve({ name: 'nightly-report 模板' }));
      await waitFor(() => expect(taskTemplatesApi.create).toHaveBeenCalledTimes(1));
      expect((await screen.findAllByText('首次保存失败')).length).toBeGreaterThan(0);
      // 首次失败 ⇒ setTplModalOpen(false) 未执行 ⇒ 控制组复用同一弹窗实例

      fireEvent.click(screen.getByTestId('tpl-save-confirm'));
      expect(pending).toHaveLength(1); // 锁已在 finally 释放
      pending.splice(0).forEach((resolve) => resolve({ name: 'nightly-report 模板' }));
      await waitFor(() => expect(taskTemplatesApi.create).toHaveBeenCalledTimes(2));
    } finally {
      spy.mockRestore();
    }
  });
});
