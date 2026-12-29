/**
 * CORE-03 / TEMPLATE-INSTANTIATE: TaskTemplatesPage 渲染与「使用模板」回归。
 *
 * 本轮变更：控制台「使用此模板」不再跳 `/tasks/new?templateId=`（那条 deep-link
 * 预填路径不漏 glueSource、且把 entrypoint 当必填，官方「开箱即跑」模板走它会
 * 卡在入口文件必填），改为弹窗采集任务名后直接 `POST /task-templates/:id/instantiate`。
 *
 * 覆盖：
 *  1) 卡片列表/官方 Tag/自定义删除（原 CORE-03 用例保留）；
 *  2) 点「使用」→ Modal 出现、默认任务名符合 `模板名-yyyyMMdd-HHmmss`；
 *  3) 填名确认 → instantiate 收到正确 id/name → 成功 toast → 跳 /tasks/<id>；
 *  4) instantiate 失败（409 重名）→ 错误提示、不导航、Modal 仍开且保留输入；
 *  5) 名称为空/纯空白 → 不调用 instantiate（Form 内联必填提示）；
 *  6) configSummary：带 glueSource 的模板显示 `runtime · glue`（官方模板不再有
 *     entrypoint，旧摘要会显示 `runtime · -`，误导为模板缺入口文件）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { Form } from 'antd';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TaskTemplatesPage from '../pages/TaskTemplatesPage';
import { taskTemplatesApi, type TaskTemplate } from '../api/task-templates';
import { message } from '../utils/toast';
import type { AuthUser } from '../store/auth';

// 属主门控需要可控的当前用户；保留真实 store 的 getState/setState/subscribe，
// 只把 selector 看到的 user 换成夹具（其他组件也读这个 store，不会拿到空壳 hook）。
const authState = vi.hoisted(() => ({
  user: { id: 42, username: 'me', role: 'user' } as AuthUser | null,
}));

const navMock = vi.fn();
vi.mock('react-router-dom', () => ({ useNavigate: () => navMock }));
vi.mock('../api/task-templates', () => ({
  taskTemplatesApi: { list: vi.fn(), get: vi.fn(), create: vi.fn(), remove: vi.fn(), instantiate: vi.fn(), importTemplate: vi.fn(), update: vi.fn(), exportDefinition: vi.fn() },
}));
// 页面从 utils/toast 取 message；showApiError 也从同一模块取，故这里一并捕获
// success/error，既能断言成功提示，也能断言失败透出的后端文案（如 409 重名）。
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock('../store/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store/auth')>();
  const fakeHook = ((
    selector?: (s: ReturnType<typeof actual.useAuthStore.getState>) => unknown,
  ) =>
    selector
      ? selector({ ...actual.useAuthStore.getState(), user: authState.user })
      : (undefined as never)) as typeof actual.useAuthStore;
  return { ...actual, useAuthStore: Object.assign(fakeHook, actual.useAuthStore) };
});

// jsdom 缺失 antd 依赖的浏览器 API（对齐 task-form-page.test 先例）。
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

const OFFICIAL_ID = '11111111-2222-4333-8444-555555555555';
const CREATED_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

function makeTemplate(overrides: Partial<TaskTemplate> = {}): TaskTemplate {
  return {
    id: OFFICIAL_ID,
    key: 'scheduled_backup',
    name: '定时备份',
    description: '周期性备份任务：Cron 定时触发（默认每天 02:00）。',
    category: '备份',
    config: {
      triggerType: 'cron',
      cronExpression: '0 2 * * *',
      runtime: 'shell',
      entrypoint: 'backup.sh',
      timeoutSeconds: 3600,
      maxRetry: 3,
    },
    isOfficial: true,
    createdAt: '2026-09-07T00:00:00.000Z',
    updatedAt: '2026-09-07T00:00:00.000Z',
    ...overrides,
  };
}

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TaskTemplatesPage />
    </QueryClientProvider>,
  );
}

/** 点第一张卡片的「使用此模板」并等 Modal 出现（antd 有挂载动画）。 */
async function openUseModal(): Promise<HTMLElement> {
  const useButtons = await screen.findAllByRole('button', { name: /使用此模板/ });
  fireEvent.click(useButtons[0]);
  return screen.findByRole('dialog');
}

/** 按模板名定位 antd Card，在其内部查编辑/删除按钮（避免全局按钮计数误判）。 */
async function manageCard(name: string): Promise<HTMLElement> {
  await screen.findByText(name);
  const card = screen.getByText(name).closest('.ant-card') as HTMLElement | null;
  if (!card) throw new Error(`找不到模板卡片：${name}`);
  return card;
}

/** 编辑（text=编辑）与删除（aria-label=删除模板）必须同时出现/消失。 */
function expectCanManage(card: HTMLElement, expected: boolean): void {
  expect(within(card).queryByRole('button', { name: '编辑' }) !== null).toBe(expected);
  expect(within(card).queryByRole('button', { name: '删除模板' }) !== null).toBe(expected);
}

function renderTemplates(list: TaskTemplate[]): void {
  vi.mocked(taskTemplatesApi.list).mockClear().mockResolvedValue(list as never);
  renderPage();
}

beforeEach(() => {
  navMock.mockReset();
  authState.user = { id: 42, username: 'me', role: 'user' };
  vi.mocked(message.success).mockClear();
  vi.mocked(message.error).mockClear();
  vi.mocked(taskTemplatesApi.instantiate).mockReset().mockResolvedValue({
    id: CREATED_ID,
    name: 'created',
    status: 'active',
    triggerType: 'cron',
    runtime: 'shell',
    createdAt: '2026-10-22T00:00:00.000Z',
  } as never);
  vi.mocked(taskTemplatesApi.list).mockClear().mockResolvedValue([
    makeTemplate(),
    makeTemplate({
      id: '99999999-8888-4777-8666-333333333333',
      key: 'my-tpl',
      name: '我的自定义模板',
      description: null,
      category: null,
      isOfficial: false,
      createdBy: 'user:42|me',
      config: { triggerType: 'manual', runtime: 'python', entrypoint: 'main.py' },
    }),
  ] as never);
});

afterEach(() => {
  cleanup();
});

describe('TaskTemplatesPage（CORE-03）', () => {
  it('渲染官方+自定义模板卡片（名称/官方 Tag/描述摘要）', async () => {
    renderPage();

    expect(await screen.findByText('定时备份')).toBeTruthy();
    expect(screen.getByText('我的自定义模板')).toBeTruthy();
    expect(screen.getByText('官方')).toBeTruthy();
    expect(screen.getByText('自定义')).toBeTruthy();
    expect(screen.getByText(/周期性备份任务/)).toBeTruthy();
    // 空描述的自定义模板回退占位文案。
    expect(screen.getByText('（无描述）')).toBeTruthy();
  });

  it('官方模板不渲染删除按钮；自定义模板渲染删除按钮', async () => {
    renderPage();

    await screen.findByText('定时备份');
    // UI-09 图标按钮 a11y：icon-only 删除按钮显式补 aria-label（templates.delete），
    // 可访问名不再依赖图标的 aria-label="delete"。
    const delButtons = screen.getAllByRole('button', { name: '删除模板' });
    expect(delButtons.length).toBe(1);
  });

  it('列表为空 → 空态提示', async () => {
    vi.mocked(taskTemplatesApi.list).mockClear().mockResolvedValue([] as never);
    renderPage();

    expect(await screen.findByText('暂无模板')).toBeTruthy();
  });

  it('页头刷新入口重新拉取模板列表', async () => {
    renderPage();
    await screen.findByText('定时备份');
    expect(taskTemplatesApi.list).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /刷新/ }));
    await waitFor(() => expect(taskTemplatesApi.list).toHaveBeenCalledTimes(2));
  });
});

describe('TaskTemplatesPage「使用模板」= 直接实例化', () => {
  it('点「使用」→ 打开 Modal，展示模板名，默认任务名为「模板名-yyyyMMdd-HHmmss」（非空）', async () => {
    renderPage();
    const dialog = await openUseModal();

    expect(within(dialog).getByText('模板：定时备份')).toBeTruthy();
    const input = within(dialog).getByRole('textbox') as HTMLInputElement;
    // 默认名必须开箱可提交：非空、无首尾空白、只剩合法可见字符 + 时间后缀。
    expect(input.value).toMatch(/^定时备份-\d{8}-\d{6}$/);
    expect(input.value).toBe(input.value.trim());
  });

  it('填名确认 → instantiate(tpl.id,{name}) → 成功提示并跳转 /tasks/<id>', async () => {
    vi.mocked(taskTemplatesApi.instantiate).mockResolvedValue({
      id: CREATED_ID,
      name: 'prod-backup',
      status: 'active',
      triggerType: 'cron',
      runtime: 'shell',
      createdAt: '2026-10-22T00:00:00.000Z',
    } as never);
    renderPage();
    const dialog = await openUseModal();

    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'prod-backup' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      expect(taskTemplatesApi.instantiate).toHaveBeenCalledWith(OFFICIAL_ID, { name: 'prod-backup' });
    });
    await waitFor(() => expect(navMock).toHaveBeenCalledWith(`/tasks/${CREATED_ID}`));
    expect(message.success).toHaveBeenCalledWith('已创建任务「prod-backup」');
  });

  it('instantiate 失败（409 重名）→ 错误提示、不导航、Modal 仍开且保留用户输入', async () => {
    vi.mocked(taskTemplatesApi.instantiate).mockRejectedValue(
      Object.assign(new Error('任务名称已存在'), {
        response: { data: { message: '任务名称已存在' } },
      }),
    );
    renderPage();
    const dialog = await openUseModal();
    const input = within(dialog).getByRole('textbox') as HTMLInputElement;

    fireEvent.change(input, { target: { value: 'prod-backup' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建任务' }));

    // showApiError 透出后端具体拒因，而不是泛化的「创建失败」。
    await waitFor(() => expect(message.error).toHaveBeenCalledWith('任务名称已存在'));
    expect(navMock).not.toHaveBeenCalled();
    // Modal 不关闭、输入不丢——用户改个名字即可重试。
    const stillOpen = screen.getByRole('dialog');
    expect((within(stillOpen).getByRole('textbox') as HTMLInputElement).value).toBe('prod-backup');
  });

  it('任务名为空/纯空白 → 不调用 instantiate，表单内联提示必填', async () => {
    renderPage();
    const dialog = await openUseModal();

    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '   ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建任务' }));

    expect(await screen.findByText('任务名称不能为空')).toBeTruthy();
    expect(taskTemplatesApi.instantiate).not.toHaveBeenCalled();
    expect(navMock).not.toHaveBeenCalled();
  });
});

describe('TaskTemplatesPage「使用模板」参数往返', () => {
  function makeParamTemplate(params: Record<string, unknown>, schema: Record<string, unknown>) {
    return makeTemplate({
      isOfficial: false,
      createdBy: 'user:999|other',
      config: {
        triggerType: 'manual',
        runtime: 'shell',
        entrypoint: 'backup.sh',
        params,
        metadata: { skillManifest: { params: schema } },
      },
    });
  }

  async function submitParams(dialog: ReturnType<typeof within>, name: string) {
    fireEvent.change(dialog.getByTestId('instantiate-name-input'), { target: { value: name } });
    fireEvent.click(dialog.getByRole('button', { name: '创建任务' }));
    const calls = vi.mocked(taskTemplatesApi.instantiate).mock.calls;
    await waitFor(() => expect(calls).toHaveLength(1));
    return calls[0];
  }

  it('普通用户不改结构化字段：显示模板保存的值，只提交任务名', async () => {
    const template = makeParamTemplate(
      { mode: 'north', hiddenLimit: 0, hiddenFlag: false, nested: { region: 'west' } },
      {
        mode: { type: 'string', title: '运行模式', default: 'generic' },
        implicitFlag: { type: 'boolean' },
        implicitChoice: { type: 'string', options: ['first', 'second'] },
      },
    );
    renderTemplates([template]);
    const dialog = within(await openUseModal());
    const shownMode = (dialog.getByRole('textbox', { name: '运行模式' }) as HTMLInputElement).value;

    expect(await submitParams(dialog, 'keep-template-params')).toStrictEqual([
      template.id, { name: 'keep-template-params' },
    ]);
    expect(shownMode).toBe('north');
  });

  it('只改 mode：完整保留非表单业务参数和未改下拉值的原始类型，不改写模板', async () => {
    const params = {
      mode: 'north', hiddenLimit: 0, hiddenFlag: false, nested: { region: 'west', weights: [0, false] },
      numericChoice: 0, booleanChoice: false, legacy: { oldShape: true },
    };
    const originalParams = structuredClone(params);
    const template = makeParamTemplate(params, {
      mode: { type: 'string', title: '运行模式', default: 'generic' },
      numericChoice: { enum: [1, 0] },
      booleanChoice: { options: [true, false] },
      legacy: { type: 'string', title: '旧版值' },
      implicitFlag: { type: 'boolean' },
      implicitChoice: { options: ['first', 'second'] },
    });
    renderTemplates([template]);
    const dialog = within(await openUseModal());
    expect((dialog.getByRole('textbox', { name: '旧版值' }) as HTMLInputElement).value).toBe('');
    fireEvent.change(dialog.getByRole('textbox', { name: '运行模式' }), { target: { value: 'south' } });

    expect(await submitParams(dialog, 'change-mode-only')).toStrictEqual([template.id, {
      name: 'change-mode-only',
      params: { ...originalParams, mode: 'south' },
    }]);
    expect(template.config.params).toStrictEqual(originalParams);
  });

  it.each([
    { scenario: '下拉保留保存值', saved: { text: 'saved', count: 7, choice: 'stored' }, expectedChoice: { choice: 'stored' } },
    { scenario: '无保存值的下拉不复填默认值', saved: {}, expectedChoice: {} },
  ])('清空控件显式提交空文本和 null 数字，$scenario', async ({ saved, expectedChoice }) => {
    const template = makeParamTemplate(saved, {
      text: { type: 'string', title: '可选文本', default: 'generic' },
      count: { type: 'number', title: '可选数量', default: 4 },
      choice: { title: '可选范围', options: ['stored', 'generic'], default: 'generic' },
      mode: { type: 'string', title: '运行模式' },
    });
    renderTemplates([template]);
    const dialog = within(await openUseModal());
    const text = dialog.getByRole('textbox', { name: '可选文本' });
    const number = dialog.getByRole('spinbutton', { name: '可选数量' });
    const select = dialog.getByRole('combobox', { name: '可选范围' }).closest('.ant-select');
    // antd v6 allowClear 的实际按钮；不用伪造 Form store 或内部 onChange。
    const clear = select?.querySelector('.ant-select-clear');
    if (!clear) throw new Error('下拉框应有可清除的初始值');

    fireEvent.change(text, { target: { value: '' } });
    fireEvent.change(number, { target: { value: '' } });
    fireEvent.blur(number);
    fireEvent.mouseDown(clear);
    fireEvent.click(clear);
    expect((text as HTMLInputElement).value).toBe('');
    expect((number as HTMLInputElement).value).toBe('');
    expect(select?.querySelector('.ant-select-clear')).toBeNull();
    fireEvent.change(dialog.getByRole('textbox', { name: '运行模式' }), { target: { value: 'south' } });

    expect(await submitParams(dialog, 'clear-optional-params')).toStrictEqual([template.id, {
      name: 'clear-optional-params',
      params: { ...expectedChoice, text: '', count: null, mode: 'south' },
    }]);
  });

  it('未触碰时仍启用显式默认值 0、false 和空串，不注入无默认值的开关和下拉', async () => {
    const template = makeParamTemplate({ hidden: { keep: true } }, {
      count: { type: 'number', default: 0 },
      enabled: { type: 'boolean', default: false },
      text: { type: 'string', default: '' },
      implicitFlag: { type: 'boolean' },
      implicitChoice: { enum: ['first', 'second'] },
    });
    renderTemplates([template]);
    const dialog = within(await openUseModal());

    expect(await submitParams(dialog, 'explicit-defaults')).toStrictEqual([template.id, {
      name: 'explicit-defaults',
      params: { hidden: { keep: true }, count: 0, enabled: false, text: '' },
    }]);
  });

  it.each([
    { scenario: '空对象沿用模板参数', json: '{}', overlay: {} },
    { scenario: '非空对象整份替换', json: '{"mode":"south"}', overlay: { params: { mode: 'south' } } },
  ])('旧模板复杂声明走高级 JSON：$scenario', async ({ json, overlay }) => {
    const template = makeParamTemplate({ routing: { mode: 'north' }, oldOnly: 0 }, {
      routing: { type: 'object' },
    });
    renderTemplates([template]);
    const dialog = within(await openUseModal());
    const editor = dialog.getByTestId('instantiate-params-json');
    expect((editor as HTMLTextAreaElement).value).toBe('{}');
    fireEvent.change(editor, { target: { value: json } });

    expect(await submitParams(dialog, 'raw-params')).toStrictEqual([
      template.id, { name: 'raw-params', ...overlay },
    ]);
  });
});

describe('TaskTemplatesPage configSummary：入口与运行参数', () => {
  it('config.glueSource 为非空字符串 → 显示 runtime · glue（而非 runtime · -）', async () => {
    vi.mocked(taskTemplatesApi.list).mockClear().mockResolvedValue([
      makeTemplate({
        config: {
          triggerType: 'manual',
          runtime: 'shell',
          glueSource: 'console.log("hello from glue");',
          glueLanguage: 'javascript',
        },
      }),
    ] as never);
    renderPage();

    await screen.findByText('定时备份');
    const body = document.body.textContent ?? '';
    expect(body).toContain('shell · glue');
    expect(body).not.toContain('shell · -');
    expect(screen.getByText(/shell · glue/).style.whiteSpace).toBe('nowrap');
  });

  it('无 glueSource 的旧模板仍回退 entrypoint', async () => {
    renderPage();

    await screen.findByText('定时备份');
    expect(document.body.textContent ?? '').toContain('shell · backup.sh');
  });

  it('仅长入口路径可折行，保留路径原文和不拆分的数值片段', async () => {
    const entrypoint = `scripts/${'nightlybackup'.repeat(4)}.sh`;
    renderTemplates([
      makeTemplate({
        config: {
          triggerType: 'cron',
          cronExpression: '0 2 * * *',
          runtime: 'shell',
          entrypoint,
          timeoutSeconds: 3600,
          maxRetry: 0,
        },
      }),
    ]);

    const path = await screen.findByText(entrypoint);
    expect(path.textContent).toBe(entrypoint);
    expect(path.style.whiteSpace).toBe('normal');
    expect(path.style.overflowWrap).toBe('anywhere');
    expect(path.parentElement?.textContent).toContain(`shell · ${entrypoint}`);
    expect(path.parentElement?.style.whiteSpace).toBe('nowrap');
    for (const value of [/0 2 \* \* \*/, /超时 3600s/, /重试 0/]) {
      expect(screen.getByText(value).style.whiteSpace).toBe('nowrap');
    }
  });
});

describe('TaskTemplatesPage 模板管理按钮属主门控（对齐后端 assertMutable）', () => {
  it('普通用户：他人 keyed 模板（user:999|other）不显示编辑/删除', async () => {
    renderTemplates([
      makeTemplate({
        id: 'gate-1', key: 'other-key', name: '他人模板',
        isOfficial: false, createdBy: 'user:999|other',
      }),
    ]);

    expectCanManage(await manageCard('他人模板'), false);
  });

  it('普通用户：自己的 keyed 模板（user:42|me）显示编辑/删除', async () => {
    renderTemplates([
      makeTemplate({
        id: 'gate-2', key: 'own-key', name: '我的模板',
        isOfficial: false, createdBy: 'user:42|me',
      }),
    ]);

    expectCanManage(await manageCard('我的模板'), true);
  });

  it('普通用户：legacy 他人（other）不显示编辑/删除', async () => {
    renderTemplates([
      makeTemplate({
        id: 'gate-3', key: 'legacy-other', name: '历史他人模板',
        isOfficial: false, createdBy: 'other',
      }),
    ]);

    expectCanManage(await manageCard('历史他人模板'), false);
  });

  it('普通用户：legacy 自己（user.username）显示编辑/删除', async () => {
    renderTemplates([
      makeTemplate({
        id: 'gate-4', key: 'legacy-me', name: '历史我的模板',
        isOfficial: false, createdBy: 'me',
      }),
    ]);

    expectCanManage(await manageCard('历史我的模板'), true);
  });

  it('普通用户：createdBy=null 历史模板不显示编辑/删除', async () => {
    renderTemplates([
      makeTemplate({
        id: 'gate-5', key: 'null-owner', name: '无主模板',
        isOfficial: false, createdBy: null,
      }),
    ]);

    expectCanManage(await manageCard('无主模板'), false);
  });

  it('ADMIN：非官方模板（他人 keyed / null）全显示；官方仍只读', async () => {
    authState.user = { id: 42, username: 'me', role: 'admin' };
    renderTemplates([
      makeTemplate({
        id: 'gate-6', key: 'admin-other', name: '他人模板',
        isOfficial: false, createdBy: 'user:999|other',
      }),
      makeTemplate({
        id: 'gate-7', key: 'admin-null', name: '无主模板',
        isOfficial: false, createdBy: null,
      }),
      makeTemplate({
        id: 'gate-8', key: 'admin-official', name: '官方模板',
        isOfficial: true, createdBy: null,
      }),
    ]);

    expectCanManage(await manageCard('他人模板'), true);
    expectCanManage(await manageCard('无主模板'), true);
    expectCanManage(await manageCard('官方模板'), false);
  });
});

/**
 * FORM-IDEM 反证（新表单 audit-form-validate-race）：TemplateUseDialog /
 * TemplateEditModal 是 P1-5 新增的两个弹窗表单，入口判定此前都晚于
 * `await validateFields()`（前者把 submittingRef 置位放在校验后，后者用 React
 * state `submitting` 判定）。把校验故意挂起，模拟「校验在途快速双击」：无同步
 * ref 锁时每次点击都会各自走到 instantiate / update；有锁时只有第一次进入。
 * 控制组证明锁在 finally 释放（编辑弹窗首次提交失败后 Modal 保持打开，复用同
 * 一实例；使用弹窗成功后重新打开），不是永久拒绝服务。
 */
describe('模板弹窗提交幂等（FORM-IDEM 反证）', () => {
  /** 挂起所有 Form 实例的 validateFields；resolve 收集在 pending 里供测试放行。 */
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

  it('使用模板：校验在途连点两次只发一次 instantiate；解锁后可再次提交', async () => {
    const { pending, spy } = hangValidateFields();
    try {
      renderPage();
      const dialog = await openUseModal();
      const ok = within(dialog).getByRole('button', { name: '创建任务' });

      // 两次点击都落在校验在途窗口：confirmLoading={submitting} 此刻仍为 false。
      fireEvent.click(ok);
      fireEvent.click(ok);
      expect(pending).toHaveLength(1); // 第二次点击必须被同步 ref 锁挡掉

      pending.splice(0).forEach((resolve) => resolve({ name: 'prod-backup' }));
      await waitFor(() => expect(taskTemplatesApi.instantiate).toHaveBeenCalledTimes(1));

      // 控制组：close() 在 finally 路径释放锁，重新打开后仍能再提交。
      const dialog2 = await openUseModal();
      const ok2 = within(dialog2).getByRole('button', { name: '创建任务' });
      fireEvent.click(ok2);
      expect(pending).toHaveLength(1);
      pending.splice(0).forEach((resolve) => resolve({ name: 'prod-backup' }));
      await waitFor(() => expect(taskTemplatesApi.instantiate).toHaveBeenCalledTimes(2));
    } finally {
      spy.mockRestore();
    }
  });

  it('编辑模板：校验在途连点两次只发一次 update；失败解锁后可再次提交', async () => {
    const { pending, spy } = hangValidateFields();
    vi.mocked(taskTemplatesApi.update).mockReset().mockRejectedValueOnce(
      Object.assign(new Error('boom'), { response: { data: { message: '首次保存失败' } } }),
    ).mockResolvedValue({} as never);
    try {
      renderPage();
      const card = await manageCard('我的自定义模板');
      fireEvent.click(within(card).getByRole('button', { name: '编辑' }));
      const dialog = await screen.findByRole('dialog');
      const save = within(dialog).getByRole('button', { name: /保\s*存/ });

      // 两次点击都落在校验在途窗口：loading={submitting} 此刻仍为 false。
      fireEvent.click(save);
      fireEvent.click(save);
      expect(pending).toHaveLength(1); // 第二次点击必须被同步 ref 锁挡掉

      pending.splice(0).forEach((resolve) => resolve({ name: '我的自定义模板', configText: '{}' }));
      await waitFor(() => expect(taskTemplatesApi.update).toHaveBeenCalledTimes(1));

      // 控制组：首次失败 ⇒ Modal 保持打开、同一实例锁已在 finally 释放 ⇒ 仍能再提交。
      fireEvent.click(save);
      expect(pending).toHaveLength(1);
      pending.splice(0).forEach((resolve) => resolve({ name: '我的自定义模板', configText: '{}' }));
      await waitFor(() => expect(taskTemplatesApi.update).toHaveBeenCalledTimes(2));
    } finally {
      spy.mockRestore();
    }
  });
});
