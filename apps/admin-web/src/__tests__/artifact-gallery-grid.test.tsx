/**
 * FEAT-ARTIFACT-GALLERY：企业交付物可视化画廊组件单测。
 *
 * 覆盖：
 *  - 类型分组胶囊过滤（全部 / 表格 CSV·JSON / 报告 Markdown·HTML / 代码与 Diff / 图片 / 其他）与计数联动；
 *  - 关键字即时搜索（文件名 / 路径 / 来源）与空态重置；
 *  - 「卡片网格 / 紧凑列表」切换；
 *  - 视觉头徽标、大小格式化、任务执行/数字员工会话来源徽标、复制路径与下载快捷操作（阻止冒泡）；
 *  - 一键内联富预览 Modal：ArtifactRichViewer 渲染 CSV/JSON/Markdown/HTML/Diff/图片 + ← / → / Esc 键盘导航 + 错误重试 + Blob 释放；
 *  - 内置中英双语切换、AntD 6 暗色主题兼容、移动端单列响应、prefers-reduced-motion 与零 transition: all 守卫。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConfigProvider, theme } from 'antd';
import { setLanguage } from '../i18n';
import { artifactsApi } from '../api/artifacts';
import * as clipboard from '../utils/clipboard';
import { message as toastMessage } from '../utils/toast';
import ArtifactGalleryGrid, {
  type ArtifactGalleryItem,
} from '../components/artifacts/ArtifactGalleryGrid';

vi.mock('../api/artifacts', () => ({
  ARTIFACT_PREVIEW_MAX_BYTES: 65536,
  artifactsApi: {
    previewArtifact: vi.fn(),
    downloadArtifact: vi.fn(),
    fetchBlob: vi.fn(),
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

const SAMPLE_ITEMS: ArtifactGalleryItem[] = [
  {
    id: 'art-csv',
    name: 'finance/q4-sales.csv',
    size: 2048,
    mimeType: 'text/csv',
    executionId: 'exec-1001',
    taskId: 'task-finance',
    applicationId: 'app-erp',
    sha256: 'a'.repeat(64),
    createdAt: '2026-12-20T08:00:00.000Z',
  },
  {
    id: 'art-json',
    name: 'metrics.json',
    size: 1536,
    mimeType: 'application/json',
    executionId: 'exec-1002',
    taskId: 'task-bi',
    createdAt: '2026-12-20T09:00:00.000Z',
  },
  {
    id: 'art-md',
    name: 'reports/weekly-summary.md',
    size: 4096,
    mimeType: 'text/markdown',
    sourceType: 'session',
    sessionId: 'sess-9001',
    sourceLabel: '财务复核专员',
    previewUrl: '/api/tasks/executions/exec-sess-1/artifacts/reports%2Fweekly-summary.md/preview',
    downloadUrl: '/api/tasks/executions/exec-sess-1/artifacts/reports%2Fweekly-summary.md',
    createdAt: '2026-12-21T10:00:00.000Z',
  },
  {
    id: 'art-html',
    name: 'reports/board-deck.html',
    size: 8192,
    mimeType: 'text/html',
    sourceType: 'session',
    sessionId: 'sess-9002',
    sourceLabel: '经营分析助手',
    executionId: 'exec-1004',
    createdAt: '2026-12-21T11:00:00.000Z',
  },
  {
    id: 'art-diff',
    name: 'patches/hotfix.diff',
    size: 1200,
    mimeType: 'text/x-diff',
    executionId: 'exec-1005',
    taskId: 'task-ci',
    createdAt: '2026-12-22T12:00:00.000Z',
  },
  {
    id: 'art-img',
    name: 'charts/revenue-trend.png',
    size: 51200,
    mimeType: 'image/png',
    sourceType: 'session',
    sessionId: 'sess-9003',
    sourceLabel: '可视化分析员',
    executionId: 'exec-1006',
    createdAt: '2026-12-23T13:00:00.000Z',
  },
  {
    id: 'art-zip',
    name: 'archive/release-bundle.zip',
    size: 1048576,
    mimeType: 'application/zip',
    executionId: 'exec-1007',
    taskId: 'task-release',
    createdAt: '2026-12-24T14:00:00.000Z',
  },
];

const TASK_MAP: Record<string, string> = {
  'task-finance': 'Q4 财务对账任务',
  'task-bi': '指标汇总流水线',
  'task-ci': '主干代码扫描',
  'task-release': '发版归档任务',
};

const APP_MAP: Record<string, string> = {
  'app-erp': '核心财务系统',
};

function setupDefaultPreviewMocks() {
  vi.mocked(artifactsApi.previewArtifact).mockImplementation(async (_execId, name) => {
    if (name.endsWith('.csv')) {
      return {
        name,
        mimeType: 'text/csv',
        kind: 'text',
        size: 42,
        truncated: false,
        content: 'region,revenue\nAPAC,128000\nEMEA,94500',
      };
    }
    if (name.endsWith('.json')) {
      return {
        name,
        mimeType: 'application/json',
        kind: 'text',
        size: 64,
        truncated: false,
        content: '[{"metric":"ARR","value":420},{"metric":"NRR","value":118}]',
      };
    }
    if (name.endsWith('.md')) {
      return {
        name,
        mimeType: 'text/markdown',
        kind: 'text',
        size: 60,
        truncated: false,
        content: '# Weekly Summary\n\nAll reconciliations passed.',
      };
    }
    if (name.endsWith('.html')) {
      return {
        name,
        mimeType: 'text/html',
        kind: 'text',
        size: 72,
        truncated: false,
        content: '<html><body><h1>Board Deck</h1></body></html>',
      };
    }
    if (name.endsWith('.diff')) {
      return {
        name,
        mimeType: 'text/x-diff',
        kind: 'text',
        size: 96,
        truncated: false,
        content: [
          'diff --git a/src/app.ts b/src/app.ts',
          '--- a/src/app.ts',
          '+++ b/src/app.ts',
          '@@ -1,2 +1,2 @@',
          '-const retries = 1;',
          '+const retries = 3;',
        ].join('\n'),
      };
    }
    return {
      name,
      mimeType: 'application/octet-stream',
      kind: 'binary',
      size: 1048576,
      truncated: false,
      content: null,
    };
  });

  vi.mocked(artifactsApi.fetchBlob).mockResolvedValue(
    new Blob(['fake-png-bytes'], { type: 'image/png' }),
  );
  vi.mocked(artifactsApi.downloadArtifact).mockResolvedValue(undefined);
}

beforeEach(async () => {
  vi.clearAllMocks();
  setupDefaultPreviewMocks();
  vi.spyOn(clipboard, 'copyText').mockResolvedValue(true);
  vi.spyOn(toastMessage, 'success').mockImplementation(() => (() => {}) as never);
  vi.spyOn(toastMessage, 'error').mockImplementation(() => (() => {}) as never);
  vi.spyOn(toastMessage, 'warning').mockImplementation(() => (() => {}) as never);
  await setLanguage('zh');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ArtifactGalleryGrid — 过滤、搜索与网格/列表视图切换', () => {
  it('按类型分组胶囊精准过滤并展示正确计数，支持来源徽标与大小格式化', () => {
    render(
      <ArtifactGalleryGrid
        items={SAMPLE_ITEMS}
        taskNameMap={TASK_MAP}
        appNameMap={APP_MAP}
      />,
    );

    expect(screen.getByTestId('artifact-gallery-cat-all').textContent).toContain('7');
    expect(screen.getByTestId('artifact-gallery-cat-table').textContent).toContain('2');
    expect(screen.getByTestId('artifact-gallery-cat-report').textContent).toContain('2');
    expect(screen.getByTestId('artifact-gallery-cat-code').textContent).toContain('1');
    expect(screen.getByTestId('artifact-gallery-cat-image').textContent).toContain('1');
    expect(screen.getByTestId('artifact-gallery-cat-other').textContent).toContain('1');

    // 验证任务执行与数字员工会话两种来源徽标
    const csvCard = screen.getByTestId('artifact-gallery-card-art-csv');
    expect(csvCard.textContent).toContain('2.0 KB');
    expect(csvCard.textContent).toContain('任务执行');
    expect(csvCard.textContent).toContain('Q4 财务对账任务');

    const mdCard = screen.getByTestId('artifact-gallery-card-art-md');
    expect(mdCard.textContent).toContain('数字员工会话');
    expect(mdCard.textContent).toContain('财务复核专员');

    // 切换至「表格 CSV·JSON」分组
    fireEvent.click(screen.getByTestId('artifact-gallery-cat-table'));
    expect(screen.queryByTestId('artifact-gallery-card-art-csv')).not.toBeNull();
    expect(screen.queryByTestId('artifact-gallery-card-art-json')).not.toBeNull();
    expect(screen.queryByTestId('artifact-gallery-card-art-md')).toBeNull();
    expect(screen.queryByTestId('artifact-gallery-card-art-img')).toBeNull();

    // 切换至「报告 Markdown·HTML」分组
    fireEvent.click(screen.getByTestId('artifact-gallery-cat-report'));
    expect(screen.queryByTestId('artifact-gallery-card-art-md')).not.toBeNull();
    expect(screen.queryByTestId('artifact-gallery-card-art-html')).not.toBeNull();
    expect(screen.queryByTestId('artifact-gallery-card-art-csv')).toBeNull();

    // 切换至「代码与 Diff」「图片」「其他」
    fireEvent.click(screen.getByTestId('artifact-gallery-cat-code'));
    expect(screen.queryByTestId('artifact-gallery-card-art-diff')).not.toBeNull();
    expect(screen.queryByTestId('artifact-gallery-card-art-zip')).toBeNull();

    fireEvent.click(screen.getByTestId('artifact-gallery-cat-image'));
    expect(screen.queryByTestId('artifact-gallery-card-art-img')).not.toBeNull();
    expect(screen.queryByTestId('artifact-gallery-card-art-diff')).toBeNull();

    fireEvent.click(screen.getByTestId('artifact-gallery-cat-other'));
    expect(screen.queryByTestId('artifact-gallery-card-art-zip')).not.toBeNull();
  });

  it('支持关键字即时搜索（含任务来源名）与无匹配空态一键重置', () => {
    render(<ArtifactGalleryGrid items={SAMPLE_ITEMS} taskNameMap={TASK_MAP} />);

    const searchInput = screen.getByTestId('artifact-gallery-search');
    fireEvent.change(searchInput, { target: { value: '财务对账' } });
    expect(screen.queryByTestId('artifact-gallery-card-art-csv')).not.toBeNull();
    expect(screen.queryByTestId('artifact-gallery-card-art-json')).toBeNull();
    expect(screen.getByTestId('artifact-gallery-summary').textContent).toContain('1 / 7');

    // 无匹配结果
    fireEvent.change(searchInput, { target: { value: 'does-not-exist-999' } });
    expect(screen.getByTestId('artifact-gallery-empty-filtered')).toBeTruthy();

    // 点击重置筛选恢复全部
    const resetButtons = screen.getAllByRole('button', { name: '重置筛选' });
    fireEvent.click(resetButtons[resetButtons.length - 1]);
    expect(screen.queryByTestId('artifact-gallery-card-art-csv')).not.toBeNull();
    expect(screen.queryByTestId('artifact-gallery-card-art-zip')).not.toBeNull();
  });

  it('支持「卡片网格 / 紧凑列表」一键切换并保持当前过滤结果', () => {
    render(<ArtifactGalleryGrid items={SAMPLE_ITEMS} />);

    expect(screen.getByTestId('artifact-gallery').getAttribute('data-view-mode')).toBe('grid');
    expect(screen.getByTestId('artifact-gallery-grid')).toBeTruthy();

    fireEvent.click(screen.getByTestId('artifact-gallery-cat-report'));
    fireEvent.click(screen.getByText('紧凑列表'));

    expect(screen.getByTestId('artifact-gallery').getAttribute('data-view-mode')).toBe('list');
    expect(screen.getByTestId('artifact-gallery-list')).toBeTruthy();
    expect(screen.queryByTestId('artifact-gallery-row-art-md')).not.toBeNull();
    expect(screen.queryByTestId('artifact-gallery-row-art-html')).not.toBeNull();
    expect(screen.queryByTestId('artifact-gallery-row-art-csv')).toBeNull();

    fireEvent.click(screen.getByText('卡片网格'));
    expect(screen.getByTestId('artifact-gallery-grid')).toBeTruthy();
  });
});

describe('ArtifactGalleryGrid — 快捷操作与一键内联富预览 Modal', () => {
  it('复制路径与下载按钮正常工作且不误触打开预览弹窗（支持工作台 URL 解析）', async () => {
    const onSourceClick = vi.fn();
    render(
      <ArtifactGalleryGrid
        items={SAMPLE_ITEMS}
        onSourceClick={onSourceClick}
      />,
    );

    // 复制路径
    fireEvent.click(screen.getByRole('button', { name: '复制路径 finance/q4-sales.csv' }));
    await waitFor(() => {
      expect(clipboard.copyText).toHaveBeenCalledWith('finance/q4-sales.csv');
      expect(toastMessage.success).toHaveBeenCalledWith('路径已复制到剪贴板');
    });
    expect(screen.queryByTestId('artifact-gallery-preview-modal-body')).toBeNull();

    // 下载工作台会话交付物（通过 downloadUrl 自动解析 execId 与 name）
    fireEvent.click(screen.getByRole('button', { name: '下载 reports/weekly-summary.md' }));
    await waitFor(() => {
      expect(artifactsApi.downloadArtifact).toHaveBeenCalledWith(
        'exec-sess-1',
        'reports/weekly-summary.md',
      );
      expect(toastMessage.success).toHaveBeenCalledWith('已开始下载交付物');
    });
    expect(screen.queryByTestId('artifact-gallery-preview-modal-body')).toBeNull();

    // 点击来源徽标触发回调而不开预览窗
    const csvCard = screen.getByTestId('artifact-gallery-card-art-csv');
    const sourceBadge = csvCard.querySelector('[data-testid="artifact-source-badge"]') as HTMLElement;
    fireEvent.click(sourceBadge);
    expect(onSourceClick).toHaveBeenCalledWith(SAMPLE_ITEMS[0]);
    expect(screen.queryByTestId('artifact-gallery-preview-modal-body')).toBeNull();
  });

  it('点击卡片打开 ArtifactRichViewer 大窗预览，支持 ← / → 切换全格式交付物与 Esc 关闭', async () => {
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-chart-1');
    const revokeUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    render(<ArtifactGalleryGrid items={SAMPLE_ITEMS} />);

    // 1. 点击 CSV 卡片 → 渲染 CsvTablePreview
    fireEvent.click(screen.getByTestId('artifact-gallery-card-art-csv'));
    await waitFor(() => {
      const viewer = screen.getByTestId('artifact-rich-viewer');
      expect(viewer.getAttribute('data-artifact-format')).toBe('csv');
    });
    expect(screen.getByTestId('csv-table-preview')).toBeTruthy();
    expect(screen.getByTestId('artifact-gallery-modal-header').textContent).toContain('1 / 7');

    // 当焦点在 CSV 搜索框内时按 → 不应劫持切换交付物
    const csvInput = screen.getByTestId('csv-table-preview').querySelector('input');
    if (csvInput) {
      fireEvent.keyDown(csvInput, { key: 'ArrowRight', bubbles: true });
      expect(screen.getByTestId('artifact-gallery-modal-header').textContent).toContain('1 / 7');
    }

    // 2. 按 → 切换至 JSON → 渲染 JsonTreePreview
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => {
      const viewer = screen.getByTestId('artifact-rich-viewer');
      expect(viewer.getAttribute('data-artifact-format')).toBe('json');
    });
    expect(screen.getByTestId('json-tree-body')).toBeTruthy();
    expect(screen.getByTestId('artifact-gallery-modal-header').textContent).toContain('2 / 7');

    // 3. 按 → 切换至 Markdown → 渲染 MarkdownView
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => {
      expect(screen.getByTestId('artifact-rich-viewer').getAttribute('data-artifact-format')).toBe('markdown');
    });
    expect(screen.getByTestId('rich-preview-markdown')).toBeTruthy();

    // 4. 按 → 切换至 HTML → 渲染 SandboxedHtmlPreview
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => {
      expect(screen.getByTestId('artifact-rich-viewer').getAttribute('data-artifact-format')).toBe('html');
    });
    expect(screen.getByTestId('sandboxed-html-iframe')).toBeTruthy();

    // 5. 按 → 切换至 Diff → 渲染 DiffCodePreview
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => {
      expect(screen.getByTestId('artifact-rich-viewer').getAttribute('data-artifact-format')).toBe('diff');
    });

    // 6. 按 → 切换至图片 → 通过 fetchBlob 创建 objectURL 并渲染图片
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => {
      expect(screen.getByTestId('artifact-rich-viewer').getAttribute('data-artifact-format')).toBe('image');
    });
    expect(artifactsApi.fetchBlob).toHaveBeenCalledWith(
      'exec-1006',
      'charts/revenue-trend.png',
      expect.any(AbortSignal),
    );
    expect(createUrlSpy).toHaveBeenCalled();
    expect(screen.getByTestId('rich-preview-image')).toBeTruthy();

    // 7. 按 ← 返回 Diff 并自动回收图片 objectURL
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    await waitFor(() => {
      expect(screen.getByTestId('artifact-rich-viewer').getAttribute('data-artifact-format')).toBe('diff');
    });
    expect(revokeUrlSpy).toHaveBeenCalledWith('blob:mock-chart-1');

    // 8. 按 Esc 关闭预览 Modal
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByTestId('artifact-gallery-preview-modal-body')).toBeNull();
    });
  });

  it('预览加载失败时展示错误提示并支持原位重试', async () => {
    vi.mocked(artifactsApi.previewArtifact)
      .mockRejectedValueOnce(new Error('network timeout'))
      .mockResolvedValueOnce({
        name: 'metrics.json',
        mimeType: 'application/json',
        kind: 'text',
        size: 16,
        truncated: false,
        content: '{"ok":true}',
      });

    render(<ArtifactGalleryGrid items={[SAMPLE_ITEMS[1]]} />);
    fireEvent.click(screen.getByTestId('artifact-gallery-card-art-json'));

    expect(await screen.findByText('加载交付物预览失败')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));

    await waitFor(() => {
      expect(screen.getByTestId('artifact-rich-viewer').getAttribute('data-artifact-format')).toBe('json');
    });
  });

  it('支持 Prev / Next 按钮边界禁用、键盘 Enter 打开卡片与内联内容免网络预览', async () => {
    const inlineItems: ArtifactGalleryItem[] = [
      {
        id: 'inline-1',
        name: 'notes/summary.md',
        size: 128,
        inlineContent: '# Inline Report\n\nReady immediately.',
        sourceType: 'session',
        sourceLabel: '日报助手',
      },
      {
        id: 'inline-2',
        name: 'data/result.csv',
        size: 96,
        inlineContent: 'k,v\nalpha,10',
        sourceType: 'execution',
        sourceLabel: '离线汇总',
      },
    ];

    render(<ArtifactGalleryGrid items={inlineItems} />);

    // 卡片支持键盘 Enter 打开预览
    const firstCard = screen.getByTestId('artifact-gallery-card-inline-1');
    fireEvent.keyDown(firstCard, { key: 'Enter' });

    await waitFor(() => {
      expect(screen.getByTestId('artifact-rich-viewer').getAttribute('data-artifact-format')).toBe('markdown');
    });
    expect(artifactsApi.previewArtifact).not.toHaveBeenCalled();

    const prevBtn = screen.getByTestId('artifact-gallery-prev-btn') as HTMLButtonElement;
    const nextBtn = screen.getByTestId('artifact-gallery-next-btn') as HTMLButtonElement;
    expect(prevBtn.disabled).toBe(true);
    expect(nextBtn.disabled).toBe(false);

    // 点击「下一个」按钮切换至 CSV，此时 Next 禁用、Prev 启用
    fireEvent.click(nextBtn);
    await waitFor(() => {
      expect(screen.getByTestId('artifact-rich-viewer').getAttribute('data-artifact-format')).toBe('csv');
    });
    expect((screen.getByTestId('artifact-gallery-prev-btn') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId('artifact-gallery-next-btn') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('ArtifactGalleryGrid — 双语、双主题、移动端、动效与加载空态', () => {
  it('内置中英双语随 i18n 语言即时切换，无未注册裸 key', async () => {
    render(<ArtifactGalleryGrid items={SAMPLE_ITEMS} />);
    expect(screen.getByTestId('artifact-gallery-cat-table').textContent).toContain('表格 CSV·JSON');
    expect(screen.getByText('卡片网格')).toBeTruthy();

    await act(async () => {
      await setLanguage('en');
    });
    await waitFor(() => {
      expect(screen.getByTestId('artifact-gallery-cat-table').textContent).toContain('Tables CSV·JSON');
    });
    expect(screen.getByText('Card Grid')).toBeTruthy();
    expect(screen.getByText('Compact List')).toBeTruthy();
    expect(screen.getAllByText(/Task Execution/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Agent Session/).length).toBeGreaterThan(0);
  });

  it('兼容 AntD 6 暗色主题、移动端单列响应、prefers-reduced-motion 且零 transition: all', () => {
    const origMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('max-width: 768px'),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    try {
      render(
        <ConfigProvider theme={{ algorithm: theme.darkAlgorithm }}>
          <ArtifactGalleryGrid items={SAMPLE_ITEMS.slice(0, 2)} />
        </ConfigProvider>,
      );

      const grid = screen.getByTestId('artifact-gallery-grid');
      expect(grid.style.gridTemplateColumns).toBe('1fr');

      const styleText = screen.getByTestId('artifact-gallery-style').textContent ?? '';
      expect(styleText).toContain('prefers-reduced-motion: reduce');
      expect(styleText).toContain('max-width: 768px');
      expect(styleText).not.toMatch(/transition\s*:\s*all\b/i);
      expect(styleText).not.toMatch(/transition-property\s*:\s*all\b/i);
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: origMatchMedia,
      });
    }
  });

  it('正确渲染首次加载骨架屏与空列表态', () => {
    const { rerender } = render(<ArtifactGalleryGrid items={[]} loading />);
    expect(screen.getByTestId('artifact-gallery-skeleton')).toBeTruthy();

    rerender(<ArtifactGalleryGrid items={[]} loading={false} />);
    expect(screen.getByTestId('artifact-gallery-empty')).toBeTruthy();
    expect(screen.getByText('暂无可展示的交付物')).toBeTruthy();
  });
});
