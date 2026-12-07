/**
 * P1-3「产物库」页面回归：列表渲染 / 空态 / 错误态重试 / URL 预填筛选。
 *
 * 数据源走 queries 层 hooks（mock），不打真实后端；契约口径：
 * GET /artifacts 返回 paginate 信封（items/total/...），支持 applicationId /
 * taskId / q / from / to / ext 过滤，total 为过滤后真实总数。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, createMemoryRouter, RouterProvider } from 'react-router-dom';
import ArtifactsPage from '../pages/ArtifactsPage';
import { useAllTasksForNames, useArtifactsIndex, useApplicationsList } from '../api/queries';
import { artifactsApi } from '../api/artifacts';
import { useIsMobile } from '../hooks/useIsMobile';
import { message } from '../utils/toast';
import '../i18n';

vi.mock('../api/queries', () => ({
  useArtifactsIndex: vi.fn(),
  useApplicationsList: vi.fn(),
  useAllTasksForNames: vi.fn(),
}));
vi.mock('../api/artifacts', () => ({
  artifactsApi: {
    listArtifacts: vi.fn(),
    downloadArtifact: vi.fn(),
    fetchBlob: vi.fn(),
    previewArtifact: vi.fn(),
  },
}));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: vi.fn() }));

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

const ROW = {
  id: 'row-1',
  executionId: 'exec-1234567890abcdef',
  taskId: 't-1',
  applicationId: 'app-1',
  name: 'report.csv',
  size: 2048,
  sha256: 'a'.repeat(64),
  createdAt: '2026-11-15T10:00:00.000Z',
};
const APP = { id: 'app-1', name: '订单应用' };
const TASK = { id: 't-1', name: '订单同步任务' };

const refetch = vi.fn();

/** 后端 paginate 信封（与 PageResult 同形；total 为过滤后真实总数）。 */
const envelope = (rows: typeof ROW[], total = rows.length) => ({
  items: rows,
  total,
  page: 1,
  pageSize: 20,
  totalPages: Math.max(1, Math.ceil(total / 20)),
});

beforeEach(() => {
  refetch.mockReset();
  vi.mocked(useIsMobile).mockReturnValue(false);
  vi.mocked(useApplicationsList).mockReturnValue({ data: [APP] } as never);
  vi.mocked(useAllTasksForNames).mockReturnValue({ data: { items: [TASK] } } as never);
  vi.mocked(useArtifactsIndex).mockReturnValue({
    data: envelope([ROW]),
    isLoading: false,
    isError: false,
    error: null,
    refetch,
  } as never);
  vi.mocked(artifactsApi.downloadArtifact).mockReset().mockResolvedValue(undefined);
  vi.mocked(artifactsApi.previewArtifact).mockReset().mockResolvedValue({
    kind: 'text',
    content: 'preview',
    mimeType: 'text/plain',
    name: 'report.csv',
    size: 7,
    truncated: false,
  } as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ArtifactsPage 列表渲染', () => {
  it('展示文件名 / 任务 / 应用 / 来源执行链接与大小', async () => {
    render(
      <MemoryRouter initialEntries={['/artifacts']}>
        <ArtifactsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('report.csv')).toBeTruthy();
    expect(screen.getByText('订单同步任务')).toBeTruthy();
    expect(screen.getByText('订单应用')).toBeTruthy();
    // 来源执行短链（前 8 位）
    expect(screen.getByText('#exec-123')).toBeTruthy();
    // 大小格式化
    expect(screen.getByText('2.0 KB')).toBeTruthy();
  });

  it('筛选口径说明可见：已支持关键字/时间范围/类型筛选', async () => {
    render(
      <MemoryRouter initialEntries={['/artifacts']}>
        <ArtifactsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/文件名关键字/)).toBeTruthy();
  });
});

describe('ArtifactsPage 任务名字典全量口径', () => {
  it('名称解析走共享 useAllTasksForNames，不再拉首页 100 条任务', async () => {
    render(
      <MemoryRouter initialEntries={['/artifacts']}>
        <ArtifactsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('订单同步任务')).toBeTruthy();
    expect(useAllTasksForNames).toHaveBeenCalledTimes(1);
  });

  it('跨页任务在任务名聚合口径下显示名称，不回退 UUID', async () => {
    const BEYOND_TASK = { id: 't-beyond-100', name: '跨页任务' };
    const BEYOND_ROW = { ...ROW, id: 'row-2', taskId: BEYOND_TASK.id };
    vi.mocked(useAllTasksForNames).mockReturnValue({
      data: { items: [TASK, BEYOND_TASK] },
    } as never);
    vi.mocked(useArtifactsIndex).mockReturnValue({
      data: envelope([BEYOND_ROW]),
      isLoading: false,
      isError: false,
      error: null,
      refetch,
    } as never);

    render(
      <MemoryRouter initialEntries={['/artifacts']}>
        <ArtifactsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('跨页任务')).toBeTruthy();
    expect(screen.queryByText(BEYOND_TASK.id)).toBeNull();
  });

  it('名称字典缺席/失败时回退显示 taskId/applicationId，不崩溃', async () => {
    // 零改动审计点：taskMap/appMap 均由 `?? row.taskId / row.applicationId` 回退；
    // 这里把两个字典 hook 置为 undefined，验证表格仍渲染原始 id。
    vi.mocked(useAllTasksForNames).mockReturnValue({ data: undefined } as never);
    vi.mocked(useApplicationsList).mockReturnValue({ data: undefined } as never);
    const unknownRow = {
      ...ROW,
      taskId: 'task-uuid-999',
      applicationId: 'app-uuid-999',
    };
    vi.mocked(useArtifactsIndex).mockReturnValue({
      data: envelope([unknownRow]),
      isLoading: false,
      isError: false,
      error: null,
      refetch,
    } as never);

    render(
      <MemoryRouter initialEntries={['/artifacts']}>
        <ArtifactsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('task-uuid-999')).toBeTruthy();
    expect(screen.getByText('app-uuid-999')).toBeTruthy();
  });
});

describe('ArtifactsPage 下载反馈', () => {
  it('下载成功只提示成功，不弹错误 toast', async () => {
    const successSpy = vi
      .spyOn(message, 'success')
      .mockImplementation((() => undefined) as never);
    const errorSpy = vi
      .spyOn(message, 'error')
      .mockImplementation((() => undefined) as never);

    render(
      <MemoryRouter initialEntries={['/artifacts']}>
        <ArtifactsPage />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /下载/ }));

    await waitFor(() =>
      expect(artifactsApi.downloadArtifact).toHaveBeenCalledWith(
        ROW.executionId,
        ROW.name,
      ),
    );
    expect(successSpy).toHaveBeenCalledWith('已开始下载');
    expect(errorSpy).not.toHaveBeenCalled();
  });

  // 反证：修复前本页下载按钮无 loading/disabled、handler 无闸门，同一 tick 的两次
  // 点击会飞出两个请求（同页 ArtifactsList/PreviewModal 都有 busy 闸门，唯独本页漏了）。
  it('同一行连点两次只发一次下载请求（同步闸门挡住同一 tick 的第二击）', async () => {
    let releaseFirst!: () => void;
    vi.mocked(artifactsApi.downloadArtifact).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        releaseFirst = resolve;
      }),
    );

    render(
      <MemoryRouter initialEntries={['/artifacts']}>
        <ArtifactsPage />
      </MemoryRouter>,
    );
    const btn = await screen.findByRole('button', { name: /下载/ });

    fireEvent.click(btn);
    // 第一发尚未 settle，第二击必须被同步闸门短路
    fireEvent.click(btn);

    expect(artifactsApi.downloadArtifact).toHaveBeenCalledTimes(1);

    await act(async () => {
      releaseFirst();
    });
  });

  it('client 已打标并弹具体错误时，页面 catch 不再补泛化 toast', async () => {
    const specific = '产物对象已被清理';
    const errorSpy = vi
      .spyOn(message, 'error')
      .mockImplementation((() => undefined) as never);
    // 模拟 client 拦截器已经弹出的那一条具体提示
    message.error(specific, 4);
    vi.mocked(artifactsApi.downloadArtifact).mockRejectedValueOnce({
      __toastedByClient: true,
      message: specific,
      errorCode: 'ARTIFACT_OBJECT_GONE',
    });

    render(
      <MemoryRouter initialEntries={['/artifacts']}>
        <ArtifactsPage />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /下载/ }));

    await waitFor(() =>
      expect(artifactsApi.downloadArtifact).toHaveBeenCalledWith(
        ROW.executionId,
        ROW.name,
      ),
    );
    // 让 reject 的 catch 微任务跑完，再断言没有追加 toast
    await Promise.resolve();
    await Promise.resolve();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(specific, 4);
    expect(errorSpy).not.toHaveBeenCalledWith('产物下载失败');
  });
});

describe('ArtifactsPage 预览弹窗跨行状态', () => {
  it('关闭上一行下载中再打开下一行：下载按钮不被上一行的 loading 卡死', async () => {
    // 反证口径（修复前必红）：ArtifactPreviewModal 是常驻组件，其 downloading
    // state 不随 row 变化/关闭重置。上一行下载在途时关闭弹窗再打开下一行，
    // footer 下载按钮仍带 ant-btn-loading，handleDownload 的 !downloading 闸门
    // 直接 return —— 下一行无法下载（大文件下载期间可无限期阻断）。
    const ROW2 = { ...ROW, id: 'row-2', name: 'second.txt' };
    vi.mocked(useArtifactsIndex).mockReturnValue({
      data: envelope([ROW, ROW2], 2),
      isLoading: false,
      isFetching: false,
      isError: false,
      error: null,
      refetch,
    } as never);
    let releaseFirst!: () => void;
    vi.mocked(artifactsApi.downloadArtifact)
      .mockReset()
      .mockReturnValueOnce(new Promise<void>((resolve) => { releaseFirst = resolve; }))
      .mockResolvedValue(undefined);

    render(
      <MemoryRouter initialEntries={['/artifacts']}>
        <ArtifactsPage />
      </MemoryRouter>,
    );

    const previewButtons = await screen.findAllByRole('button', { name: /预览/ });
    fireEvent.click(previewButtons[0]!);
    await waitFor(() => expect(document.querySelector('.ant-modal-title')?.textContent).toBe('report.csv'));
    fireEvent.click(document.querySelector('.ant-modal-footer button') as HTMLElement);
    await waitFor(() => expect(artifactsApi.downloadArtifact).toHaveBeenCalledTimes(1));

    fireEvent.click(document.querySelector('.ant-modal-close') as HTMLElement);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });

    fireEvent.click(previewButtons[1]!);
    await waitFor(() => expect(document.querySelector('.ant-modal-title')?.textContent).toBe('second.txt'));
    const nextDownload = document.querySelector('.ant-modal-footer button') as HTMLButtonElement;
    expect(nextDownload.className).not.toContain('ant-btn-loading');
    fireEvent.click(nextDownload);
    await waitFor(() =>
      expect(artifactsApi.downloadArtifact).toHaveBeenLastCalledWith(
        ROW2.executionId,
        ROW2.name,
      ),
    );
    await act(async () => { releaseFirst(); });
  });

  it('切换行后旧预览请求返回不覆盖新行内容（取消/序号守卫）', async () => {
    // 零改动审计点：ArtifactPreviewModal 用 effect cleanup 的 cancelled +
    // AbortController 守卫；本用例让旧请求晚于新行返回，断言新行内容不被覆盖。
    const ROW2 = { ...ROW, id: 'row-2', name: 'second.txt' };
    vi.mocked(useArtifactsIndex).mockReturnValue({
      data: envelope([ROW, ROW2], 2),
      isLoading: false,
      isFetching: false,
      isError: false,
      error: null,
      refetch,
    } as never);
    let releaseOld!: (value: unknown) => void;
    vi.mocked(artifactsApi.previewArtifact)
      .mockReset()
      .mockReturnValueOnce(new Promise((resolve) => { releaseOld = resolve; }) as never)
      .mockResolvedValueOnce({
        kind: 'text',
        content: 'NEW-CONTENT',
        mimeType: 'text/plain',
        name: 'second.txt',
        size: 11,
        truncated: false,
      } as never);

    render(
      <MemoryRouter initialEntries={['/artifacts']}>
        <ArtifactsPage />
      </MemoryRouter>,
    );
    const previewButtons = await screen.findAllByRole('button', { name: /预览/ });
    fireEvent.click(previewButtons[0]!);
    fireEvent.click(document.querySelector('.ant-modal-close') as HTMLElement);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
    fireEvent.click(previewButtons[1]!);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(document.querySelector('.ant-modal-body')?.textContent).toContain('NEW-CONTENT');

    await act(async () => {
      releaseOld({
        kind: 'text',
        content: 'OLD-CONTENT',
        mimeType: 'text/plain',
        name: 'report.csv',
        size: 11,
        truncated: false,
      });
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    expect(document.querySelector('.ant-modal-body')?.textContent).not.toContain('OLD-CONTENT');
  });
});

describe('ArtifactsPage 空态', () => {
  it('无产物渲染空态解释，不整页白屏', async () => {
    vi.mocked(useArtifactsIndex).mockReturnValue({
      data: envelope([], 0),
      isLoading: false,
      isError: false,
      error: null,
      refetch,
    } as never);
    render(
      <MemoryRouter initialEntries={['/artifacts']}>
        <ArtifactsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/还没有任何执行产物/)).toBeTruthy();
    expect(screen.queryByText(/当前页无数据/)).toBeNull();
  });
});

describe('ArtifactsPage 错误态', () => {
  it('接口失败渲染 StateError，重试重新拉取', async () => {
    vi.mocked(useArtifactsIndex).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error('网关超时'),
      refetch,
    } as never);
    render(
      <MemoryRouter initialEntries={['/artifacts']}>
        <ArtifactsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByTestId('state-error')).toBeTruthy();
    fireEvent.click(screen.getByText('重试'));
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
  });
});

describe('ArtifactsPage URL 预填', () => {
  it('深链 ?taskId=t-1 把 taskId 带入索引查询', async () => {
    render(
      <MemoryRouter initialEntries={['/artifacts?taskId=t-1']}>
        <ArtifactsPage />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(useArtifactsIndex).toHaveBeenCalledWith(
        expect.objectContaining({ taskId: 't-1' }),
      );
    });
  });

  it('深链 ?applicationId=app-1 把 applicationId 带入索引查询', async () => {
    render(
      <MemoryRouter initialEntries={['/artifacts?applicationId=app-1']}>
        <ArtifactsPage />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(useArtifactsIndex).toHaveBeenCalledWith(
        expect.objectContaining({ applicationId: 'app-1' }),
      );
    });
  });

  it('深链 ?q=report&ext=csv 把关键字与类型带入索引查询', async () => {
    render(
      <MemoryRouter
        initialEntries={['/artifacts?q=report&ext=csv']}
      >
        <ArtifactsPage />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(useArtifactsIndex).toHaveBeenCalledWith(
        expect.objectContaining({ q: 'report', ext: 'csv' }),
      );
    });
  });

  it('深链 ?from/to 时间闭区间带入索引查询', async () => {
    render(
      <MemoryRouter
        initialEntries={[
          '/artifacts?from=2026-11-01T00:00:00.000Z&to=2026-11-15T23:59:59.999Z',
        ]}
      >
        <ArtifactsPage />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(useArtifactsIndex).toHaveBeenCalledWith(
        expect.objectContaining({
          from: '2026-11-01T00:00:00.000Z',
          to: '2026-11-15T23:59:59.999Z',
        }),
      );
    });
  });

  it('分页总数读信封真实 total，不靠本页行数推断', async () => {
    vi.mocked(useArtifactsIndex).mockReturnValue({
      data: envelope([ROW], 37),
      isLoading: false,
      isError: false,
      error: null,
      refetch,
    } as never);
    render(
      <MemoryRouter initialEntries={['/artifacts']}>
        <ArtifactsPage />
      </MemoryRouter>,
    );
    // showTotal 文案携带真实过滤后总数 37
    expect(await screen.findByText('共 37 条')).toBeTruthy();
  });
});

describe('ArtifactsPage 移动端分页 / 更新中', () => {
  it('移动卡片列表渲染同一套 Pagination + showTotal，可翻到第 2 页', async () => {
    vi.mocked(useIsMobile).mockReturnValue(true);
    const rows = Array.from({ length: 20 }, (_, i) => ({
      ...ROW, id: `row-${i}`, name: `artifact-${i}.csv`,
    }));
    vi.mocked(useArtifactsIndex).mockReturnValue({
      data: envelope(rows, 37),
      isLoading: false, isFetching: false, isError: false, error: null, refetch,
    } as never);
    render(
      <MemoryRouter initialEntries={['/artifacts']}>
        <ArtifactsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('共 37 条')).toBeTruthy();
    const page2 = document.querySelector('.ant-pagination-item-2') as HTMLElement;
    expect(page2).toBeTruthy();
    fireEvent.click(page2.querySelector('a') ?? page2);
    await waitFor(() =>
      expect(useArtifactsIndex).toHaveBeenCalledWith(expect.objectContaining({ page: 2 })),
    );
  });

  it('筛选/翻页期间 isFetching 驱动 loading，保留旧结果同时提示更新中', async () => {
    vi.mocked(useArtifactsIndex).mockReturnValue({
      data: envelope([ROW], 1),
      isLoading: false, isFetching: true, isError: false, error: null, refetch,
    } as never);
    render(
      <MemoryRouter initialEntries={['/artifacts']}>
        <ArtifactsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('report.csv')).toBeTruthy();
    expect(document.querySelector('.ant-spin-spinning')).toBeTruthy();
  });
});

// ─── 页码越界 / pageSize 钳制（C 组审计真栈 P2-2、P2-3）────────────────────
//
// 真栈缺陷：库里 total=25 时打开 `/artifacts?page=999`，后端如实返回
// `items=[] / total=25 / totalPages=2`；旧代码空态只看 hasFilters（此处为空）
// ⇒ 显示「还没有任何执行产物」+「共 25 条」同屏矛盾，且分页器只在
// `list.length > 0` 时渲染 ⇒ 没有回退入口。`?pageSize=999` 则会被原样发给后端
// 触发英文校验错误。本组钉移动端越界态、桌面端自动钳制与 pageSize 钳制。
describe('ArtifactsPage 页码越界与 pageSize 钳制', () => {
  function renderArtifactsRouter(initialEntry: string) {
    const router = createMemoryRouter(
      [{ path: '/artifacts', element: <ArtifactsPage /> }],
      { initialEntries: [initialEntry] },
    );
    render(<RouterProvider router={router} />);
    return router;
  }

  it('移动端 ?page=999：显示「当前页无数据」+「回到第一页」，不谎报空库', async () => {
    // 反证口径（修复前的旧代码上必红）：
    //   · 旧 renderEmpty 只看 hasFilters（此用例无筛选）⇒ 固定渲染
    //     `artifactLibrary.empty.desc`「还没有任何执行产物」；
    //   · 旧 Pagination 只在 list.length > 0 时渲染 ⇒ 越界页没有「回到第一页」按钮。
    //   故下面「含越界文案 / 不含空库文案 / 点击后回第 1 页并出现产物」三条
    //   在旧代码上分别红在第 1、2、3 条（第 3 条连按钮都取不到）。
    vi.mocked(useIsMobile).mockReturnValue(true);
    vi.mocked(useArtifactsIndex).mockImplementation((query) => {
      const page = (query as { page?: number }).page ?? 1;
      return {
        data: page === 999 ? envelope([], 25) : envelope([ROW], 25),
        isLoading: false,
        isFetching: false,
        isError: false,
        error: null,
        refetch,
      } as never;
    });
    const router = renderArtifactsRouter('/artifacts?page=999');

    expect(await screen.findByText('当前页无数据（共 25 条产物）')).toBeTruthy();
    expect(screen.queryByText(/还没有任何执行产物/)).toBeNull();
    // 分页器越界页也渲染，总数仍在页脚
    expect(screen.getByText('共 25 条')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '回到第一页' }));
    expect(await screen.findByText('report.csv')).toBeTruthy();
    await waitFor(() =>
      expect(useArtifactsIndex).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1 }),
      ),
    );
    // URL 同步既有语义：回到默认第 1 页即删除 page 参数
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });

  it('桌面端 ?page=999：数据到达后按 totalPages 钳制到末页，最终显示产物行', async () => {
    // 反证口径（旧代码必红）：旧代码没有 totalPages 钳制 effect，分页器又因
    // list.length === 0 不渲染 ⇒ useArtifactsIndex 永远停在 page=999，页面只有
    //「还没有任何执行产物」；本用例断言最后一次请求 page=2 且产物行可见。
    vi.mocked(useIsMobile).mockReturnValue(false);
    vi.mocked(useArtifactsIndex).mockImplementation((query) => {
      const page = (query as { page?: number }).page ?? 1;
      return {
        data: page === 999 ? envelope([], 25) : envelope([ROW], 25),
        isLoading: false,
        isFetching: false,
        isError: false,
        error: null,
        refetch,
      } as never;
    });
    const router = renderArtifactsRouter('/artifacts?page=999');

    expect(await screen.findByText('report.csv')).toBeTruthy();
    await waitFor(() =>
      expect(useArtifactsIndex).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2 }),
      ),
    );
    expect(screen.queryByText(/还没有任何执行产物/)).toBeNull();
    // 钳制后 URL 同步为 ?page=2（非默认页保留）
    await waitFor(() => expect(router.state.location.search).toBe('?page=2'));
  });

  it('真·空库（total=0）仍显示原空态，不误判为越界', async () => {
    vi.mocked(useArtifactsIndex).mockReturnValue({
      data: envelope([], 0),
      isLoading: false,
      isFetching: false,
      isError: false,
      error: null,
      refetch,
    } as never);
    renderArtifactsRouter('/artifacts');

    expect(await screen.findByText(/还没有任何执行产物/)).toBeTruthy();
    expect(screen.queryByText(/当前页无数据/)).toBeNull();
    expect(screen.queryByRole('button', { name: '回到第一页' })).toBeNull();
  });

  it('真·空库 total=0 且 ?page=2：页码残留钳回第 1 页，URL 清掉 page', async () => {
    // 反证口径（旧代码必红）：后端 paginate 对 total=0 返回 totalPages=0，
    // 旧钳制条件 `totalPages >= 1` 不成立 ⇒ page=2 原样留在请求与地址栏。
    vi.mocked(useArtifactsIndex).mockImplementation((query) => ({
      data: {
        items: [],
        total: 0,
        page: (query as { page?: number }).page ?? 1,
        pageSize: 20,
        totalPages: 0,
      },
      isLoading: false,
      isFetching: false,
      isError: false,
      error: null,
      refetch,
    }) as never);
    const router = renderArtifactsRouter('/artifacts?page=2');

    expect(await screen.findByText(/还没有任何执行产物/)).toBeTruthy();
    await waitFor(() => expect(router.state.location.search).toBe(''));
    await waitFor(() =>
      expect(useArtifactsIndex).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1 }),
      ),
    );
  });

  it('筛选无匹配（total=0）仍走 noMatch + 清除筛选，不误判为越界', async () => {
    vi.mocked(useArtifactsIndex).mockReturnValue({
      data: envelope([], 0),
      isLoading: false,
      isFetching: false,
      isError: false,
      error: null,
      refetch,
    } as never);
    renderArtifactsRouter('/artifacts?q=不存在');

    expect(await screen.findByText(/该筛选条件下没有产物/)).toBeTruthy();
    // 工具条与空态各有一个「清除筛选」入口（既有行为不变）
    expect(screen.getAllByRole('button', { name: '清除筛选' }).length).toBeGreaterThan(0);
    expect(screen.queryByText(/当前页无数据/)).toBeNull();
  });

  it('深链 ?pageSize=999 钳制回 20，不把非法值发给后端', async () => {
    // 反证口径（旧代码必红）：旧 setter 直接 setPageSize(Number(v))，
    // ?pageSize=999 会被原样带进 useArtifactsIndex 查询（后端 400）。
    vi.mocked(useArtifactsIndex).mockReturnValue({
      data: envelope([ROW], 1),
      isLoading: false,
      isFetching: false,
      isError: false,
      error: null,
      refetch,
    } as never);
    const router = renderArtifactsRouter('/artifacts?pageSize=999');

    expect(await screen.findByText('report.csv')).toBeTruthy();
    const calls = vi.mocked(useArtifactsIndex).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    expect(
      calls.every(([query]) => (query as { pageSize?: number }).pageSize === 20),
    ).toBe(true);
    // 非法值归一后等于默认值，URL 不再保留 pageSize
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });
});

// ─── 深链首屏：筛选必须从第一帧进入查询，不能先发无过滤请求 ───────────────
describe('ArtifactsPage 深链首屏筛选', () => {
  function renderDeepLink(initialEntry: string) {
    const router = createMemoryRouter(
      [{ path: '/artifacts', element: <ArtifactsPage /> }],
      { initialEntries: [initialEntry] },
    );
    render(<RouterProvider router={router} />);
    return router;
  }

  it('首帧查询即带全部深链筛选（applicationId/taskId/q/from/to/ext/page/pageSize）', async () => {
    // 反证口径（修复前必红）：筛选 state 全部 useState 空初始化，首帧只会发
    // {page,pageSize}；筛选由 useUrlStateSync 的 effect 在挂载后才回填，第二次
    // 请求才带 taskId 等。这里断言「第一次调用」就必须带全部参数。
    vi.mocked(useArtifactsIndex).mockReturnValue({
      data: envelope([ROW], 100),
      isLoading: false,
      isFetching: false,
      isError: false,
      error: null,
      refetch,
    } as never);

    renderDeepLink(
      '/artifacts?applicationId=app-1&taskId=t-1&q=report&ext=csv&from=2026-11-01T00%3A00%3A00.000Z&to=2026-11-15T23%3A59%3A59.999Z&page=2&pageSize=10',
    );

    await waitFor(() => expect(useArtifactsIndex).toHaveBeenCalled());
    expect(vi.mocked(useArtifactsIndex).mock.calls[0]![0]).toEqual({
      page: 2,
      pageSize: 10,
      applicationId: 'app-1',
      taskId: 't-1',
      q: 'report',
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-11-15T23:59:59.999Z',
      ext: 'csv',
    });
  });

  it('未过滤首帧的 total 不会把深链页码钳走（?page=3&taskId=t-1 保持第 3 页）', async () => {
    // 反证口径（修复前必红）：首帧无 taskId 的请求先返回 total=10（1 页），
    // 桌面端越界 effect 把 page 3 钳成 1；随后带 taskId 的请求只能从第 1 页重发，
    // 用户的深链页码被无过滤响应静默改写。修复后首帧即带 taskId，total=100
    //（5 页）不会触发钳位。
    vi.mocked(useArtifactsIndex).mockImplementation((query) => {
      const q = query as { taskId?: string };
      return {
        data: q.taskId ? envelope([ROW], 100) : envelope([], 10),
        isLoading: false,
        isFetching: false,
        isError: false,
        error: null,
        refetch,
      } as never;
    });
    const router = renderDeepLink('/artifacts?page=3&taskId=t-1');

    expect(await screen.findByText('report.csv')).toBeTruthy();
    await waitFor(() =>
      expect(useArtifactsIndex).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 3, taskId: 't-1' }),
      ),
    );
    expect(router.state.location.search).toBe('?page=3&taskId=t-1');
    expect(
      vi.mocked(useArtifactsIndex).mock.calls.every(
        ([query]) => (query as { taskId?: string }).taskId === 't-1',
      ),
    ).toBe(true);
  });

  it('浏览器前进/后退把筛选写回查询并保留 URL', async () => {
    // 零改动审计点：useUrlStateSync 的 URL→state 方向。仅 use 层手动验证，
    // 本用例固化「后退回旧筛选」这一用户路径。
    const router = renderDeepLink('/artifacts?taskId=t-1');
    await waitFor(() =>
      expect(useArtifactsIndex).toHaveBeenCalledWith(
        expect.objectContaining({ taskId: 't-1' }),
      ),
    );
    await act(async () => { await router.navigate('/artifacts?taskId=t-2'); });
    await waitFor(() =>
      expect(useArtifactsIndex).toHaveBeenCalledWith(
        expect.objectContaining({ taskId: 't-2' }),
      ),
    );
    await act(async () => { await router.navigate(-1); });
    await waitFor(() =>
      expect(useArtifactsIndex).toHaveBeenLastCalledWith(
        expect.objectContaining({ taskId: 't-1' }),
      ),
    );
    expect(router.state.location.search).toBe('?taskId=t-1');
  });

  it('清除筛选：查询回到第 1 页且不带任何筛选，URL 同步清空', async () => {
    // 零改动审计点：clearAllFilters 同时清 6 个筛选并 resetPage；URL 由
    // useUrlStateSync 回写为无查询串。
    vi.mocked(useArtifactsIndex).mockReturnValue({
      data: envelope([ROW], 100),
      isLoading: false,
      isFetching: false,
      isError: false,
      error: null,
      refetch,
    } as never);
    const router = renderDeepLink('/artifacts?q=report&ext=csv&page=2');
    await waitFor(() =>
      expect(useArtifactsIndex).toHaveBeenCalledWith(
        expect.objectContaining({ q: 'report', ext: 'csv', page: 2 }),
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    await waitFor(() => {
      const calls = vi.mocked(useArtifactsIndex).mock.calls;
      const last = calls[calls.length - 1]![0] as {
        page?: number;
        q?: string;
        ext?: string;
      };
      expect(last.page).toBe(1);
      expect(last.q).toBeUndefined();
      expect(last.ext).toBeUndefined();
    });
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });
});

// ─── 深链非法筛选：非法值不得进入请求（否则后端 400，页面只剩错误态）────────
describe('ArtifactsPage 深链非法筛选校验', () => {
  function renderDeepLink(initialEntry: string) {
    const router = createMemoryRouter(
      [{ path: '/artifacts', element: <ArtifactsPage /> }],
      { initialEntries: [initialEntry] },
    );
    render(<RouterProvider router={router} />);
    return router;
  }

  /**
   * 把「后端 400」如实模拟成 isError：非法值一旦进入请求，页面就会进错误态。
   * 这是本组用例的反证口径——修复前首帧会把 from/ext/q 原样下推，直接红。
   */
  function mockBackendRejectsInvalidFilters() {
    vi.mocked(useArtifactsIndex).mockImplementation((query) => {
      const { from, to, ext, q } = query;
      const reversedRange = Boolean(
        from && to && Date.parse(from) > Date.parse(to),
      );
      const invalid =
        from === 'not-a-date' ||
        to === 'not-a-date' ||
        ext === 'exe' ||
        (q?.length ?? 0) > 100 ||
        reversedRange;
      return {
        data: invalid ? undefined : envelope([ROW], 1),
        isLoading: false,
        isFetching: false,
        isError: invalid,
        error: invalid ? new Error('400 VALIDATION_FAILED') : null,
        refetch,
      } as never;
    });
  }

  it('?from=not-a-date&ext=exe&q=<101> 首帧请求即丢弃非法值，不进入 400 错误态', async () => {
    mockBackendRejectsInvalidFilters();
    const router = renderDeepLink(
      `/artifacts?from=not-a-date&ext=exe&q=${'x'.repeat(101)}`,
    );

    expect(await screen.findByText('report.csv')).toBeTruthy();
    expect(screen.queryByTestId('state-error')).toBeNull();

    const first = vi.mocked(useArtifactsIndex).mock.calls[0]![0];
    expect(first.from).toBeUndefined();
    expect(first.to).toBeUndefined();
    expect(first.ext).toBeUndefined();
    expect(first.q).toBeUndefined();
    // 非法参数不留在地址栏（state 归一为默认值后由 useUrlStateSync 清掉）
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });

  it('非法深链筛选有可见提示，点名被忽略的参数', async () => {
    mockBackendRejectsInvalidFilters();
    renderDeepLink(`/artifacts?from=not-a-date&ext=exe&q=${'x'.repeat(101)}`);

    const notice = await screen.findByTestId('artifacts-invalid-deep-link');
    expect(notice.textContent).toContain('from');
    expect(notice.textContent).toContain('ext');
    expect(notice.textContent).toContain('q');
  });

  it('合法值仍保留：只丢弃非法 from，to/ext/q 照常下推', async () => {
    mockBackendRejectsInvalidFilters();
    renderDeepLink(
      '/artifacts?from=not-a-date&to=2026-11-15T23%3A59%3A59.999Z&ext=csv&q=report',
    );

    await waitFor(() => expect(useArtifactsIndex).toHaveBeenCalled());
    const first = vi.mocked(useArtifactsIndex).mock.calls[0]![0];
    expect(first.from).toBeUndefined();
    expect(first.to).toBe('2026-11-15T23:59:59.999Z');
    expect(first.ext).toBe('csv');
    expect(first.q).toBe('report');
  });

  it('反序 from>to：首帧请求不带二者、页面不出 state-error、提示可见', async () => {
    // 反证口径（旧代码必红）：旧实现逐字段校验都合法，From>To 原样下推，
    // 后端 artifacts.service 明确拒绝反序区间 ⇒ 首帧进 400 错误态。
    mockBackendRejectsInvalidFilters();
    const router = renderDeepLink(
      '/artifacts?from=2026-12-01T00%3A00%3A00Z&to=2026-11-01T00%3A00%3A00Z',
    );

    expect(await screen.findByText('report.csv')).toBeTruthy();
    expect(screen.queryByTestId('state-error')).toBeNull();

    const first = vi.mocked(useArtifactsIndex).mock.calls[0]![0];
    expect(first.from).toBeUndefined();
    expect(first.to).toBeUndefined();

    const notice = await screen.findByTestId('artifacts-invalid-deep-link');
    expect(notice.textContent).toContain('from');
    expect(notice.textContent).toContain('to');
    // 反序区间整体从地址栏清掉
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });

  it('非法日历日期 2026-02-30 按后端同口径丢弃（Date.parse 会静默归一化）', async () => {
    mockBackendRejectsInvalidFilters();
    renderDeepLink('/artifacts?from=2026-02-30T00%3A00%3A00.000Z');

    await waitFor(() => expect(useArtifactsIndex).toHaveBeenCalled());
    expect(vi.mocked(useArtifactsIndex).mock.calls[0]![0].from).toBeUndefined();
    expect(await screen.findByTestId('artifacts-invalid-deep-link')).toBeTruthy();
  });

  it('后端会 400 的 ISO 变体（小写 t、24:00）也丢弃', async () => {
    mockBackendRejectsInvalidFilters();
    renderDeepLink(
      '/artifacts?from=2026-11-01t00%3A00%3A00Z&to=2026-11-01T24%3A00%3A00Z',
    );

    await waitFor(() => expect(useArtifactsIndex).toHaveBeenCalled());
    const first = vi.mocked(useArtifactsIndex).mock.calls[0]![0];
    expect(first.from).toBeUndefined();
    expect(first.to).toBeUndefined();
    expect(await screen.findByTestId('artifacts-invalid-deep-link')).toBeTruthy();
  });

  it('小写 z 的合法 ISO 保留（后端 validator 接受）', async () => {
    renderDeepLink('/artifacts?from=2026-11-01T00%3A00%3A00z');

    await waitFor(() => expect(useArtifactsIndex).toHaveBeenCalled());
    expect(vi.mocked(useArtifactsIndex).mock.calls[0]![0].from).toBe(
      '2026-11-01T00:00:00z',
    );
    expect(screen.queryByTestId('artifacts-invalid-deep-link')).toBeNull();
  });

  it('基本式日期 20261101 接受并归一为扩展式（Date.parse 不认基本式）', async () => {
    renderDeepLink('/artifacts?from=20261101&to=20261115');

    await waitFor(() => expect(useArtifactsIndex).toHaveBeenCalled());
    const first = vi.mocked(useArtifactsIndex).mock.calls[0]![0];
    // 归一后两端都能被 Date.parse/后端 new Date 解析；原样下发会让 service 400。
    expect(first.from).toBe('2026-11-01');
    expect(first.to).toBe('2026-11-15');
    expect(screen.queryByTestId('artifacts-invalid-deep-link')).toBeNull();
  });

  it('无分钟偏移 +08 补成 +08:00 后接受（Date.parse 只认扩展偏移）', async () => {
    renderDeepLink(
      '/artifacts?from=2026-11-01T00%3A00%3A00.000%2B08&to=2026-11-15T23%3A59%3A59.999%2B08',
    );

    await waitFor(() => expect(useArtifactsIndex).toHaveBeenCalled());
    const first = vi.mocked(useArtifactsIndex).mock.calls[0]![0];
    expect(first.from).toBe('2026-11-01T00:00:00.000+08:00');
    expect(first.to).toBe('2026-11-15T23:59:59.999+08:00');
    expect(screen.queryByTestId('artifacts-invalid-deep-link')).toBeNull();
  });

  it('24:00 仍丢弃（validator 形状放行但 JS 会归一成次日，前端 fail-closed）', async () => {
    renderDeepLink('/artifacts?from=2026-11-01T24%3A00');

    await waitFor(() => expect(useArtifactsIndex).toHaveBeenCalled());
    expect(vi.mocked(useArtifactsIndex).mock.calls[0]![0].from).toBeUndefined();
    expect(await screen.findByTestId('artifacts-invalid-deep-link')).toBeTruthy();
  });

  it('基本式日期反序 from>to：归一后仍整体丢弃', async () => {
    renderDeepLink('/artifacts?from=20261115&to=20261101');

    await waitFor(() => expect(useArtifactsIndex).toHaveBeenCalled());
    const first = vi.mocked(useArtifactsIndex).mock.calls[0]![0];
    expect(first.from).toBeUndefined();
    expect(first.to).toBeUndefined();
    const notice = await screen.findByTestId('artifacts-invalid-deep-link');
    expect(notice.textContent).toContain('from');
    expect(notice.textContent).toContain('to');
  });

  it('ext 大小写/空白按后端 Transform 归一后再判白名单（CSV → csv）', async () => {
    renderDeepLink('/artifacts?ext=%20CSV%20');

    await waitFor(() => expect(useArtifactsIndex).toHaveBeenCalled());
    expect(vi.mocked(useArtifactsIndex).mock.calls[0]![0].ext).toBe('csv');
    expect(screen.queryByTestId('artifacts-invalid-deep-link')).toBeNull();
  });

  it('全部合法时不显示非法提示', async () => {
    renderDeepLink(
      '/artifacts?q=report&ext=csv&from=2026-11-01T00%3A00%3A00.000Z&to=2026-11-15T23%3A59%3A59.999Z',
    );

    await waitFor(() => expect(useArtifactsIndex).toHaveBeenCalled());
    expect(screen.queryByTestId('artifacts-invalid-deep-link')).toBeNull();
  });
});

// ─── 后端 @Max(10000) 页号上限：深链 ?page=99999 不得把 400 引到页面 ───────
describe('ArtifactsPage page 深链上限（后端 @Max(10000)）', () => {
  function renderDeepLink(initialEntry: string) {
    const router = createMemoryRouter(
      [{ path: '/artifacts', element: <ArtifactsPage /> }],
      { initialEntries: [initialEntry] },
    );
    render(<RouterProvider router={router} />);
    return router;
  }
  const pagesOfCalls = () =>
    vi.mocked(useArtifactsIndex).mock.calls.map(
      ([query]) => (query as { page?: number }).page ?? 1,
    );

  it('?page=99999 → 首帧查询 page=10000，全程无 >10000 请求', async () => {
    // 反证口径（旧代码必红）：旧 initialPage 与 URL→state setter 只有 `>0`
    // 校验，?page=99999 会原样进入 useArtifactsIndex 查询，真栈后端随即 400。
    vi.mocked(useArtifactsIndex).mockReturnValue({
      data: envelope([ROW], 20 * 20),
      isLoading: false,
      isFetching: false,
      isError: false,
      error: null,
      refetch,
    } as never);
    renderDeepLink('/artifacts?page=99999');

    expect(await screen.findByText('report.csv')).toBeTruthy();
    // 等 URL→state effect 与可能的二次请求落定：旧代码会原样发 99999。
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });

    expect(pagesOfCalls().length).toBeGreaterThan(0);
    expect(pagesOfCalls()[0]).toBe(10000);
    expect(pagesOfCalls().every((p) => p <= 10000)).toBe(true);
  });
});
