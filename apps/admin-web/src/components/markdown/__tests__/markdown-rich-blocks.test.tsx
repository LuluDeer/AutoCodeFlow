// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setLanguage } from '../../../i18n';
import { useThemeStore } from '../../../theme/store';
import * as clipboard from '../../../utils/clipboard';
import { message as toastMessage } from '../../../utils/toast';
import MarkdownView from '../../MarkdownView';
import {
  countCodeLines,
  detectInlinePreviewKind,
  shouldDefaultWrap,
  shouldOfferFold,
} from '../code-block-helpers';
import { parseMermaid } from '../mermaid-parser';
import {
  resolveMermaidPalette,
  serializeMermaidToSvg,
} from '../mermaid-svg-serializer';

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.spyOn(clipboard, 'copyText').mockResolvedValue(true);
  vi.spyOn(toastMessage, 'success').mockImplementation(() => (() => {}) as never);
  vi.spyOn(toastMessage, 'error').mockImplementation(() => (() => {}) as never);
  useThemeStore.setState({ mode: 'light' });
  await setLanguage('en');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('code-block-helpers — 纯函数判定', () => {
  it('准确统计行数与 >18 行折叠阈值，以及 text/log/markdown 默认软换行', () => {
    expect(countCodeLines('')).toBe(0);
    expect(countCodeLines('a\nb\nc')).toBe(3);
    expect(countCodeLines('a\r\nb\r\nc')).toBe(3);

    expect(shouldOfferFold(18)).toBe(false);
    expect(shouldOfferFold(19)).toBe(true);

    expect(shouldDefaultWrap('text')).toBe(true);
    expect(shouldDefaultWrap('log')).toBe(true);
    expect(shouldDefaultWrap('markdown')).toBe(true);
    expect(shouldDefaultWrap('')).toBe(true);
    expect(shouldDefaultWrap('typescript')).toBe(false);
    expect(shouldDefaultWrap('sql')).toBe(false);
  });

  it('识别 html/svg 语言标记及无语言标签的 <!DOCTYPE / <svg 首部', () => {
    expect(detectInlinePreviewKind('html', '<div>Hello</div>')).toBe('html');
    expect(detectInlinePreviewKind('svg', '<svg viewBox="0 0 10 10"></svg>')).toBe('svg');
    expect(detectInlinePreviewKind('', '<!DOCTYPE html><html><body>Hi</body></html>')).toBe('html');
    expect(detectInlinePreviewKind('xml', '<svg width="24" height="24"></svg>')).toBe('svg');
    expect(detectInlinePreviewKind('diff', '<!DOCTYPE html>')).toBeNull();
    expect(detectInlinePreviewKind('mermaid', 'flowchart TD\nA-->B')).toBeNull();
    expect(detectInlinePreviewKind('ts', 'const x = 1;')).toBeNull();
  });
});

describe('CodeBlockCard — 折叠 (>18 行) 与软换行切换', () => {
  it('超过 18 行默认折叠并展示行数徽标与展开栏；可双向展开与收起', () => {
    const lines = Array.from({ length: 24 }, (_, i) => `const line${i + 1} = ${i + 1};`).join('\n');
    const md = ['```ts', lines, '```'].join('\n');

    render(<MarkdownView source={md} disableCollapse />);
    const card = screen.getByTestId('markdown-code-block');
    expect(card.getAttribute('data-folded')).toBe('true');
    expect(card.getAttribute('data-wrapped')).toBe('false');
    expect(screen.getByTestId('markdown-code-line-count').textContent).toBe('24 lines');
    expect(screen.getByTestId('markdown-code-expand-bar')).toBeTruthy();

    // 点击底部展开栏展开全部
    fireEvent.click(screen.getByTestId('markdown-code-expand-bar'));
    expect(card.getAttribute('data-folded')).toBe('false');
    expect(screen.queryByTestId('markdown-code-expand-bar')).toBeNull();

    // 点击工具栏 Collapse 收起
    fireEvent.click(screen.getByTestId('markdown-code-fold-btn'));
    expect(card.getAttribute('data-folded')).toBe('true');
  });

  it('log 代码块默认开启软换行，可手动切换为横向滚动', () => {
    const md = ['```log', '2026-01-01 INFO long log line', '```'].join('\n');
    render(<MarkdownView source={md} disableCollapse />);

    const card = screen.getByTestId('markdown-code-block');
    const pre = screen.getByTestId('markdown-code-pre');
    expect(card.getAttribute('data-wrapped')).toBe('true');
    expect(pre.className).toContain('acf-md-code-pre--wrap');
    expect(screen.queryByTestId('markdown-code-fold-btn')).toBeNull();

    fireEvent.click(screen.getByTestId('markdown-code-wrap-btn'));
    expect(card.getAttribute('data-wrapped')).toBe('false');
    expect(pre.className).toContain('acf-md-code-pre--nowrap');
  });
});

describe('InlineHtmlPreviewCard — 懒挂载沙箱 HTML/SVG 预览', () => {
  it('默认显示源码不挂载 iframe，切到 Preview 后懒挂载严格沙箱并支持高度切换', () => {
    const md = [
      '```html',
      '<!DOCTYPE html><html><body><h2>KPI Card</h2></body></html>',
      '```',
    ].join('\n');

    render(<MarkdownView source={md} disableCollapse />);
    const card = screen.getByTestId('markdown-code-block');
    expect(card.getAttribute('data-preview-kind')).toBe('html');
    expect(card.getAttribute('data-view-mode')).toBe('code');
    expect(screen.queryByTestId('sandboxed-html-iframe')).toBeNull();

    // 切到 Preview 懒挂载 SandboxedHtmlPreview
    fireEvent.click(screen.getByText('Preview'));
    expect(card.getAttribute('data-view-mode')).toBe('preview');
    const iframe = screen.getByTestId('sandboxed-html-iframe') as HTMLIFrameElement;
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(iframe.style.height).toBe('280px');

    // 高度切换 Compact -> Tall
    fireEvent.click(screen.getByTestId('markdown-html-height-btn'));
    expect(iframe.style.height).toBe('520px');
  });

  it('无语言标签但以 <svg 开头的代码块也提供 SVG 沙箱预览', () => {
    const md = [
      '```',
      '<svg width="64" height="64"><circle cx="32" cy="32" r="24" fill="#22C55E" /></svg>',
      '```',
    ].join('\n');

    render(<MarkdownView source={md} disableCollapse />);
    const card = screen.getByTestId('markdown-code-block');
    expect(card.getAttribute('data-preview-kind')).toBe('svg');
    fireEvent.click(screen.getByText('Preview'));
    const iframe = screen.getByTestId('sandboxed-html-iframe') as HTMLIFrameElement;
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe.getAttribute('srcdoc')).toContain('<circle cx="32"');
  });
});

describe('MermaidDiagramCard & parser — 离线流程图/时序图渲染、缩放、下载与流式降级', () => {
  it('解析 flowchart TD（含子图、多形状节点、边标签与回边）并导出合法独立 SVG', () => {
    const src = [
      'flowchart TD',
      '  subgraph Gateway [API Layer]',
      '    A([Client]) --> B{Auth Valid?}',
      '  end',
      '  B -->|Yes| C[(Database)]',
      '  B -->|Retry| A',
      '  C --> D((Done))',
    ].join('\n');

    const parsed = parseMermaid(src);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.diagram.kind !== 'flowchart') return;

    expect(parsed.diagram.nodes).toHaveLength(4);
    expect(parsed.diagram.edges).toHaveLength(4);
    expect(parsed.diagram.subgraphs).toHaveLength(1);
    expect(parsed.diagram.subgraphs[0]?.label).toBe('API Layer');

    const darkSvg = serializeMermaidToSvg(parsed.diagram, resolveMermaidPalette(true));
    expect(darkSvg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(darkSvg).toContain('API Layer');
    expect(darkSvg).toContain('Database');
  });

  it('渲染 sequenceDiagram（含 actor、autonumber、alt/else、Note 与自调用）并支持缩放与 SVG 下载', async () => {
    const createObjectURL = vi.fn(() => 'blob:mock-svg-url');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });

    const md = [
      '```mermaid',
      'sequenceDiagram',
      '  autonumber',
      '  actor U as Operator',
      '  participant API as Control Plane',
      '  U->>+API: Submit Run',
      '  API->>API: Validate Policy',
      '  Note over U,API: Audit Logged',
      '  alt Approved',
      '    API-->>-U: 202 Accepted',
      '  else Rejected',
      '    API-->>U: 403 Denied',
      '  end',
      '```',
    ].join('\n');

    render(<MarkdownView source={md} disableCollapse />);
    const card = screen.getByTestId('markdown-mermaid-card');
    expect(card.getAttribute('data-view-mode')).toBe('diagram');
    expect(screen.getByTestId('mermaid-kind-badge').textContent).toBe('Sequence');

    const svg = screen.getByTestId('mermaid-svg');
    expect(svg.getAttribute('data-diagram-kind')).toBe('sequence');
    expect(svg.querySelectorAll('[data-mermaid-participant]')).toHaveLength(2);
    expect(svg.querySelectorAll('[data-mermaid-message]')).toHaveLength(4);
    expect(svg.querySelectorAll('[data-mermaid-note]')).toHaveLength(1);
    expect(svg.querySelectorAll('[data-mermaid-seq-block]')).toHaveLength(1);

    // 缩放交互
    expect(screen.getByTestId('mermaid-zoom-reset-btn').textContent).toBe('100%');
    fireEvent.click(screen.getByTestId('mermaid-zoom-in-btn'));
    expect(screen.getByTestId('mermaid-zoom-reset-btn').textContent).toBe('120%');
    fireEvent.click(screen.getByTestId('mermaid-zoom-reset-btn'));
    expect(screen.getByTestId('mermaid-zoom-reset-btn').textContent).toBe('100%');

    // 下载 SVG
    fireEvent.click(screen.getByTestId('mermaid-download-btn'));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(toastMessage.success).toHaveBeenCalled();

    // 切换源码视图并复制
    fireEvent.click(screen.getByText('Source'));
    expect(card.getAttribute('data-view-mode')).toBe('source');
    fireEvent.click(screen.getByTestId('markdown-code-copy-btn'));
    await waitFor(() => {
      expect(clipboard.copyText).toHaveBeenCalledWith(expect.stringContaining('sequenceDiagram'));
    });
  });

  it('流式残缺语法与不支持类型温和回退源码，补全后无缝升级为图表', () => {
    const partialMd = ['```mermaid', 'flowchart LR', '  A[Start] -->', '```'].join('\n');
    const { rerender } = render(<MarkdownView source={partialMd} disableCollapse />);

    const card = screen.getByTestId('markdown-mermaid-card');
    expect(card.getAttribute('data-view-mode')).toBe('source');
    expect(card.getAttribute('data-parse-status')).toBe('streaming');
    expect(screen.getByTestId('mermaid-fallback-hint')).toBeTruthy();

    // 流式补全后自动切回图表渲染
    const completeMd = ['```mermaid', 'flowchart LR', '  A[Start] --> B[Finish]', '```'].join('\n');
    rerender(<MarkdownView source={completeMd} disableCollapse />);
    expect(screen.getByTestId('markdown-mermaid-card').getAttribute('data-view-mode')).toBe('diagram');
    expect(screen.getByTestId('mermaid-svg')).toBeTruthy();

    // 不支持的图表类型温和提示并回退源码
    const unsupportedMd = ['```mermaid', 'gantt', '  title Release Plan', '```'].join('\n');
    rerender(<MarkdownView source={unsupportedMd} disableCollapse />);
    expect(screen.getByTestId('markdown-mermaid-card').getAttribute('data-parse-status')).toBe('unsupported');
    expect(screen.getByTestId('mermaid-fallback-hint').textContent).toContain('gantt');
  });
});
