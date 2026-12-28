// @vitest-environment jsdom
/**
 * UI-3 (UX-F2) 工作台与产物富文本预览引擎回归测试：
 *  - Markdown GFM 表格 / 代码块语言与复制 / Diff 自动高亮 / 外链白名单防 XSS；
 *  - 格式嗅探（10 类格式）与 UTF-8 截断口径；
 *  - CSV/TSV/JSON 对象数组解析（引号转义 / 换行 / 过滤 / 排序 / 单击复制 / 大文件截断提示）；
 *  - Diff Unified / Split 双视图与 +N / -M 统计；
 *  - SandboxedHtmlPreview 严格隔离（sandbox="allow-scripts" 且严禁 allow-same-origin）；
 *  - ArtifactRichViewer 统一分发与中英词典切换。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import i18n, { setLanguage } from '../../../i18n';
import * as clipboard from '../../../utils/clipboard';
import { message as toastMessage } from '../../../utils/toast';
import {
  parseInline,
  parseMarkdown,
  sanitizeUrl,
  tableToCsv,
  tableToTsv,
} from '../../../utils/markdown';
import MarkdownView from '../../MarkdownView';
import {
  ArtifactRichViewer,
  CsvTablePreview,
  DiffCodePreview,
  SandboxedHtmlPreview,
  detectArtifactFormat,
  isRichPreviewTruncated,
  parseDelimitedTable,
  parseJsonTable,
  parseUnifiedDiff,
} from '../index';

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
  await setLanguage('en');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('markdown.ts — 安全外链、GFM 表格与向后兼容解析', () => {
  it('sanitizeUrl 仅放行 http/https/mailto，彻底拦截 javascript:/data:/vbscript:/控制字符绕过', () => {
    expect(sanitizeUrl('https://example.com/docs?a=1')).toBe('https://example.com/docs?a=1');
    expect(sanitizeUrl('http://localhost:3000/health')).toBe('http://localhost:3000/health');
    expect(sanitizeUrl('mailto:ops@example.com')).toBe('mailto:ops@example.com');
    expect(sanitizeUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeUrl('  java\tscript:alert(1)  ')).toBeNull();
    expect(sanitizeUrl('JAVASCRIPT:void(0)')).toBeNull();
    expect(sanitizeUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizeUrl('vbscript:msgbox(1)')).toBeNull();
    expect(sanitizeUrl('//evil.example/path')).toBeNull();
  });

  it('parseInline 拦截恶意链接同时保留可读文本，合法链接生成 link 节点', () => {
    const nodes = parseInline(
      'See [Docs](https://example.com/doc) and [Bad](javascript:alert(1)) or [Mail](mailto:a@b.com)',
    );
    const links = nodes.filter((n) => n.type === 'link');
    expect(links).toHaveLength(2);
    expect(links[0]).toMatchObject({
      type: 'link',
      href: 'https://example.com/doc',
    });
    expect(links[1]).toMatchObject({ type: 'link', href: 'mailto:a@b.com' });
    // 不安全链接被降级为文本，且不泄露 javascript:
    expect(nodes.some((n) => n.type === 'text' && n.text.includes('Bad'))).toBe(true);
  });

  it('parseMarkdown 解析 GFM 表格（列对齐、转义竖线与行内代码竖线）并支持 TSV/CSV 导出', () => {
    const md = [
      '| Account | Amount | Status |',
      '| :--- | ---: | :---: |',
      '| **Alpha \\| Core** | `1,250.00` | OK |',
      '| Beta | 980.50 | `a|b` |',
    ].join('\n');

    const blocks = parseMarkdown(md);
    expect(blocks).toHaveLength(1);
    const table = blocks[0];
    expect(table.type).toBe('table');
    if (table.type !== 'table') return;

    expect(table.aligns).toEqual(['left', 'right', 'center']);
    expect(table.rawHeaders).toEqual(['Account', 'Amount', 'Status']);
    expect(table.rawRows).toEqual([
      ['Alpha | Core', '1,250.00', 'OK'],
      ['Beta', '980.50', 'a|b'],
    ]);
    expect(tableToTsv(table.rawHeaders, table.rawRows)).toBe(
      'Account\tAmount\tStatus\nAlpha | Core\t1,250.00\tOK\nBeta\t980.50\ta|b',
    );
    expect(tableToCsv(table.rawHeaders, table.rawRows)).toBe(
      'Account,Amount,Status\nAlpha | Core,"1,250.00",OK\nBeta,980.50,a|b',
    );
  });
});

describe('MarkdownView — GFM 表格、代码块 Diff 高亮与安全外链渲染', () => {
  it('渲染 GFM 表格并支持一键复制 TSV 与 CSV 到剪贴板', async () => {
    const md = ['| Item | Qty |', '| :--- | ---: |', '| Widget | 42 |'].join('\n');

    render(<MarkdownView source={md} disableCollapse />);
    const card = screen.getByTestId('markdown-table-card');
    expect(card).toBeTruthy();

    const headers = card.querySelectorAll('th');
    expect(headers[0]?.style.textAlign).toBe('left');
    expect(headers[1]?.style.textAlign).toBe('right');

    fireEvent.click(screen.getByTestId('markdown-table-copy-tsv'));
    await waitFor(() => {
      expect(clipboard.copyText).toHaveBeenCalledWith('Item\tQty\nWidget\t42');
    });

    fireEvent.click(screen.getByTestId('markdown-table-copy-csv'));
    await waitFor(() => {
      expect(clipboard.copyText).toHaveBeenCalledWith('Item,Qty\nWidget,42');
      expect(toastMessage.success).toHaveBeenCalled();
    });

    // 剪贴板失败时诚实报 error，不假报成功
    vi.mocked(clipboard.copyText).mockResolvedValueOnce(false);
    fireEvent.click(screen.getByTestId('markdown-table-copy-tsv'));
    await waitFor(() => {
      expect(toastMessage.error).toHaveBeenCalled();
    });
  });

  it('代码块展示语言标签与复制按钮；diff/patch 自动渲染红绿增删行与行号', async () => {
    const md = [
      '```sql',
      'SELECT id, total FROM invoices;',
      '```',
      '',
      '```diff',
      '@@ -10,2 +10,2 @@',
      '-const timeout = 1000;',
      '+const timeout = 5000;',
      ' export default timeout;',
      '```',
    ].join('\n');

    render(<MarkdownView source={md} disableCollapse />);
    const sqlBlock = screen.getByTestId('markdown-code-block');
    expect(sqlBlock.getAttribute('data-lang')).toBe('sql');
    fireEvent.click(screen.getByTestId('markdown-code-copy-btn'));
    await waitFor(() => {
      expect(clipboard.copyText).toHaveBeenCalledWith('SELECT id, total FROM invoices;');
    });

    // Markdown 代码块统一走 SideBySideDiffCard（CodeBlockCard 入口）。
    const diffBlock = screen.getByTestId('side-by-side-diff-card');
    expect(diffBlock).toBeTruthy();
    expect(screen.getByTestId('diff-stats-additions').textContent).toBe('+1');
    expect(screen.getByTestId('diff-stats-deletions').textContent).toBe('-1');
    expect(diffBlock.querySelector('[data-diff-line="add"]')).toBeTruthy();
    expect(diffBlock.querySelector('[data-diff-line="remove"]')).toBeTruthy();
  });

  it('仅安全外链渲染带 rel="noopener noreferrer" target="_blank" 的 <a>，拦截 javascript: XSS', () => {
    const md =
      'Open [Portal](https://autoflow.example) and [Evil](javascript:alert(1)) <script>alert(2)</script>';
    const { container } = render(<MarkdownView source={md} disableCollapse />);

    const anchors = container.querySelectorAll('a');
    expect(anchors).toHaveLength(1);
    expect(anchors[0].getAttribute('href')).toBe('https://autoflow.example');
    expect(anchors[0].getAttribute('target')).toBe('_blank');
    expect(anchors[0].getAttribute('rel')).toBe('noopener noreferrer');
    expect(container.querySelector('script')).toBeNull();
    expect(container.textContent).toContain('Evil');
  });
});

describe('artifact-format.util — 10 类格式嗅探与 UTF-8 截断判断', () => {
  it('按扩展名、MIME、内容特征准确嗅探全部 10 类格式', () => {
    expect(detectArtifactFormat({ name: 'ledger.csv', content: 'a,b\n1,2' })).toBe('csv');
    expect(detectArtifactFormat({ name: 'ledger.tsv', content: 'a\tb\n1\t2' })).toBe('tsv');
    expect(detectArtifactFormat({ name: 'summary.json', content: '{"ok":true}' })).toBe('json');
    expect(detectArtifactFormat({ name: 'README.md', content: '# Title' })).toBe('markdown');
    expect(
      detectArtifactFormat({
        name: 'fix.patch',
        content: '@@ -1 +1 @@\n-a\n+b',
      }),
    ).toBe('diff');
    expect(
      detectArtifactFormat({
        name: 'report.html',
        content: '<html><body>Hi</body></html>',
      }),
    ).toBe('html');
    expect(detectArtifactFormat({ name: 'chart.svg', content: '<svg></svg>' })).toBe('svg');
    expect(detectArtifactFormat({ name: 'shot.png', kind: 'image' })).toBe('image');
    expect(detectArtifactFormat({ name: 'archive.bin', kind: 'binary' })).toBe('binary');
    expect(
      detectArtifactFormat({
        name: 'notes.log',
        content: 'plain line 1\nplain line 2',
      }),
    ).toBe('text');

    // 无扩展名时靠内容特征嗅探
    expect(
      detectArtifactFormat({
        name: 'output',
        content: 'diff --git a/x.ts b/x.ts\n@@ -1 +1 @@\n-a\n+b',
      }),
    ).toBe('diff');
    expect(
      detectArtifactFormat({
        name: 'output',
        content: '<!DOCTYPE html><html><body>OK</body></html>',
      }),
    ).toBe('html');
    expect(
      detectArtifactFormat({
        name: 'output',
        content: '[{"id":1,"name":"A"}]',
      }),
    ).toBe('json');
    expect(
      detectArtifactFormat({
        name: 'output',
        content: 'col1,col2\n10,20\n30,40',
      }),
    ).toBe('csv');
    expect(
      detectArtifactFormat({
        name: 'output',
        content: '# Report\n\n- Item 1\n- Item 2',
      }),
    ).toBe('markdown');
  });

  it('isRichPreviewTruncated 按 UTF-8 字节数比较，中文/emoji 不误报截断', () => {
    expect(isRichPreviewTruncated({ truncated: false, size: 6, content: '中文' })).toBe(false);
    expect(isRichPreviewTruncated({ truncated: false, size: 4, content: '😀' })).toBe(false);
    expect(isRichPreviewTruncated({ truncated: false, size: 50, content: '中文' })).toBe(true);
    expect(isRichPreviewTruncated({ truncated: true, size: 6, content: '中文' })).toBe(true);
  });
});

describe('CsvTablePreview — 引号转义、过滤、排序、单元格复制与大文件截断', () => {
  it('正确解析带引号转义与内嵌换行的 CSV 及 JSON 对象数组，并遵守 1000 行上限', () => {
    const csv = '\uFEFFName,Note,Amount\n"ACME, ""Corp""","Line 1\nLine 2",1200.50\nBeta,Plain,350';
    const parsed = parseDelimitedTable(csv, ',');
    expect(parsed.columns.map((c) => c.title)).toEqual(['Name', 'Note', 'Amount']);
    expect(parsed.rows[0]).toEqual(['ACME, "Corp"', 'Line 1\nLine 2', '1200.50']);
    expect(parsed.rows[1]).toEqual(['Beta', 'Plain', '350']);

    const jsonTable = parseJsonTable('[{"sku":"A1","qty":10},{"sku":"B2","qty":5,"flag":true}]');
    expect(jsonTable?.columns.map((c) => c.title)).toEqual(['sku', 'qty', 'flag']);
    expect(jsonTable?.rows).toEqual([
      ['A1', '10', ''],
      ['B2', '5', 'true'],
    ]);

    // 验证行数截断保护
    const manyRows = [
      'id,val',
      ...Array.from({ length: 1205 }, (_, i) => `${i + 1},v${i + 1}`),
    ].join('\n');
    const capped = parseDelimitedTable(manyRows, ',', 1000);
    expect(capped.shownRows).toBe(1000);
    expect(capped.totalRows).toBe(1205);
    expect(capped.isRowCapped).toBe(true);
  });

  it('支持关键词过滤、单击单元格复制、复制 TSV/CSV 与大文件温和截断提示', async () => {
    const csv = [
      'Order,Vendor,Amount',
      'ORD-001,Alpha,500',
      'ORD-002,Beta,1200',
      'ORD-003,Gamma,300',
    ].join('\n');

    render(<CsvTablePreview content={csv} format="csv" sourceTruncated />);
    expect(screen.getByTestId('csv-truncation-alert')).toBeTruthy();
    expect(screen.getByTestId('csv-row-count').textContent).toContain('3 / 3');

    // 关键词过滤
    fireEvent.change(screen.getByTestId('csv-filter-input'), {
      target: { value: 'beta' },
    });
    expect(screen.getByTestId('csv-row-count').textContent).toContain('1 / 3');

    // 单击单元格复制
    const cells = screen.getAllByTestId('csv-cell');
    fireEvent.click(cells[0]);
    await waitFor(() => {
      expect(clipboard.copyText).toHaveBeenCalledWith('ORD-002');
    });

    // 复制当前过滤后的 TSV
    fireEvent.click(screen.getByTestId('csv-copy-tsv-btn'));
    await waitFor(() => {
      expect(clipboard.copyText).toHaveBeenCalledWith('Order\tVendor\tAmount\nORD-002\tBeta\t1200');
    });
  });
});

describe('DiffCodePreview — Unified / Split 双视图与增删统计', () => {
  const sampleDiff = [
    'diff --git a/src/billing.ts b/src/billing.ts',
    '--- a/src/billing.ts',
    '+++ b/src/billing.ts',
    '@@ -12,3 +12,4 @@ export function calcTotal() {',
    ' const tax = 0.08;',
    '-return subtotal;',
    '+const fee = subtotal * tax;',
    '+return subtotal + fee;',
    ' }',
  ].join('\n');

  it('正确解析增删计数并在 Unified 与 Split 视图之间切换', () => {
    const parsed = parseUnifiedDiff(sampleDiff);
    expect(parsed.totalAdditions).toBe(2);
    expect(parsed.totalDeletions).toBe(1);
    expect(parsed.files[0]?.displayPath).toBe('src/billing.ts');

    render(<DiffCodePreview content={sampleDiff} />);
    const root = screen.getByTestId('diff-code-preview');
    expect(root.getAttribute('data-view-mode')).toBe('unified');
    expect(screen.getByTestId('diff-stat-additions').textContent).toBe('+2');
    expect(screen.getByTestId('diff-stat-deletions').textContent).toBe('-1');

    // 切换至 Split 视图
    fireEvent.click(screen.getByText('Split'));
    expect(root.getAttribute('data-view-mode')).toBe('split');
    expect(root.querySelector('[data-diff-side="left"][data-diff-kind="del"]')).toBeTruthy();
    expect(root.querySelector('[data-diff-side="right"][data-diff-kind="add"]')).toBeTruthy();
  });
});

describe('SandboxedHtmlPreview — 严格沙箱隔离与源码切换', () => {
  it('iframe 强制设置 sandbox="allow-scripts" 与 referrerPolicy="no-referrer"，严禁 allow-same-origin', () => {
    const html =
      '<!doctype html><html><body><h1>Monthly Report</h1><script>console.log(1)</script></body></html>';
    render(<SandboxedHtmlPreview content={html} title="Monthly Report" />);

    const iframe = screen.getByTestId('sandboxed-html-iframe') as HTMLIFrameElement;
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(iframe.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(iframe.getAttribute('srcdoc')).toBe(html);

    // 切换源码视图
    fireEvent.click(screen.getByText('Source'));
    expect(screen.queryByTestId('sandboxed-html-iframe')).toBeNull();
    expect(screen.getByTestId('sandboxed-html-source').textContent).toContain('Monthly Report');
  });
});

describe('ArtifactRichViewer — 统一入口自动分发与动态双语支持', () => {
  it('自动分发 HTML / JSON 对象数组 / Markdown / 图片与二进制产物，并支持外层源码切换', () => {
    const { rerender } = render(
      <ArtifactRichViewer
        name="reconcile.csv"
        mimeType="text/csv"
        kind="text"
        content={'id,status\n1,paid\n2,open'}
        size={24}
      />,
    );
    expect(screen.getByTestId('artifact-rich-viewer').getAttribute('data-artifact-format')).toBe(
      'csv',
    );
    expect(screen.getByTestId('csv-table-preview')).toBeTruthy();

    // 切换原始纯文本源码
    fireEvent.click(screen.getByText('Source'));
    expect(screen.getByTestId('rich-preview-raw-text')).toBeTruthy();

    // JSON 对象数组自动提供 Tree + Table 视图
    rerender(
      <ArtifactRichViewer
        name="records.json"
        mimeType="application/json"
        kind="text"
        content='[{"id":1,"name":"Alpha"},{"id":2,"name":"Beta"}]'
        size={48}
      />,
    );
    expect(screen.getByTestId('artifact-rich-viewer').getAttribute('data-artifact-format')).toBe(
      'json',
    );
    expect(screen.getByTestId('json-tree-body')).toBeTruthy();
    fireEvent.click(screen.getByText('Table'));
    expect(screen.getByTestId('csv-table-preview')).toBeTruthy();

    // 图片预览与加载失败降级
    rerender(
      <ArtifactRichViewer
        name="chart.png"
        mimeType="image/png"
        kind="image"
        imageUrl="blob:http://localhost/mock-chart"
        size={4096}
      />,
    );
    expect(screen.getByTestId('rich-preview-image')).toBeTruthy();

    // 二进制产物
    rerender(
      <ArtifactRichViewer
        name="dump.bin"
        mimeType="application/octet-stream"
        kind="binary"
        content={null}
        size={10240}
      />,
    );
    expect(screen.getByTestId('rich-preview-binary')).toBeTruthy();
  });

  it('当全局 i18n 字典注入中文 richPreview.* 词条时自动切换中文文案', async () => {
    i18n.addResourceBundle(
      'zh',
      'translation',
      { 'richPreview.htmlSandboxBadge': '沙箱隔离' },
      true,
      true,
    );
    await setLanguage('zh');
    render(<SandboxedHtmlPreview content="<html><body>OK</body></html>" />);
    expect(screen.getByText('沙箱隔离')).toBeTruthy();
  });
});
