/**
 * W49-2-UI：企业统一交付物中心面板（ArtifactHubPanel）单测。
 *
 * 覆盖：
 *  - 顶部三源统计卡（全部 / 定时任务执行 / 数字员工交付物 / 会话附件）计数展示与点击切换来源过滤；
 *  - 格式胶囊过滤（CSV/Markdown/HTML/Diff/JSON/Code/Image）+ 关键字搜索 + 「仅看我的」开关 + 卡片网格/表格双视图；
 *  - 溯源深链直达原任务执行 / 原工作台会话（阻止事件冒泡，不误开预览抽屉）；
 *  - 一键打开内嵌 ArtifactRichViewer 的预览抽屉（调 /api/artifacts/hub/preview，覆盖 CSV/Markdown/脱敏提示/下载/上下项切换/失败重试）；
 *  - 加载骨架、全局空态、筛选空态一键重置、部分来源降级提示与列表加载错误重试；
 *  - 内置中英双语切换、AntD 6 暗色主题兼容、移动端单列响应、prefers-reduced-motion 与零 transition: all 守卫。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConfigProvider, theme } from 'antd';
import { MemoryRouter } from 'react-router-dom';
import { setLanguage } from '../i18n';
import {
  artifactHubApi,
  type ArtifactHubListResponse,
  type ArtifactHubPreviewResponse,
  type ArtifactHubStatsResponse,
  type UnifiedArtifactItem,
} from '../api/artifactHub';
import ArtifactHubPanel from '../pages/artifacts/ArtifactHubPanel';

vi.mock('../api/artifactHub', () => ({
  ARTIFACT_HUB_SOURCES: [
    'task_execution',
    'employee_deliverable',
    'session_attachment',
  ],
  ARTIFACT_HUB_FORMATS: [
    'csv',
    'markdown',
    'html',
    'diff',
    'json',
    'code',
    'image',
    'other',
  ],
  ARTIFACT_HUB_DEFAULT_PAGE_SIZE: 24,
  ARTIFACT_HUB_PREVIEW_DEFAULT_MAX_BYTES: 262_144,
  artifactHubApi: {
    list: vi.fn(),
    stats: vi.fn(),
    preview: vi.fn(),
    download: vi.fn(),
  },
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
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

const SAMPLE_ITEMS: UnifiedArtifactItem[] = [
  {
    compositeId: 'task_execution:11111111-1111-4111-8111-111111111111',
    id: '11111111-1111-4111-8111-111111111111',
    source: 'task_execution',
    name: 'q4-sales.csv',
    displayPath: 'finance/q4-sales.csv',
    format: 'csv',
    mimeType: 'text/csv',
    sizeBytes: 2048,
    sha256: 'a'.repeat(64),
    provenance: {
      label: 'Q4 财务对账任务',
      taskId: 'task-finance-1',
      executionId: 'exec-finance-9',
      deepLink: '/tasks/task-finance-1/executions/exec-finance-9',
    },
    previewable: true,
    createdAt: '2026-12-25T08:30:00.000Z',
  },
  {
    compositeId: 'employee_deliverable:22222222-2222-4222-8222-222222222222',
    id: '22222222-2222-4222-8222-222222222222',
    source: 'employee_deliverable',
    name: 'incident-postmortem.md',
    displayPath: 'docs/incident-postmortem.md',
    format: 'markdown',
    mimeType: 'text/markdown',
    sizeBytes: null,
    sha256: 'b'.repeat(64),
    provenance: {
      label: '值班分析专员 · 告警复盘',
      employeeId: 'emp-ops-1',
      sessionId: 'sess-ops-88',
      turnSeq: 3,
      deepLink: '/agent-sessions?session=sess-ops-88',
    },
    previewable: true,
    createdAt: '2026-12-25T10:15:00.000Z',
  },
  {
    compositeId: 'session_attachment:33333333-3333-4333-8333-333333333333',
    id: '33333333-3333-4333-8333-333333333333',
    source: 'session_attachment',
    name: 'hotfix.diff',
    displayPath: 'hotfix.diff',
    format: 'diff',
    mimeType: 'text/x-diff',
    sizeBytes: 1280,
    sha256: 'c'.repeat(64),
    provenance: {
      label: '网关故障排查会话',
      sessionId: 'sess-priv-77',
      deepLink: '/agent-sessions?session=sess-priv-77',
    },
    previewable: true,
    createdAt: '2026-12-25T11:45:00.000Z',
  },
];

const SAMPLE_STATS: ArtifactHubStatsResponse = {
  total: 12,
  bySource: {
    task_execution: 5,
    employee_deliverable: 4,
    session_attachment: 3,
  },
  byFormat: {
    csv: 2,
    markdown: 3,
    html: 1,
    diff: 2,
    json: 1,
    code: 1,
    image: 1,
    other: 1,
  },
  degradedSources: [],
};

function makeListResponse(
  items: UnifiedArtifactItem[] = SAMPLE_ITEMS,
  overrides: Partial<ArtifactHubListResponse> = {},
): ArtifactHubListResponse {
  return {
    items,
    list: items,
    total: items.length,
    page: 1,
    pageSize: 24,
    totalPages: items.length > 0 ? 1 : 0,
    degradedSources: [],
    ...overrides,
  };
}

function makeCsvPreview(): ArtifactHubPreviewResponse {
  const item = SAMPLE_ITEMS[0];
  return {
    compositeId: item.compositeId,
    id: item.id,
    source: item.source,
    name: item.name,
    displayPath: item.displayPath,
    format: item.format,
    formatOverride: null,
    mimeType: 'text/csv',
    kind: 'text',
    content: 'region,revenue\nAPAC,128000\nEMEA,94500',
    imageUrl: null,
    size: 42,
    sizeBytes: 42,
    truncated: false,
    redacted: false,
    sha256: item.sha256,
    downloadUrl: '/tasks/executions/exec-finance-9/artifacts/q4-sales.csv',
    notice: null,
    provenance: item.provenance,
    createdAt: item.createdAt,
  };
}

function makeDeliverablePreview(): ArtifactHubPreviewResponse {
  const item = SAMPLE_ITEMS[1];
  return {
    compositeId: item.compositeId,
    id: item.id,
    source: item.source,
    name: item.name,
    displayPath: item.displayPath,
    format: item.format,
    formatOverride: 'markdown',
    mimeType: 'text/markdown',
    kind: 'text',
    content: '# Incident Postmortem\n\nRoot cause resolved and verified.',
    imageUrl: null,
    size: 68,
    sizeBytes: null,
    truncated: false,
    redacted: true,
    sha256: item.sha256,
    downloadUrl: null,
    notice: '当前展示数字员工交付物变更摘要元数据。',
    provenance: item.provenance,
    createdAt: item.createdAt,
  };
}

function setupDefaultMocks() {
  vi.mocked(artifactHubApi.list).mockResolvedValue(makeListResponse());
  vi.mocked(artifactHubApi.stats).mockResolvedValue(SAMPLE_STATS);
  vi.mocked(artifactHubApi.preview).mockImplementation(async (query) => {
    if (query.source === 'employee_deliverable') return makeDeliverablePreview();
    return makeCsvPreview();
  });
  vi.mocked(artifactHubApi.download).mockResolvedValue(undefined);
}

function renderPanel(props?: Parameters<typeof ArtifactHubPanel>[0]) {
  return render(
    <MemoryRouter>
      <ArtifactHubPanel {...props} />
    </MemoryRouter>,
  );
}

beforeEach(async () => {
  vi.clearAllMocks();
  await act(async () => {
    await setLanguage('zh');
  });
  setupDefaultMocks();
});

afterEach(() => {
  cleanup();
});

describe('ArtifactHubPanel — 三源统计卡、多维筛选与双视图', () => {
  it('渲染顶部三源统计卡计数，并支持点击切换来源过滤（不污染统计桶计数）', async () => {
    renderPanel();

    await waitFor(() => {
      expect(screen.getByTestId('artifact-hub-source-count-all').textContent).toBe('12');
    });
    expect(screen.getByTestId('artifact-hub-source-count-task_execution').textContent).toBe('5');
    expect(screen.getByTestId('artifact-hub-source-count-employee_deliverable').textContent).toBe('4');
    expect(screen.getByTestId('artifact-hub-source-count-session_attachment').textContent).toBe('3');

    // 点击「定时任务执行」统计卡切换来源
    fireEvent.click(screen.getByTestId('artifact-hub-source-task_execution'));

    await waitFor(() => {
      expect(artifactHubApi.list).toHaveBeenLastCalledWith(
        expect.objectContaining({
          source: 'task_execution',
          page: 1,
        }),
        expect.any(AbortSignal),
      );
    });
    expect(
      screen.getByTestId('artifact-hub-source-task_execution').getAttribute('data-active'),
    ).toBe('true');

    // stats 请求不下推 source，确保其余来源卡计数不塌方为 0
    for (const [statsArg] of vi.mocked(artifactHubApi.stats).mock.calls) {
      expect(statsArg?.source).toBeUndefined();
    }

    // 切到「会话附件」再切回「全部」
    fireEvent.click(screen.getByTestId('artifact-hub-source-session_attachment'));
    await waitFor(() => {
      expect(artifactHubApi.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ source: 'session_attachment', page: 1 }),
        expect.any(AbortSignal),
      );
    });

    fireEvent.click(screen.getByTestId('artifact-hub-source-all'));
    await waitFor(() => {
      expect(artifactHubApi.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ source: 'all', page: 1 }),
        expect.any(AbortSignal),
      );
    });
  });

  it('支持格式胶囊过滤（CSV/Markdown/HTML/Diff/JSON/Code/Image）、关键字搜索与「仅看我的」开关', async () => {
    renderPanel();
    await screen.findByTestId(`artifact-hub-card-${SAMPLE_ITEMS[0].compositeId}`);

    // 验证七大核心格式胶囊均渲染
    for (const fmt of ['csv', 'markdown', 'html', 'diff', 'json', 'code', 'image']) {
      expect(screen.getByTestId(`artifact-hub-format-${fmt}`)).toBeTruthy();
    }

    // 点击 CSV 胶囊过滤
    fireEvent.click(screen.getByTestId('artifact-hub-format-csv'));
    await waitFor(() => {
      expect(artifactHubApi.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ format: 'csv', page: 1 }),
        expect.any(AbortSignal),
      );
    });

    // 再次点击 CSV 取消格式过滤
    fireEvent.click(screen.getByTestId('artifact-hub-format-csv'));
    await waitFor(() => {
      expect(artifactHubApi.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ format: undefined, page: 1 }),
        expect.any(AbortSignal),
      );
    });

    // 切换「仅看我的」开关，同时下推 list 与 stats
    fireEvent.click(screen.getByTestId('artifact-hub-mine-switch'));
    await waitFor(() => {
      expect(artifactHubApi.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ mine: true, page: 1 }),
        expect.any(AbortSignal),
      );
      expect(artifactHubApi.stats).toHaveBeenLastCalledWith(
        expect.objectContaining({ mine: true }),
        expect.any(AbortSignal),
      );
    });

    // 关键字搜索（回车立即触发）
    const searchInput = screen.getByTestId('artifact-hub-search');
    fireEvent.change(searchInput, { target: { value: 'sales' } });
    fireEvent.keyDown(searchInput, { key: 'Enter', code: 'Enter' });

    await waitFor(() => {
      expect(artifactHubApi.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: 'sales', mine: true, page: 1 }),
        expect.any(AbortSignal),
      );
      expect(artifactHubApi.stats).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: 'sales', mine: true }),
        expect.any(AbortSignal),
      );
    });
  });

  it('支持卡片网格 / 表格双视图切换，并展示准确溯源深链（点击不误开预览抽屉）', async () => {
    const onNavigate = vi.fn();
    renderPanel({ onNavigate });

    await screen.findByTestId('artifact-hub-grid');

    // 验证卡片视图中的任务执行与工作台会话溯源深链
    const execLink = screen.getByTestId(
      `artifact-hub-provenance-${SAMPLE_ITEMS[0].compositeId}`,
    ) as HTMLAnchorElement;
    expect(execLink.getAttribute('href')).toBe('/tasks/task-finance-1/executions/exec-finance-9');

    const sessLink = screen.getByTestId(
      `artifact-hub-provenance-${SAMPLE_ITEMS[1].compositeId}`,
    ) as HTMLAnchorElement;
    expect(sessLink.getAttribute('href')).toBe('/agent-sessions?session=sess-ops-88');

    // 点击溯源链接：调用 onNavigate 且不触发预览抽屉
    fireEvent.click(execLink);
    expect(onNavigate).toHaveBeenCalledWith(
      '/tasks/task-finance-1/executions/exec-finance-9',
      SAMPLE_ITEMS[0],
    );
    expect(artifactHubApi.preview).not.toHaveBeenCalled();

    // 切换至表格视图
    fireEvent.click(screen.getByText('表格'));
    await waitFor(() => {
      expect(screen.getByTestId('artifact-hub-table')).toBeTruthy();
    });
    const tableProvLink = screen.getByTestId(
      `artifact-hub-table-provenance-${SAMPLE_ITEMS[2].compositeId}`,
    ) as HTMLAnchorElement;
    expect(tableProvLink.getAttribute('href')).toBe('/agent-sessions?session=sess-priv-77');
  });
});

describe('ArtifactHubPanel — 内嵌 ArtifactRichViewer 预览抽屉', () => {
  it('一键打开预览抽屉调用 /api/artifacts/hub/preview，渲染 CSV、上下项切换、脱敏提示与下载', async () => {
    renderPanel();
    await screen.findByTestId(`artifact-hub-card-${SAMPLE_ITEMS[0].compositeId}`);

    fireEvent.click(screen.getByTestId(`artifact-hub-preview-btn-${SAMPLE_ITEMS[0].compositeId}`));

    await waitFor(() => {
      expect(artifactHubApi.preview).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'task_execution',
          id: SAMPLE_ITEMS[0].id,
        }),
        expect.any(AbortSignal),
      );
    });

    const viewer = await screen.findByTestId('artifact-rich-viewer');
    expect(viewer.getAttribute('data-artifact-format')).toBe('csv');

    // 触发下载原文件
    fireEvent.click(screen.getByTestId('artifact-hub-drawer-download'));
    await waitFor(() => {
      expect(artifactHubApi.download).toHaveBeenCalledWith(
        '/tasks/executions/exec-finance-9/artifacts/q4-sales.csv',
        'q4-sales.csv',
      );
    });

    // 切换至下一项（数字员工交付物 Markdown 摘要 + 脱敏提示）
    fireEvent.click(screen.getByTestId('artifact-hub-preview-next'));
    await waitFor(() => {
      expect(artifactHubApi.preview).toHaveBeenLastCalledWith(
        expect.objectContaining({
          source: 'employee_deliverable',
          id: SAMPLE_ITEMS[1].id,
        }),
        expect.any(AbortSignal),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('artifact-rich-viewer').getAttribute('data-artifact-format')).toBe(
        'markdown',
      );
    });
    expect(screen.getByTestId('artifact-hub-preview-redacted')).toBeTruthy();
    expect(screen.getByTestId('artifact-hub-preview-notice')).toBeTruthy();
  });

  it('预览请求失败时展示错误提示，点击重试可恢复渲染', async () => {
    vi.mocked(artifactHubApi.preview)
      .mockRejectedValueOnce(new Error('Preview service unavailable'))
      .mockResolvedValueOnce(makeCsvPreview());

    renderPanel();
    await screen.findByTestId(`artifact-hub-card-${SAMPLE_ITEMS[0].compositeId}`);

    fireEvent.click(screen.getByTestId(`artifact-hub-card-${SAMPLE_ITEMS[0].compositeId}`));

    await screen.findByTestId('artifact-hub-preview-error');
    expect(screen.getByText(/Preview service unavailable/)).toBeTruthy();

    fireEvent.click(screen.getByTestId('artifact-hub-preview-retry'));
    await waitFor(() => {
      expect(screen.getByTestId('artifact-rich-viewer').getAttribute('data-artifact-format')).toBe(
        'csv',
      );
    });
  });
});

describe('ArtifactHubPanel — 骨架屏、空态、降级与错误重试、双语与暗色主题', () => {
  it('首次加载展示骨架屏，全局空态与筛选空态重置、降级告警与列表错误重试均正常工作', async () => {
    let resolveList!: (v: ArtifactHubListResponse) => void;
    vi.mocked(artifactHubApi.list).mockImplementationOnce(
      () => new Promise<ArtifactHubListResponse>((r) => {
        resolveList = r;
      }),
    );

    renderPanel();
    expect(screen.getByTestId('artifact-hub-skeleton')).toBeTruthy();

    // 返回空列表 + 降级来源
    await act(async () => {
      resolveList(makeListResponse([], { degradedSources: ['session_attachment'] }));
    });
    await screen.findByTestId('artifact-hub-empty');
    expect(screen.getByTestId('artifact-hub-degraded-alert')).toBeTruthy();

    // 激活筛选后空列表展示筛选空态并可一键重置
    vi.mocked(artifactHubApi.list).mockResolvedValueOnce(makeListResponse([]));
    fireEvent.click(screen.getByTestId('artifact-hub-format-json'));
    await screen.findByTestId('artifact-hub-empty-filtered');

    vi.mocked(artifactHubApi.list).mockResolvedValueOnce(makeListResponse());
    fireEvent.click(screen.getByTestId('artifact-hub-reset-filters-btn'));
    await screen.findByTestId('artifact-hub-grid');

    // 列表加载失败展示 StateError，点击重试恢复
    vi.mocked(artifactHubApi.list)
      .mockRejectedValueOnce(new Error('Hub backend down'))
      .mockResolvedValueOnce(makeListResponse());

    fireEvent.click(screen.getByTestId('artifact-hub-refresh'));
    await screen.findByTestId('artifact-hub-error');
    expect(screen.getByText(/Hub backend down/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
    await screen.findByTestId('artifact-hub-grid');
  });

  it('内置中英双语即时切换（无裸 key），兼容暗色主题、降动效且零 transition: all', async () => {
    render(
      <MemoryRouter>
        <ConfigProvider theme={{ algorithm: theme.darkAlgorithm }}>
          <ArtifactHubPanel />
        </ConfigProvider>
      </MemoryRouter>,
    );

    await screen.findByTestId('artifact-hub-grid');
    expect(screen.getByTestId('artifact-hub-source-task_execution').textContent).toContain(
      '定时任务执行',
    );
    expect(screen.getByText('仅看我的')).toBeTruthy();

    // 切换至英文
    await act(async () => {
      await setLanguage('en');
    });
    await waitFor(() => {
      expect(screen.getByTestId('artifact-hub-source-task_execution').textContent).toContain(
        'Task Executions',
      );
    });
    expect(screen.getByTestId('artifact-hub-source-employee_deliverable').textContent).toContain(
      'Agent Deliverables',
    );
    expect(screen.getByTestId('artifact-hub-source-session_attachment').textContent).toContain(
      'Session Attachments',
    );
    expect(screen.getByText('Mine only')).toBeTruthy();
    expect(screen.getByText('Card Grid')).toBeTruthy();
    expect(screen.getByText('Table')).toBeTruthy();

    // 校验样式守卫：支持 prefers-reduced-motion 与移动端断点，绝不含 transition: all
    const styleText = screen.getByTestId('artifact-hub-style').textContent ?? '';
    expect(styleText).toContain('prefers-reduced-motion: reduce');
    expect(styleText).toContain('max-width: 768px');
    expect(styleText).not.toMatch(/transition\s*:\s*all\b/i);
    expect(styleText).not.toMatch(/transition-property\s*:\s*all\b/i);
  });
});
