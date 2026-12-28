// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import ArtifactLiveCanvasDrawer, {
  CSV_LIVE_PREVIEW_MAX_ROWS,
  buildArtifactDownloadInfo,
  computeUnifiedLineDiff,
  resolveArtifactKind,
  type ArtifactLiveCanvasDrawerProps,
  type ArtifactLiveCanvasItem,
} from '../components/workbench/ArtifactLiveCanvasDrawer';
import { setLanguage } from '../i18n';
import { copyText } from '../utils/clipboard';
import { formatDateTime } from '../utils/timeFormat';
import { message } from '../utils/toast';
import * as csvTableUtil from '../components/rich-preview/csv-table.util';

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  }
});

vi.mock('../utils/clipboard', () => ({
  copyText: vi.fn(),
}));

vi.mock('../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

const mockedCopyText = vi.mocked(copyText);
const mockedMessage = vi.mocked(message);

function renderDrawer(props: Partial<ArtifactLiveCanvasDrawerProps> = {}) {
  const defaultProps: ArtifactLiveCanvasDrawerProps = {
    open: true,
    onClose: vi.fn(),
    artifact: {
      id: 'art-md-1',
      title: 'Release Checklist',
      kind: 'markdown',
      content: '# Release Plan\n\n- Verify canary metrics\n- Tag release build',
      version: 3,
      updatedAt: '2026-12-26T18:30:00.000Z',
    },
    ...props,
  };
  const result = render(
    <ConfigProvider>
      <ArtifactLiveCanvasDrawer {...defaultProps} />
    </ConfigProvider>,
  );
  return { ...result, props: defaultProps };
}

beforeEach(async () => {
  vi.clearAllMocks();
  mockedCopyText.mockResolvedValue(true);
  await setLanguage('zh');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ArtifactLiveCanvasDrawer — 视图切换与分屏', () => {
  it('默认打开预览视图，支持在预览 / 源码 / 分屏间切换', () => {
    renderDrawer();

    expect(screen.getByTestId('alc-stage').getAttribute('data-active-mode')).toBe('preview');
    expect(screen.getByTestId('alc-preview-markdown')).toBeTruthy();
    expect(screen.getByText('Release Plan')).toBeTruthy();
    expect(screen.getByTestId('alc-version-badge').textContent).toContain('v3');
    expect(screen.getByTestId('alc-updated-at').textContent).toContain(
      formatDateTime('2026-12-26T18:30:00.000Z'),
    );

    // 切换到源码视图
    fireEvent.click(screen.getByText('源码'));
    expect(screen.getByTestId('alc-stage').getAttribute('data-active-mode')).toBe('source');
    const sourceViewer = screen.getByTestId('alc-source-viewer');
    expect(sourceViewer).toBeTruthy();
    expect(within(sourceViewer).getByText('# Release Plan')).toBeTruthy();

    // 切换软换行开关
    const wrapToggle = screen.getByTestId('alc-wrap-toggle');
    expect(sourceViewer.getAttribute('data-soft-wrap')).toBe('true');
    fireEvent.click(wrapToggle);
    expect(sourceViewer.getAttribute('data-soft-wrap')).toBe('false');

    // 切换到分屏视图：左预览 + 右源码 50/50 并排
    fireEvent.click(screen.getByText('分屏'));
    expect(screen.getByTestId('alc-stage').getAttribute('data-active-mode')).toBe('split');
    expect(screen.getByTestId('alc-split-grid')).toBeTruthy();
    const previewPane = screen.getByTestId('alc-split-preview-pane');
    const sourcePane = screen.getByTestId('alc-split-source-pane');
    expect(within(previewPane).getByTestId('alc-preview-markdown')).toBeTruthy();
    expect(within(sourcePane).getByTestId('alc-split-source-viewer')).toBeTruthy();
  });

  it('未传 previousContent 时隐藏版本对比开关；传入后展示内联 +/- 差异并可切回预览', () => {
    const { rerender, props } = renderDrawer({ previousContent: null });
    expect(screen.queryByTestId('alc-diff-toggle')).toBeNull();

    const prevText = [
      'line-1',
      'line-2-old',
      'line-3',
      'line-4',
      'line-5',
      'line-6',
      'line-7',
    ].join('\n');
    const nextText = [
      'line-1',
      'line-2-new',
      'line-3',
      'line-4',
      'line-5',
      'line-6',
      'line-7',
      'line-8-added',
    ].join('\n');

    rerender(
      <ConfigProvider>
        <ArtifactLiveCanvasDrawer
          {...props}
          artifact={{
            id: 'art-diff-1',
            title: 'config.yaml',
            kind: 'code',
            language: 'yaml',
            content: nextText,
          }}
          previousContent={prevText}
        />
      </ConfigProvider>,
    );

    const diffBtn = screen.getByTestId('alc-diff-toggle');
    expect(diffBtn.textContent).toContain('+2');
    expect(diffBtn.textContent).toContain('-1');

    fireEvent.click(diffBtn);
    expect(screen.getByTestId('alc-stage').getAttribute('data-active-mode')).toBe('diff');
    const diffView = screen.getByTestId('alc-diff-view');
    expect(diffView).toBeTruthy();
    expect(screen.getByTestId('alc-diff-added-badge').textContent).toContain('+2');
    expect(screen.getByTestId('alc-diff-removed-badge').textContent).toContain('-1');
    expect(within(diffView).getByText('line-2-old')).toBeTruthy();
    expect(within(diffView).getByText('line-2-new')).toBeTruthy();
    expect(within(diffView).getByText('line-8-added')).toBeTruthy();

    // 切换「仅看变更」过滤中间未变上下文
    const changesOnlyBtn = screen.getByTestId('alc-diff-changes-only-btn');
    fireEvent.click(changesOnlyBtn);
    expect(changesOnlyBtn.getAttribute('aria-pressed')).toBe('true');

    // 在 Diff 模式下点击原本选中的「预览」也能立刻退出 Diff 切回预览
    fireEvent.click(screen.getByText('预览'));
    expect(screen.getByTestId('alc-stage').getAttribute('data-active-mode')).toBe('preview');
  });

  it('previousContent 与当前内容完全一致时展示无差异提示', () => {
    const text = 'same line 1\nsame line 2';
    renderDrawer({
      artifact: {
        id: 'art-same',
        title: 'notes.txt',
        kind: 'text',
        content: text,
      },
      previousContent: text,
    });

    fireEvent.click(screen.getByTestId('alc-diff-toggle'));
    expect(screen.getByTestId('alc-diff-identical-alert')).toBeTruthy();
  });
});

describe('ArtifactLiveCanvasDrawer — 8 种智能安全渲染器', () => {
  it('HTML 与 SVG 严格通过 SandboxedHtmlPreview 沙箱 iframe 渲染（绝不附带 allow-same-origin）', () => {
    const { rerender, props } = renderDrawer({
      artifact: {
        id: 'art-html',
        title: 'Weekly Report',
        kind: 'html',
        content:
          '<!doctype html><html><body><h1>KPI</h1><script>console.log(1)</script></body></html>',
      },
    });

    const iframe = screen.getByTestId('sandboxed-html-iframe');
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(iframe.getAttribute('referrerpolicy')).toBe('no-referrer');

    rerender(
      <ConfigProvider>
        <ArtifactLiveCanvasDrawer
          {...props}
          artifact={{
            id: 'art-svg',
            title: 'Architecture Diagram',
            kind: 'svg',
            content: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" /></svg>',
          }}
        />
      </ConfigProvider>,
    );

    const svgIframe = screen.getByTestId('sandboxed-html-iframe');
    expect(svgIframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(svgIframe.getAttribute('srcdoc')).toContain('<circle');
  });

  it('Mermaid 产物通过 MermaidDiagramCard 离线渲染', () => {
    renderDrawer({
      artifact: {
        id: 'art-mmd',
        title: 'Deploy Flow',
        kind: 'mermaid',
        content: 'flowchart LR\n  A[Build] --> B[Verify]\n  B --> C[Deploy]',
      },
    });

    expect(screen.getByTestId('alc-preview-mermaid')).toBeTruthy();
    expect(screen.getByTestId('markdown-mermaid-card')).toBeTruthy();
  });

  it('JSON 产物展示语法校验通过/异常徽标并接入可折叠 JsonTreePreview', () => {
    const { rerender, props } = renderDrawer({
      artifact: {
        id: 'art-json-ok',
        title: 'payload.json',
        kind: 'json',
        content: '{"service":"gateway","replicas":3,"healthy":true}',
      },
    });

    expect(screen.getByTestId('alc-json-validation-badge').textContent).toContain('有效 JSON');
    expect(screen.getByTestId('json-tree-preview')).toBeTruthy();

    rerender(
      <ConfigProvider>
        <ArtifactLiveCanvasDrawer
          {...props}
          artifact={{
            id: 'art-json-bad',
            title: 'broken.json',
            kind: 'json',
            content: '{"service": "gateway",',
          }}
        />
      </ConfigProvider>,
    );

    expect(screen.getByTestId('alc-json-validation-badge').textContent).toContain('JSON 语法异常');
  });

  it('CSV 产物展示列数徽标且交互预览严格封顶前 200 行', () => {
    const header = 'id,service,latency_ms,status';
    const dataRows = Array.from({ length: 245 }, (_, idx) => `${idx + 1},svc-${idx},42,ok`);
    const csvContent = [header, ...dataRows].join('\n');

    renderDrawer({
      artifact: {
        id: 'art-csv',
        title: 'latency-report.csv',
        kind: 'csv',
        content: csvContent,
      },
    });

    expect(CSV_LIVE_PREVIEW_MAX_ROWS).toBe(200);
    expect(screen.getByTestId('alc-csv-column-badge').textContent).toContain('4 列');
    expect(screen.getByTestId('alc-csv-row-badge').textContent).toContain('前 200 / 共 245 行');
    expect(screen.getByTestId('csv-table-preview')).toBeTruthy();
    expect(screen.getByTestId('csv-truncation-alert')).toBeTruthy();
  });

  it('Code / Text 产物渲染带行号等宽视图与软换行开关', () => {
    renderDrawer({
      artifact: {
        id: 'art-code',
        title: 'retry.ts',
        kind: 'code',
        language: 'typescript',
        content: 'export function retry(n: number) {\n  return n * 2;\n}',
      },
    });

    const viewer = screen.getByTestId('alc-code-viewer');
    expect(viewer.getAttribute('data-soft-wrap')).toBe('false');
    expect(within(viewer).getByText('typescript')).toBeTruthy();
    expect(within(viewer).getByText('1')).toBeTruthy();
    expect(within(viewer).getByText('3')).toBeTruthy();

    fireEvent.click(within(viewer).getByTestId('alc-wrap-toggle'));
    expect(viewer.getAttribute('data-soft-wrap')).toBe('true');
  });
});

describe('ArtifactLiveCanvasDrawer — 快捷操作栏、Escape 与中英文切换', () => {
  it('支持复制、下载回调/内置后缀下载、沉淀至知识库回调与 Escape 关闭', async () => {
    const onClose = vi.fn();
    const onCopy = vi.fn();
    const onDownload = vi.fn();
    const onPromoteToKb = vi.fn();

    const artifact: ArtifactLiveCanvasItem = {
      id: 'art-actions',
      title: 'Incident Summary',
      kind: 'markdown',
      content: '## Summary\n\nAll checks passed.',
    };

    const { rerender } = renderDrawer({
      artifact,
      onClose,
      onCopy,
      onDownload,
      onPromoteToKb,
    });

    expect(screen.getByTestId('alc-stats-badge').textContent).toContain('3 行');

    // 复制
    fireEvent.click(screen.getByTestId('alc-copy-btn'));
    await waitFor(() => expect(mockedCopyText).toHaveBeenCalledWith(artifact.content));
    expect(onCopy).toHaveBeenCalledWith(artifact.content);
    await waitFor(() => expect(screen.getByTestId('alc-copy-btn').textContent).toContain('已复制'));

    // 下载（外部回调）
    fireEvent.click(screen.getByTestId('alc-download-btn'));
    expect(onDownload).toHaveBeenCalledWith(artifact);

    // 沉淀至知识库
    fireEvent.click(screen.getByTestId('alc-promote-kb-btn'));
    expect(onPromoteToKb).toHaveBeenCalledWith(artifact);

    // 无 onDownload 时走内置带扩展名下载
    const dlSpy = vi.spyOn(csvTableUtil, 'downloadTextFile').mockImplementation(() => {});
    rerender(
      <ConfigProvider>
        <ArtifactLiveCanvasDrawer open onClose={onClose} artifact={artifact} />
      </ConfigProvider>,
    );
    expect(screen.queryByTestId('alc-promote-kb-btn')).toBeNull();
    fireEvent.click(screen.getByTestId('alc-download-btn'));
    expect(dlSpy).toHaveBeenCalledWith(
      artifact.content,
      'Incident-Summary.md',
      'text/markdown;charset=utf-8',
    );
    expect(mockedMessage.success).toHaveBeenCalled();

    // Escape 关闭抽屉
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('切换到英文界面后全部操作文案与徽标完整渲染为英文', async () => {
    await setLanguage('en');

    renderDrawer({
      artifact: {
        id: 'art-en',
        title: 'metrics.json',
        kind: 'json',
        content: '{"ok":true}',
      },
      previousContent: '{"ok":false}',
      onPromoteToKb: vi.fn(),
    });

    const segmented = screen.getByTestId('alc-view-mode-segmented');
    expect(within(segmented).getByText('Preview')).toBeTruthy();
    expect(within(segmented).getByText('Source')).toBeTruthy();
    expect(within(segmented).getByText('Split')).toBeTruthy();
    expect(screen.getByTestId('alc-diff-toggle').textContent).toContain('Diff');
    expect(screen.getByTestId('alc-copy-btn').textContent).toContain('Copy');
    expect(screen.getByTestId('alc-download-btn').textContent).toContain('Download');
    expect(screen.getByTestId('alc-promote-kb-btn').textContent).toContain('Promote to KB');
    expect(screen.getByTestId('alc-json-validation-badge').textContent).toContain('Valid JSON');
  });
});

describe('纯函数契约与设计系统安全守卫', () => {
  it('buildArtifactDownloadInfo 为各类型生成正确扩展名且不重复拼接', () => {
    expect(
      buildArtifactDownloadInfo(
        { id: '1', title: 'Architecture', content: '<svg/>', kind: 'svg' },
        'svg',
      ),
    ).toEqual({
      fileName: 'Architecture.svg',
      mimeType: 'image/svg+xml;charset=utf-8',
    });

    expect(
      buildArtifactDownloadInfo(
        {
          id: '2',
          title: 'worker.py',
          content: 'print(1)',
          kind: 'code',
          language: 'python',
        },
        'code',
      ),
    ).toEqual({ fileName: 'worker.py', mimeType: 'text/plain;charset=utf-8' });

    expect(
      buildArtifactDownloadInfo(
        {
          id: '3',
          title: 'Flow Diagram',
          content: 'graph TD; A-->B',
          kind: 'mermaid',
        },
        'mermaid',
      ),
    ).toEqual({
      fileName: 'Flow-Diagram.mmd',
      mimeType: 'text/plain;charset=utf-8',
    });
  });

  it('resolveArtifactKind 按显式 kind / language / 后缀 / 内容嗅探准确判别', () => {
    expect(
      resolveArtifactKind({
        id: '1',
        title: 'chart.svg',
        content: '<svg></svg>',
      }),
    ).toBe('svg');
    expect(
      resolveArtifactKind({
        id: '2',
        title: 'runbook',
        language: 'python',
        content: 'x = 1',
      }),
    ).toBe('code');
    expect(resolveArtifactKind({ id: '3', title: 'raw', content: '{"a":1}' })).toBe('json');
    expect(resolveArtifactKind({ id: '4', title: 'notes', content: 'hello world' })).toBe('text');
  });

  it('computeUnifiedLineDiff 精确计算增删改与行号（兼容 CRLF）', () => {
    const diff = computeUnifiedLineDiff('a\r\nb\r\nc', 'a\nb2\nc\nd');
    expect(diff.identical).toBe(false);
    expect(diff.added).toBe(2);
    expect(diff.removed).toBe(1);
    expect(diff.unchanged).toBe(2);
    expect(diff.entries.map((e) => `${e.type}:${e.text}`)).toEqual([
      'context:a',
      'del:b',
      'add:b2',
      'context:c',
      'add:d',
    ]);
  });

  it('样式与源码守卫：零 transition-all、含 reduced-motion、零 dangerouslySetInnerHTML', () => {
    const cssPath = resolve(__dirname, '../components/workbench/artifact-live-canvas.css');
    const tsxPath = resolve(__dirname, '../components/workbench/ArtifactLiveCanvasDrawer.tsx');
    const css = readFileSync(cssPath, 'utf-8');
    const cssWithoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const tsx = readFileSync(tsxPath, 'utf-8');
    const tsxWithoutComments = tsx
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/[^\n]*/g, '$1');

    expect(cssWithoutComments).not.toMatch(/transition\s*:\s*all/i);
    expect(cssWithoutComments).not.toMatch(/transition-property\s*:\s*all/i);
    expect(cssWithoutComments).toContain('@media (prefers-reduced-motion: reduce)');
    expect(cssWithoutComments).toContain('var(--acf-color-surface)');
    expect(cssWithoutComments).toContain("[data-theme='dark']");
    expect(tsxWithoutComments).not.toContain('dangerouslySetInnerHTML');
  });
});
