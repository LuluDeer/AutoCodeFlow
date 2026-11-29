/**
 * python_task_multiversion 表单**接线**回归（TaskFormPage 组件级）。
 *
 * 与 python-multiversion-form.test.tsx 的分工：那个文件锚定纯逻辑的正确性
 * （applyCodeSourcePayload 的显式 null 纪律等），本文件只回答一个问题——
 * **页面真的调用了它们吗**。纯函数再正确，漏接线（或接到 payload 链的错误
 * 层级）依然会让 PATCH 带上两个冲突的代码来源，而这类缺陷只有组件级用例能拦。
 *
 * 独立成文件的另一原因：TaskFormPage 需要整组 api mock + react-router mock，
 * 与执行详情页用例的路由形态（真 MemoryRouter）不兼容，混在一个文件里
 * 只能二选一。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '../store/auth';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TaskFormPage from '../pages/TaskFormPage';
import { tasksApi } from '../api/tasks';
import { executorsApi } from '../api/executors';
import { applicationsApi } from '../api/applications';
import { projectsApi } from '../api/projects';

vi.mock('../api/tasks', () => ({
  tasksApi: {
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    list: vi.fn(),
    listAll: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100 }),
  },
}));
vi.mock('../api/executors', () => ({
  executorsApi: { list: vi.fn(), getGroups: vi.fn(), getTags: vi.fn() },
}));
vi.mock('../api/applications', () => ({ applicationsApi: { list: vi.fn() } }));
vi.mock('../api/projects', () => ({ projectsApi: { list: vi.fn() } }));
// 运行版本契约由 TaskFormPage 在 useEffect 里真实拉取（configApi.getRuntimeVersion），
// 不 mock 会让用例结果依赖本地 VITE_API_URL（.env 存在与否决定请求打到哪），
// 造成「移走 .env 就绿」的环境脆弱。此处固定返回 undefined → 走前端默认常量断言。
vi.mock('../api/config', () => ({
  configApi: { getRuntimeVersion: vi.fn().mockResolvedValue(undefined) },
}));
// GlueEditor 是 monaco 重依赖（jsdom 缺浏览器 API），组件级用例一律桩掉
// （对齐 task-form-page.test.tsx 先例）。
vi.mock('../components/GlueEditor', () => ({ default: () => <div data-testid="glue-editor" /> }));

let mockRouteParams: { id?: string } = {};
vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useBlocker: () => ({ state: 'unblocked' as const, proceed: () => {}, reset: () => {} }),
  useParams: () => mockRouteParams,
  useSearchParams: () => [new URLSearchParams('')],
  Link: (props: { to: string; children: React.ReactNode }) => <a href={props.to}>{props.children}</a>,
}));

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
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

const APP_ZIP_ID = '11111111-2222-3333-4444-555555555555';

/** 与共用断言同款：显式 null（键存在 + 值 null），绝不 undefined */
function expectExplicitNull(payload: Record<string, unknown>, key: string) {
  expect(Object.prototype.hasOwnProperty.call(payload, key), `键 ${key} 必须存在`).toBe(true);
  expect(payload[key], `${key} 必须是显式 null`).toBeNull();
}

/** 点击代码来源单选项（antd Radio 的 value 落在内部 input 上） */
function pickCodeSource(value: string) {
  fireEvent.click(screen.getByTestId(`code-source-${value}`));
}

async function fillRequiredAndSubmit() {
  fireEvent.change(await screen.findByPlaceholderText('daily-report'), {
    target: { value: 'my-task' },
  });
  fireEvent.change(screen.getByPlaceholderText('tasks/main.py'), {
    target: { value: 'tasks/main.py' },
  });
  fireEvent.click(screen.getByRole('button', { name: /创建任务/ }));
}



const testQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const renderPage = () =>
  render(
    <QueryClientProvider client={testQueryClient}>
      <TaskFormPage />
    </QueryClientProvider>,
  );
beforeEach(() => {
  // DRAFT-01：草稿落 localStorage——用例之间必须隔离（否则上一例的输入被"恢复"，
  // 表现为「表单已填但提交载荷带上了上一个用例的值」）。
  localStorage.clear();
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  mockRouteParams = {};
  vi.mocked(executorsApi.list).mockReset().mockResolvedValue([] as never);
  vi.mocked(executorsApi.getGroups).mockReset().mockResolvedValue([] as never);
  vi.mocked(executorsApi.getTags).mockReset().mockResolvedValue([] as never);
  vi.mocked(applicationsApi.list).mockReset().mockResolvedValue([
    { id: APP_ZIP_ID, name: 'zip-app', runtime: 'python' },
  ] as never);
  vi.mocked(projectsApi.list).mockReset().mockResolvedValue([] as never);
  vi.mocked(tasksApi.listAll).mockReset().mockResolvedValue({
    items: [], total: 0, page: 1, pageSize: 100,
  } as never);
  vi.mocked(tasksApi.create).mockReset().mockResolvedValue({ id: 'new-task' } as never);
  vi.mocked(tasksApi.update).mockReset().mockResolvedValue({ id: 'task-1' } as never);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('TaskFormPage：代码来源选择器接线（FR-18/AC-17b）', () => {
  it('三个来源选项同屏；默认 git 显示 gitRepo 与「关联应用」绑定入口', async () => {
    renderPage();
    await screen.findByPlaceholderText('daily-report');

    for (const v of ['git', 'application_zip', 'glue']) {
      expect(screen.getByTestId(`code-source-${v}`)).toBeTruthy();
    }
    // git 来源：仓库地址 / 分支可见
    expect(screen.getByPlaceholderText('https://github.com/org/repo.git')).toBeTruthy();
    expect(screen.getByPlaceholderText('main')).toBeTruthy();
    // 非 zip 来源仍保留 applicationId（部署绑定语义），且不是"必填"标题
    expect(screen.getByText('关联应用（可选）')).toBeTruthy();
  });

  it('切到 zip 来源：applicationId 变为必填载体，gitRepo 输入框消失', async () => {
    renderPage();
    await screen.findByPlaceholderText('daily-report');
    pickCodeSource('application_zip');

    expect(screen.getByText('关联应用（必填）')).toBeTruthy();
    expect(screen.queryByPlaceholderText('https://github.com/org/repo.git')).toBeNull();
    expect(screen.queryByPlaceholderText('main')).toBeNull();
  });

  it('切到 glue 来源：给出"去下方 Glue 区块编辑"的说明，gitRepo 隐藏', async () => {
    renderPage();
    await screen.findByPlaceholderText('daily-report');
    pickCodeSource('glue');

    expect(screen.getByTestId('code-source-glue-hint')).toBeTruthy();
    expect(screen.queryByPlaceholderText('https://github.com/org/repo.git')).toBeNull();
  });

  it('zip 来源未选应用：提交被本地拦截（不发请求），并给出分类文案', async () => {
    renderPage();
    await screen.findByPlaceholderText('daily-report');
    pickCodeSource('application_zip');
    await fillRequiredAndSubmit();

    // 本地必填拦截：后端不会收到注定 400 的请求
    expect(tasksApi.create).not.toHaveBeenCalled();
    await vi.waitFor(() => {
      const announced = screen.getByTestId('task-form-validation-announcement').textContent ?? '';
      // 播报区（或 message 浮层）应提到缺失项 = 关联应用（必填）
      expect(document.body.textContent).toContain('关联应用（必填）');
      expect(announced.length).toBeGreaterThan(0);
    });
  });

  it('zip 来源应用 runtime 与任务 runtime 不一致：就地显示内联错误', async () => {
    vi.mocked(applicationsApi.list).mockResolvedValue([
      { id: APP_ZIP_ID, name: 'node-app', runtime: 'node' },
    ] as never);
    renderPage();
    await screen.findByPlaceholderText('daily-report');
    pickCodeSource('application_zip');

    // 选中有 runtime 冲突的应用（任务 runtime 默认 python）
    const select = screen.getByText('选择要部署的 zip 应用');
    fireEvent.mouseDown(select);
    fireEvent.click(await screen.findByTitle('node-app'));

    await vi.waitFor(() => {
      const alert = screen.getByTestId('code-source-runtime-mismatch');
      expect(alert.textContent).toContain('node');
      expect(alert.textContent).toContain('python');
    });
  }, 20_000);

  it('新建任务（默认 git 来源）提交：载体字段逐键显式 null，不产生冲突来源', async () => {
    renderPage();
    await fillRequiredAndSubmit();
    await vi.waitFor(() => expect(tasksApi.create).toHaveBeenCalledTimes(1));

    const payload = vi.mocked(tasksApi.create).mock.calls[0][0] as unknown as Record<string, unknown>;
    // FR-06：未声明版本 = 显式 null（走宿主默认解释器），不是省略键
    expectExplicitNull(payload, 'runtimeVersion');
    // FR-18：git 来源下两个"非 git"载体被无条件显式 null（git 分支里写死的），
    // 这正是防「切了来源但旧值仍在后端生效」的关键
    expectExplicitNull(payload, 'gitRepo');
    expectExplicitNull(payload, 'gitBranch');
    expectExplicitNull(payload, 'glueSource');
    // 载荷无法自证（gitRepo 为空）时不声明 codeSource（发 null 回到后端隐式
    // 推断语义，避免「声明漂移」400）
    expectExplicitNull(payload, 'codeSource');
    // applicationId 例外：它只在「离开 zip 来源」时才被清。新建任务本就没有
    // 该绑定，键不出现即等价（后端无旧值可保留）——**不得**在这里补 null，
    // 否则会把 placement/部署绑定语义一起抹掉（见 applyCodeSourcePayload 注释）。
    expect(payload.applicationId).toBeUndefined();
    // W-21：requirements 未被来源归一误伤
    expectExplicitNull(payload, 'requirements');
  }, 20_000);

  it('切到 glue 后提交：gitRepo 显式 null，且不写 glueSource（不得删用户的脚本）', async () => {
    renderPage();
    await screen.findByPlaceholderText('daily-report');
    pickCodeSource('glue');
    await fillRequiredAndSubmit();
    await vi.waitFor(() => expect(tasksApi.create).toHaveBeenCalledTimes(1));

    const payload = vi.mocked(tasksApi.create).mock.calls[0][0] as unknown as Record<string, unknown>;
    expectExplicitNull(payload, 'gitRepo');
    expectExplicitNull(payload, 'gitBranch');
    // 关键：glueSource 归 GlueEditor 所有，表单**不得**写 null（= 静默删除脚本）
    expect(Object.prototype.hasOwnProperty.call(payload, 'glueSource')).toBe(false);
  }, 20_000);

  it('git 来源填了仓库地址：声明 codeSource=git（载荷自证）', async () => {
    renderPage();
    await screen.findByPlaceholderText('daily-report');
    fireEvent.change(screen.getByPlaceholderText('https://github.com/org/repo.git'), {
      target: { value: 'https://github.com/acme/demo.git' },
    });
    await fillRequiredAndSubmit();
    await vi.waitFor(() => expect(tasksApi.create).toHaveBeenCalledTimes(1));

    const payload = vi.mocked(tasksApi.create).mock.calls[0][0] as unknown as Record<string, unknown>;
    expect(payload.codeSource).toBe('git');
    expect(payload.gitRepo).toBe('https://github.com/acme/demo.git');
    // 非 git 载体仍必须显式清理（否则后端会保留上一次的 glue 脚本/zip 载体）
    expectExplicitNull(payload, 'glueSource');
    // applicationId 例外见上一个用例：非 zip 且未离开 zip → 不触碰（部署绑定）
    expect(payload.applicationId).toBeUndefined();
  }, 20_000);
});

describe('TaskFormPage：编辑态来源回填与 runtimeVersion（FR-06/AC-17b）', () => {
  it('glue 任务：来源回填为 glue，保存时 glueSource 原值写回（幂等不删脚本）', async () => {
    mockRouteParams = { id: 'task-1' };
    vi.mocked(tasksApi.get).mockReset().mockResolvedValue({
      id: 'task-1',
      name: 'glue-task',
      runtime: 'python',
      entrypoint: 'main.py',
      triggerType: 'manual',
      glueSource: 'print("hi")',
      runtimeVersion: '3.12',
    } as never);

    renderPage();
    await screen.findByDisplayValue('glue-task');
    // 来源由 glueSource 推导（无 codeSource 列时）
    expect(screen.getByTestId('code-source-glue-hint')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /保存/ }));
    await vi.waitFor(() => expect(tasksApi.update).toHaveBeenCalledTimes(1));

    const payload = vi.mocked(tasksApi.update).mock.calls[0][1] as unknown as Record<string, unknown>;
    expect(payload.glueSource).toBe('print("hi")');
    expect(payload.codeSource).toBe('glue');
    expectExplicitNull(payload, 'gitRepo');
    // 编辑态回填的版本原样提交
    expect(payload.runtimeVersion).toBe('3.12');
  }, 20_000);

  it('runtime 改成 node：runtimeVersion 显式 null（后端拒绝非 python 声明版本）', async () => {
    mockRouteParams = { id: 'task-1' };
    vi.mocked(tasksApi.get).mockReset().mockResolvedValue({
      id: 'task-1',
      name: 'py-task',
      runtime: 'python',
      entrypoint: 'main.py',
      triggerType: 'manual',
      runtimeVersion: '3.11',
    } as never);

    renderPage();
    await screen.findByDisplayValue('py-task');
    // 编辑态回填后版本字段可见（runtime=python）。
    // 必须 waitFor：RuntimeVersionField 的可见性由 Form.useWatch('runtime') 驱动，
    // 该订阅的首次通知与 `findByDisplayValue('py-task')` 的返回**不同拍**——
    // 表单值已回填（输入框可见）时 useWatch 可能尚未把 runtime 推到 'python'，
    // 组件此刻仍 return null。同步断言在全量套件并行/CI 慢机上会偶发拿到 null
    // （main 侧 run 35528428962 实测：同一 commit 在 develop 绿、在 main 红）。
    // 本文件 400/409 行对同一断言早已是 waitFor 形态，此处补齐一致。
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="runtime-version-select"]')).toBeTruthy();
    });

    // 切到 node：版本字段整体消失，提交必须显式清掉旧声明
    fireEvent.click(screen.getByRole('radio', { name: 'Node.js' }));
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="runtime-version-select"]')).toBeNull();
    });

    fireEvent.click(screen.getByRole('button', { name: /保存/ }));
    await vi.waitFor(() => expect(tasksApi.update).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(tasksApi.update).mock.calls[0][1] as unknown as Record<string, unknown>;
    expect(payload.runtime).toBe('node');
    expectExplicitNull(payload, 'runtimeVersion');
  }, 20_000);

  it('application_zip 任务：来源回填为 zip，必需的应用选择器带既有绑定', async () => {
    mockRouteParams = { id: 'task-1' };
    vi.mocked(tasksApi.get).mockReset().mockResolvedValue({
      id: 'task-1',
      name: 'zip-task',
      runtime: 'python',
      entrypoint: 'main.py',
      triggerType: 'manual',
      codeSource: 'application_zip',
      applicationId: APP_ZIP_ID,
    } as never);

    renderPage();
    await screen.findByDisplayValue('zip-task');
    // 显式 codeSource 优先：即便 applicationId 命中推导也是同一结果
    expect(screen.getByText('关联应用（必填）')).toBeTruthy();
    expect(screen.queryByPlaceholderText('https://github.com/org/repo.git')).toBeNull();
    // 保存前等应用选择器加载完成：zip 来源提交依赖 applicationId 校验通过，
    // 应用列表是异步 fetch——CI 高负载下点击保存时选择器可能未就绪导致
    // 校验拦截（第十四轮 python-multiversion-form-wiring 保存后 update 0 次）。
    await screen.findByText('zip-app');
    // R445（全量并发 flake；R444 run4 实测本例 :347 update 0 次，非双调用）：
    // applicationId 经 Form.useWatch 派生 zipApplicationMissing（TaskFormPage:314/707），
    // 其首次通知与 findByText('zip-app')（共享 testQueryClient 下只匹配下拉选项、
    // 秒回）不同拍。点击过早 → runPreSubmitGates 段 B 的 zip 必填闸门
    // （useTaskFormValidation:231）拦截提交 → tasksApi.update 一次都不调用，
    // waitFor 空等到超时；并发下这个窗口被放大。
    // 修法两层（都不改被测语义、不放宽断言）：
    //   ① 等 applicationId 的 Select 真正显示回填选中项（#applicationId 所在的
    //      .ant-select-content 带 has-value）——提交前置条件就绪的直接 DOM 信号；
    //   ② 以 update 是否发生为准轮询，未发生就补点一次（submitLockRef 会挡住在途
    //      提交的同步连点；被闸门拦截的首次点击则由补点自愈）。
    // 断言仍是 calledTimes(1)：真实双调用会到 2 次而转红，不 skip、不掩盖。
    await vi.waitFor(() => {
      const content = document.querySelector('#applicationId')?.closest('.ant-select-content');
      expect(
        content?.classList.contains('ant-select-content-has-value'),
        'applicationId 回填进入表单后才可提交',
      ).toBe(true);
    });

    await vi.waitFor(() => {
      if (vi.mocked(tasksApi.update).mock.calls.length === 0) {
        fireEvent.click(screen.getByRole('button', { name: /保存/ }));
      }
      expect(tasksApi.update).toHaveBeenCalledTimes(1);
    });
    // 稳定态复核：让在途微任务/React 更新落地，若存在检查窗口外的第二次调用
    // （真实产品缺陷）这里以 2 次转红暴露——绝不掩盖。
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(tasksApi.update).toHaveBeenCalledTimes(1);
    const payload = vi.mocked(tasksApi.update).mock.calls[0][1] as unknown as Record<string, unknown>;
    expect(payload.codeSource).toBe('application_zip');
    expect(payload.applicationId).toBe(APP_ZIP_ID);
  }, 20_000);
});

// ===========================================================================
// P2-4：解释器能力**读面咨询**（非阻断；AC-06c「解释器先下载后有」）
// 版本 state 经编辑态回填进入（rc-select combobox 的自由输入在 jsdom 下不提交
// state，故用编辑态夹具——与既有 runtimeVersion 回填用例同款通路）。
// ===========================================================================

describe('TaskFormPage：解释器能力咨询（P2-4，非阻断）', () => {
  /** 在线舰队只缓存了 3.12.13：3.7 无一台满足，3.12 满足；离线机不算数。 */
  function mockFleetWith312Only() {
    vi.mocked(executorsApi.list).mockReset().mockResolvedValue([
      {
        id: 'ex-1',
        appName: 'ex-1',
        address: 'http://127.0.0.1:9100',
        status: 'online',
        interpreters: [{ version: '3.12.13', available: true }],
      },
      {
        id: 'ex-off',
        appName: 'ex-off',
        address: 'http://127.0.0.1:9101',
        status: 'offline',
        interpreters: [{ version: '3.7.9', available: true }],
      },
    ] as never);
  }

  function renderEditTask(runtimeVersion: string | null) {
    mockRouteParams = { id: 'task-1' };
    vi.mocked(tasksApi.get).mockReset().mockResolvedValue({
      id: 'task-1',
      name: 'py-task',
      runtime: 'python',
      entrypoint: 'main.py',
      triggerType: 'manual',
      runtimeVersion,
    } as never);
    renderPage();
    return screen.findByDisplayValue('py-task');
  }

  it('声明 3.7 而在线舰队无一台满足：出现咨询（文案带版本号），但不阻止保存', async () => {
    mockFleetWith312Only();
    await renderEditTask('3.7');

    const advisory = await screen.findByTestId('runtime-version-capability-advisory');
    expect(advisory.textContent).toContain('3.7');

    // 非阻断红线：咨询存在时保存仍可提交，runtimeVersion 原样带上（不被预检拦截）。
    // G-2：3.7 离线层 + 在线舰队无缓存会先弹二次确认（Modal.confirm）；确认后仍提交。
    fireEvent.click(screen.getByRole('button', { name: /保存/ }));
    // ⏱ 第三次假红之后（2026-11-01，run 41315240593）：**不再只加超时**。
    //
    // 历史：5s（首版）→ 15s（第一次假红后）→ 本次在 CI 上实测 **16.8s** 仍红。
    // 三次都是「等待超时、断言本身从未失败」（本地全绿，该例 856ms）。这说明单加
    // 预算治不了：CI（ubuntu 共享 runner + 4 分片并发 + `--coverage` 仪器化）上
    // transform/import 与 GC 抖动会把「保存 → 预检 → Modal.confirm 异步挂载」
    // 这条链拉长到十几秒，而加预算只是把红线往后挪。
    //
    // 本次改两件事（都不改变被测语义）：
    //   ① 预算 15s → 45s（3×，给共享 runner 抖动留真正余量）；本用例总预算 60s。
    //   ② **超时时 dump 现场**——把当时屏幕上有什么按钮 / 弹窗 / update 调用次数打出来。
    //      这样若还有第 4 次红，能直接判「卡在预检」还是「卡在 Modal」，而不是又得到
    //      一句没有信息量的 timed out。只包超时这一种：真正的断言不符会原样抛出。
    let confirmBtn: HTMLElement;
    try {
      confirmBtn = await screen.findByRole(
        'button',
        { name: /仍然提交/ },
        { timeout: 45_000 },
      );
    } catch (err: unknown) {
      const buttons = Array.from(document.querySelectorAll('button')).map((b) =>
        (b.textContent || '').trim(),
      );
      const dialogs = document.querySelectorAll('.ant-modal').length;
      console.error(
        '[flaky-diag] 等待「仍然提交」超时 —— 现场：\n' +
          `  按钮=${JSON.stringify(buttons)}\n` +
          `  .ant-modal 数量=${dialogs}\n` +
          `  tasksApi.update 调用次数=${vi.mocked(tasksApi.update).mock.calls.length}\n` +
          '  （0 次调用 ⇒ 卡在保存前的预检；>0 ⇒ 已提交但 Modal 未按预期出现）',
      );
      throw err;
    }
    fireEvent.click(confirmBtn);
    await vi.waitFor(() => expect(tasksApi.update).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(tasksApi.update).mock.calls[0][1] as Record<string, unknown>;
    expect(payload.runtimeVersion).toBe('3.7');
  }, 60_000);

  it('在线舰队已有满足版本（3.12）：不出现咨询', async () => {
    mockFleetWith312Only();
    await renderEditTask('3.12');
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="runtime-version-select"]')).toBeTruthy();
    });
    expect(screen.queryByTestId('runtime-version-capability-advisory')).toBeNull();
  }, 20_000);

  it('没有在线执行器（舰队离线/列表未加载）：不提示，避免误报', async () => {
    // beforeEach 默认 list → []：unknown 态，即便任务声明 3.7 也不提示。
    await renderEditTask('3.7');
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="runtime-version-select"]')).toBeTruthy();
    });
    expect(screen.queryByTestId('runtime-version-capability-advisory')).toBeNull();
  }, 20_000);
});
