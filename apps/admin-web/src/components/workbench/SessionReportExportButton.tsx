import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Dropdown,
  Empty,
  Modal,
  Segmented,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { ButtonProps, DropdownProps, MenuProps } from 'antd';
import {
  CheckOutlined,
  CodeOutlined,
  CopyOutlined,
  DownOutlined,
  DownloadOutlined,
  ExportOutlined,
  FileMarkdownOutlined,
  FileTextOutlined,
  PrinterOutlined,
  SafetyCertificateOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import '../../i18n';
import {
  downloadSessionJsonTranscript,
  downloadSessionReportFile,
  extractMarkdownSummary,
  fetchSessionHtmlReport,
  fetchSessionMarkdownReport,
  fetchSessionRawTranscript,
  formatReportBytes,
  formatReportCostMicroUsd,
  hardenReportHtml,
  openPrintableHtmlReport,
  type SessionReportExportPayload,
  type SessionReportFormat,
  type SessionReportStats,
} from '../../api/sessionExport';
import { FONT_STACKS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { getErrMsg, showApiError } from '../../utils/error';
import { message } from '../../utils/toast';

export interface SessionReportExportButtonProps {
  /** Agent session UUID. The button stays disabled when empty. */
  sessionId: string | null | undefined;
  /** Optional session title displayed in the preview modal subtitle. */
  sessionTitle?: string | null;
  /** AntD button size; defaults to `small` to fit workbench headers cleanly. */
  size?: ButtonProps['size'];
  /** AntD button visual variant; defaults to `default`. */
  type?: ButtonProps['type'];
  /** Optional extra CSS class (e.g. `cxwb-toggle` in WorkbenchCenter). */
  className?: string;
  /** Additional disabled flag on top of missing `sessionId`. */
  disabled?: boolean;
  /** Dropdown placement; defaults to `bottomRight`. */
  placement?: DropdownProps['placement'];
  /** Optional `data-testid` override for E2E / component tests. */
  testId?: string;
}

type ExportMenuAction = 'markdown-preview' | 'html-pdf' | 'copy-summary' | 'raw-json';
type MarkdownPreviewMode = 'rendered' | 'source';

interface BilingualCopy {
  buttonLabel: string;
  noSessionTooltip: string;
  menuMarkdownTitle: string;
  menuMarkdownDesc: string;
  menuHtmlTitle: string;
  menuHtmlDesc: string;
  menuCopySummaryTitle: string;
  menuCopySummaryDesc: string;
  menuRawJsonTitle: string;
  menuRawJsonDesc: string;
  modalMarkdownTitle: string;
  modalHtmlTitle: string;
  loadingReport: string;
  loadErrorTitle: string;
  loadErrorFallback: string;
  retry: string;
  close: string;
  copyMarkdown: string;
  copied: string;
  downloadMd: string;
  downloadHtml: string;
  printPdf: string;
  viewRendered: string;
  viewSource: string;
  statSteps: string;
  statTools: string;
  statToolsFailed: (n: number) => string;
  statApprovals: string;
  statApprovalsPending: (n: number) => string;
  statDeliverables: string;
  statCost: string;
  statTokens: (n: string) => string;
  unrecorded: string;
  truncatedTag: string;
  truncatedTooltip: (tools: number, steps: number, deliverables: boolean) => string;
  exportedAtLabel: string;
  redactedBadge: string;
  htmlPrintHint: string;
  htmlIframeTitle: string;
  emptyReport: string;
  toastCopiedFull: string;
  toastCopiedSummary: string;
  toastCopyFailed: string;
  toastDownloaded: (filename: string) => string;
  toastPrintOpened: string;
  toastPopupBlocked: string;
  toastPrintUnsupported: string;
  toastExportFailed: string;
}

const COPY_ZH: BilingualCopy = {
  buttonLabel: '导出报告',
  noSessionTooltip: '请先选择或启动一个会话',
  menuMarkdownTitle: '预览并下载 Markdown 报告',
  menuMarkdownDesc: '查看统计指标与排版预览，一键复制或下载 .md',
  menuHtmlTitle: '导出可打印 HTML / PDF 报告',
  menuHtmlDesc: '预览并下载自包含 .html，或新窗口安全打印导出 PDF',
  menuCopySummaryTitle: '快速复制 Markdown 摘要',
  menuCopySummaryDesc: '一键拉取元信息与执行摘要，直接粘贴进工单 / Wiki',
  menuRawJsonTitle: '导出原始 JSON 转录',
  menuRawJsonDesc: '下载完整原始 .json 会话、步骤与工具调用数据',
  modalMarkdownTitle: 'Markdown 会话报告预览',
  modalHtmlTitle: '可打印 HTML / PDF 会话报告',
  loadingReport: '正在生成已脱敏的会话报告…',
  loadErrorTitle: '报告生成失败',
  loadErrorFallback: '无法加载会话报告，请稍后重试',
  retry: '重试',
  close: '关闭',
  copyMarkdown: '复制 Markdown',
  copied: '已复制',
  downloadMd: '下载 .md',
  downloadHtml: '下载 .html',
  printPdf: '新窗打印 / 导出 PDF',
  viewRendered: '排版预览',
  viewSource: 'Markdown 源码',
  statSteps: '步数',
  statTools: '工具调用',
  statToolsFailed: (n) => `${n} 异常`,
  statApprovals: '审批',
  statApprovalsPending: (n) => `${n} 待处理`,
  statDeliverables: '交付物',
  statCost: '成本',
  statTokens: (n) => `${n} tokens`,
  unrecorded: '未记录',
  truncatedTag: '已安全截断',
  truncatedTooltip: (tools, steps, deliverables) => {
    const parts: string[] = [];
    if (tools > 0) parts.push(`${tools} 条工具输出`);
    if (steps > 0) parts.push(`${steps} 条步骤正文`);
    if (deliverables) parts.push('交付物清单');
    const zhSep = '\u3001';
    return `凭据脱敏后已按上限安全截断：${parts.join(zhSep)}`;
  },
  exportedAtLabel: '导出时间',
  redactedBadge: '已自动脱敏 · 仅限授权成员查看',
  htmlPrintHint: '零外链自包含 HTML；点击「新窗打印 / 导出 PDF」后可在打印对话框选择「另存为 PDF」',
  htmlIframeTitle: '会话 HTML 报告安全预览',
  emptyReport: '报告正文为空',
  toastCopiedFull: '已复制完整 Markdown 报告到剪贴板',
  toastCopiedSummary: '已复制 Markdown 会话摘要到剪贴板',
  toastCopyFailed: '写入剪贴板失败，请检查浏览器权限或切换源码手动复制',
  toastDownloaded: (filename) => `已开始下载 ${filename}`,
  toastPrintOpened: '已在新窗口打开安全打印视图，可在打印对话框中选择「另存为 PDF」',
  toastPopupBlocked: '浏览器拦截了打印弹窗，请允许本站弹窗，或点击「下载 .html」后按 Ctrl+P / Cmd+P 打印 PDF',
  toastPrintUnsupported: '当前环境不支持打开新窗口，请点击「下载 .html」后本地打开打印',
  toastExportFailed: '会话导出失败，请稍后重试',
};

const COPY_EN: BilingualCopy = {
  buttonLabel: 'Export Report',
  noSessionTooltip: 'Select or start a session first',
  menuMarkdownTitle: 'Preview & Download Markdown Report',
  menuMarkdownDesc: 'Inspect metrics & preview, copy for tickets/Wiki or download .md',
  menuHtmlTitle: 'Export Printable HTML / PDF Report',
  menuHtmlDesc: 'Download standalone .html or safely print to PDF in a new window',
  menuCopySummaryTitle: 'Quick Copy Markdown Summary',
  menuCopySummaryDesc: 'Fetch metadata & executive summary straight to clipboard',
  menuRawJsonTitle: 'Export Raw JSON Transcript',
  menuRawJsonDesc: 'Download full raw .json session, steps, and tool calls',
  modalMarkdownTitle: 'Markdown Session Report Preview',
  modalHtmlTitle: 'Printable HTML / PDF Session Report',
  loadingReport: 'Generating redacted session report…',
  loadErrorTitle: 'Failed to load report',
  loadErrorFallback: 'Unable to load session report. Please try again.',
  retry: 'Retry',
  close: 'Close',
  copyMarkdown: 'Copy Markdown',
  copied: 'Copied',
  downloadMd: 'Download .md',
  downloadHtml: 'Download .html',
  printPdf: 'Print / Save PDF',
  viewRendered: 'Preview',
  viewSource: 'Raw Markdown',
  statSteps: 'Steps',
  statTools: 'Tool Calls',
  statToolsFailed: (n) => `${n} failed`,
  statApprovals: 'Approvals',
  statApprovalsPending: (n) => `${n} pending`,
  statDeliverables: 'Deliverables',
  statCost: 'Cost',
  statTokens: (n) => `${n} tokens`,
  unrecorded: 'N/A',
  truncatedTag: 'Truncated',
  truncatedTooltip: (tools, steps, deliverables) => {
    const parts: string[] = [];
    if (tools > 0) parts.push(`${tools} tool output(s)`);
    if (steps > 0) parts.push(`${steps} step body(ies)`);
    if (deliverables) parts.push('deliverables list');
    return `Safely truncated after secret redaction: ${parts.join(', ')}`;
  },
  exportedAtLabel: 'Exported',
  redactedBadge: 'Redacted · Authorized access only',
  htmlPrintHint: 'Self-contained HTML (zero external assets). Click "Print / Save PDF" and choose Save as PDF.',
  htmlIframeTitle: 'Sandboxed HTML session report preview',
  emptyReport: 'Report content is empty',
  toastCopiedFull: 'Full Markdown report copied to clipboard',
  toastCopiedSummary: 'Markdown session summary copied to clipboard',
  toastCopyFailed: 'Clipboard copy failed. Check browser permissions or copy from Raw Markdown.',
  toastDownloaded: (filename) => `Downloading ${filename}`,
  toastPrintOpened: 'Opened printable report in a new window — select "Save as PDF" in the print dialog.',
  toastPopupBlocked: 'Popup blocked by browser. Allow popups or download .html and press Ctrl+P / Cmd+P.',
  toastPrintUnsupported: 'New window printing is unavailable here. Download .html to print locally.',
  toastExportFailed: 'Session export failed. Please try again.',
};

// ---------------------------------------------------------------------------
// Safe pure-React Markdown preview renderer (supports GFM tables, multi-tick
// fenced code blocks, headings, blockquotes, lists, hr, inline formatting;
// zero dangerouslySetInnerHTML).
// ---------------------------------------------------------------------------

type InlineToken =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'bold'; children: InlineToken[] }
  | { type: 'italic'; children: InlineToken[] };

type ReportMdBlock =
  | { type: 'heading'; level: number; children: InlineToken[] }
  | { type: 'code'; lang: string; text: string }
  | { type: 'table'; headers: InlineToken[][]; rows: InlineToken[][][] }
  | { type: 'blockquote'; lines: InlineToken[][] }
  | { type: 'ul'; items: InlineToken[][] }
  | { type: 'ol'; items: InlineToken[][] }
  | { type: 'hr' }
  | { type: 'para'; children: InlineToken[] };

const INLINE_RE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|_[^_\n]+_)/g;
const HEADING_RE = /^(#{1,4})\s+(.*)$/;
const FENCE_OPEN_RE = /^\s*(`{3,})(.*)$/;
const HR_RE = /^\s*(?:-{3,}|\*{3,})\s*$/;
const UL_RE = /^\s*[-*]\s+/;
const OL_RE = /^\s*\d+[.)]\s+/;
const QUOTE_RE = /^\s*>\s?/;
const TABLE_SEP_RE = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/;

function parseInlineTokens(text: string): InlineToken[] {
  const out: InlineToken[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE_RE)) {
    const idx = match.index ?? 0;
    if (idx > last) {
      out.push({ type: 'text', text: text.slice(last, idx) });
    }
    const raw = match[0];
    if (raw.startsWith('`')) {
      out.push({ type: 'code', text: raw.slice(1, -1) });
    } else if (raw.startsWith('**')) {
      out.push({ type: 'bold', children: parseInlineTokens(raw.slice(2, -2)) });
    } else {
      out.push({ type: 'italic', children: parseInlineTokens(raw.slice(1, -1)) });
    }
    last = idx + raw.length;
  }
  if (last < text.length) {
    out.push({ type: 'text', text: text.slice(last) });
  }
  return out;
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) {
    trimmed = trimmed.slice(0, -1);
  }
  const cells: string[] = [];
  let buf = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      buf += '|';
      i += 1;
    } else if (trimmed[i] === '|') {
      cells.push(buf.trim());
      buf = '';
    } else {
      buf += trimmed[i];
    }
  }
  cells.push(buf.trim());
  return cells;
}

function parseReportMarkdown(source: string): ReportMdBlock[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ReportMdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (/^\s*$/.test(line)) {
      i += 1;
      continue;
    }

    const fenceOpen = FENCE_OPEN_RE.exec(line);
    if (fenceOpen) {
      const tickCount = fenceOpen[1].length;
      const lang = fenceOpen[2].trim();
      const closeRe = new RegExp(`^\\s*\`{${tickCount},}\\s*$`);
      const buf: string[] = [];
      i += 1;
      while (i < lines.length && !closeRe.test(lines[i])) {
        buf.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'code', lang, text: buf.join('\n') });
      continue;
    }

    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading[1].length,
        children: parseInlineTokens(heading[2].trim()),
      });
      i += 1;
      continue;
    }

    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      TABLE_SEP_RE.test(lines[i + 1])
    ) {
      const headers = splitTableRow(line).map(parseInlineTokens);
      const rows: InlineToken[][][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && !/^\s*$/.test(lines[i])) {
        rows.push(splitTableRow(lines[i]).map(parseInlineTokens));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const qLines: InlineToken[][] = [];
      while (i < lines.length && QUOTE_RE.test(lines[i])) {
        qLines.push(parseInlineTokens(lines[i].replace(QUOTE_RE, '').trim()));
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: qLines });
      continue;
    }

    if (UL_RE.test(line)) {
      const items: InlineToken[][] = [];
      while (i < lines.length && UL_RE.test(lines[i])) {
        items.push(parseInlineTokens(lines[i].replace(UL_RE, '').trim()));
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    if (OL_RE.test(line)) {
      const items: InlineToken[][] = [];
      while (i < lines.length && OL_RE.test(lines[i])) {
        items.push(parseInlineTokens(lines[i].replace(OL_RE, '').trim()));
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      !/^\s*$/.test(lines[i]) &&
      !FENCE_OPEN_RE.test(lines[i]) &&
      !HEADING_RE.test(lines[i]) &&
      !HR_RE.test(lines[i]) &&
      !QUOTE_RE.test(lines[i]) &&
      !UL_RE.test(lines[i]) &&
      !OL_RE.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1]))
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push({ type: 'para', children: parseInlineTokens(paraLines.join('\n')) });
  }

  return blocks;
}

function renderInlineNodes(nodes: InlineToken[], prefix: string): React.ReactNode {
  return nodes.map((node, idx) => {
    const key = `${prefix}-${idx}`;
    switch (node.type) {
      case 'code':
        return (
          <Typography.Text key={key} code style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}>
            {node.text}
          </Typography.Text>
        );
      case 'bold':
        return <strong key={key}>{renderInlineNodes(node.children, `${key}-b`)}</strong>;
      case 'italic':
        return <em key={key}>{renderInlineNodes(node.children, `${key}-i`)}</em>;
      default:
        return <span key={key}>{node.text}</span>;
    }
  });
}

function ReportMarkdownPreview({ source }: { source: string }) {
  const { token } = theme.useToken();
  const blocks = useMemo(() => parseReportMarkdown(source), [source]);

  return (
    <div style={{ fontSize: 13, lineHeight: 1.65, color: token.colorText }}>
      {blocks.map((block, idx) => {
        const key = `md-${idx}`;
        switch (block.type) {
          case 'heading': {
            const sizeMap: Record<number, number> = { 1: 19, 2: 16, 3: 14, 4: 13 };
            const isMajor = block.level <= 2;
            return (
              <div
                key={key}
                style={{
                  fontSize: sizeMap[block.level] ?? 13,
                  fontWeight: 600,
                  margin: block.level === 1 ? '4px 0 10px' : '16px 0 8px',
                  paddingBottom: isMajor ? 6 : 0,
                  borderBottom: isMajor ? `1px solid ${token.colorBorderSecondary}` : undefined,
                  color: token.colorTextHeading,
                }}
              >
                {renderInlineNodes(block.children, `${key}-h`)}
              </div>
            );
          }
          case 'code':
            return (
              <pre
                key={key}
                style={{
                  margin: '8px 0 12px',
                  padding: '10px 12px',
                  borderRadius: token.borderRadius,
                  background: token.colorFillQuaternary,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  fontFamily: FONT_STACKS.mono,
                  fontSize: 12,
                  lineHeight: 1.55,
                  overflowX: 'auto',
                  whiteSpace: 'pre',
                }}
              >
                <code>{block.text}</code>
              </pre>
            );
          case 'table':
            return (
              <div key={key} style={{ overflowX: 'auto', margin: '8px 0 14px' }}>
                <table
                  style={{
                    width: '100%',
                    borderCollapse: 'collapse',
                    fontSize: 12,
                    border: `1px solid ${token.colorBorderSecondary}`,
                  }}
                >
                  <thead>
                    <tr style={{ background: token.colorFillQuaternary }}>
                      {block.headers.map((cell, ci) => (
                        <th
                          key={ci}
                          style={{
                            textAlign: 'left',
                            padding: '6px 10px',
                            fontWeight: 600,
                            borderBottom: `1px solid ${token.colorBorderSecondary}`,
                            borderRight:
                              ci < block.headers.length - 1
                                ? `1px solid ${token.colorBorderSecondary}`
                                : undefined,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {renderInlineNodes(cell, `${key}-th-${ci}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, ri) => (
                      <tr key={ri}>
                        {block.headers.map((_, ci) => (
                          <td
                            key={ci}
                            style={{
                              padding: '6px 10px',
                              verticalAlign: 'top',
                              borderBottom:
                                ri < block.rows.length - 1
                                  ? `1px solid ${token.colorBorderSecondary}`
                                  : undefined,
                              borderRight:
                                ci < block.headers.length - 1
                                  ? `1px solid ${token.colorBorderSecondary}`
                                  : undefined,
                              wordBreak: 'break-word',
                            }}
                          >
                            {renderInlineNodes(row[ci] ?? [], `${key}-td-${ri}-${ci}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'blockquote':
            return (
              <blockquote
                key={key}
                style={{
                  margin: '8px 0 12px',
                  padding: '8px 12px',
                  borderLeft: `3px solid ${token.colorPrimaryBorder}`,
                  background: token.colorFillQuaternary,
                  borderRadius: `0 ${token.borderRadiusSM}px ${token.borderRadiusSM}px 0`,
                  color: token.colorTextSecondary,
                }}
              >
                {block.lines.map((lineNodes, li) => (
                  <div key={li}>{renderInlineNodes(lineNodes, `${key}-q-${li}`)}</div>
                ))}
              </blockquote>
            );
          case 'ul':
            return (
              <ul key={key} style={{ margin: '6px 0 10px', paddingLeft: 20 }}>
                {block.items.map((item, li) => (
                  <li key={li} style={{ marginBottom: 4 }}>
                    {renderInlineNodes(item, `${key}-ul-${li}`)}
                  </li>
                ))}
              </ul>
            );
          case 'ol':
            return (
              <ol key={key} style={{ margin: '6px 0 10px', paddingLeft: 20 }}>
                {block.items.map((item, li) => (
                  <li key={li} style={{ marginBottom: 4 }}>
                    {renderInlineNodes(item, `${key}-ol-${li}`)}
                  </li>
                ))}
              </ol>
            );
          case 'hr':
            return (
              <hr
                key={key}
                style={{
                  border: 0,
                  borderTop: `1px solid ${token.colorBorderSecondary}`,
                  margin: '14px 0',
                }}
              />
            );
          default:
            return (
              <Typography.Paragraph
                key={key}
                style={{ margin: '6px 0', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
              >
                {renderInlineNodes(block.children, `${key}-p`)}
              </Typography.Paragraph>
            );
        }
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Stats summary strip rendered at the top of the report preview modal
// ---------------------------------------------------------------------------

function ReportStatsStrip({
  stats,
  copy,
  locale,
}: {
  stats: SessionReportStats;
  copy: BilingualCopy;
  locale: string;
}) {
  const { token } = theme.useToken();
  const fmt = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  const totalTokens = (stats.totalTokensIn || 0) + (stats.totalTokensOut || 0);
  const costText = formatReportCostMicroUsd(stats.totalCostMicroUsd, copy.unrecorded);
  const isTruncated =
    stats.truncatedToolOutputs > 0 ||
    stats.truncatedSteps > 0 ||
    stats.deliverablesTruncated;

  const pillStyle: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    padding: '4px 10px',
    borderRadius: token.borderRadius,
    background: token.colorFillQuaternary,
    border: `1px solid ${token.colorBorderSecondary}`,
    fontSize: 12,
    lineHeight: 1.4,
  };

  return (
    <div
      data-testid="session-report-stats"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 8,
        marginBottom: 12,
      }}
    >
      <div style={pillStyle} data-testid="session-report-stat-steps">
        <Typography.Text type="secondary">{copy.statSteps}</Typography.Text>
        <Typography.Text strong>{fmt.format(stats.totalSteps)}</Typography.Text>
      </div>

      <div style={pillStyle} data-testid="session-report-stat-tools">
        <Typography.Text type="secondary">{copy.statTools}</Typography.Text>
        <Typography.Text strong>{fmt.format(stats.totalToolCalls)}</Typography.Text>
        {stats.failedToolCalls > 0 ? (
          <Tag color="error" style={{ marginInlineEnd: 0 }}>
            {copy.statToolsFailed(stats.failedToolCalls)}
          </Tag>
        ) : null}
      </div>

      <div style={pillStyle} data-testid="session-report-stat-approvals">
        <Typography.Text type="secondary">{copy.statApprovals}</Typography.Text>
        <Typography.Text strong>{fmt.format(stats.totalApprovals)}</Typography.Text>
        {stats.pendingApprovals > 0 ? (
          <Tag color="warning" style={{ marginInlineEnd: 0 }}>
            {copy.statApprovalsPending(stats.pendingApprovals)}
          </Tag>
        ) : null}
      </div>

      <div style={pillStyle} data-testid="session-report-stat-deliverables">
        <Typography.Text type="secondary">{copy.statDeliverables}</Typography.Text>
        <Typography.Text strong>{fmt.format(stats.totalDeliverables)}</Typography.Text>
      </div>

      <div style={pillStyle} data-testid="session-report-stat-cost">
        <Typography.Text type="secondary">{copy.statCost}</Typography.Text>
        <Typography.Text strong style={{ fontFamily: FONT_STACKS.mono }}>
          {costText}
        </Typography.Text>
        {totalTokens > 0 ? (
          <Typography.Text type="secondary" style={{ fontSize: 11 }}>
            ({copy.statTokens(fmt.format(totalTokens))})
          </Typography.Text>
        ) : null}
      </div>

      {isTruncated ? (
        <Tooltip
          title={copy.truncatedTooltip(
            stats.truncatedToolOutputs,
            stats.truncatedSteps,
            stats.deliverablesTruncated,
          )}
        >
          <Tag
            color="warning"
            icon={<WarningOutlined aria-hidden />}
            style={{ marginInlineEnd: 0 }}
          >
            {copy.truncatedTag}
          </Tag>
        </Tooltip>
      ) : null}
    </div>
  );
}

function formatExportedTimestamp(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return date.toLocaleString(locale, { hour12: false });
  } catch {
    return iso;
  }
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; name?: unknown };
  return e.code === 'ERR_CANCELED' || e.name === 'AbortError' || e.name === 'CanceledError';
}

// ---------------------------------------------------------------------------
// Main Component: SessionReportExportButton
// ---------------------------------------------------------------------------

/**
 * Workbench session readable report export dropdown & preview modal.
 *
 * Consumes W44-4 endpoints:
 * - `GET /api/agent/sessions/:id/export/markdown`
 * - `GET /api/agent/sessions/:id/export/html`
 * - `GET /api/agent/sessions/:id/export` (raw JSON transcript)
 */
export function SessionReportExportButton({
  sessionId,
  sessionTitle,
  size = 'small',
  type = 'default',
  className,
  disabled = false,
  placement = 'bottomRight',
  testId = 'session-report-export-button',
}: SessionReportExportButtonProps) {
  const { i18n } = useTranslation();
  const { token } = theme.useToken();

  const isEn = (i18n.language || 'zh').toLowerCase().startsWith('en');
  const lang: 'zh' | 'en' = isEn ? 'en' : 'zh';
  const locale = isEn ? 'en-US' : 'zh-CN';
  const copy = isEn ? COPY_EN : COPY_ZH;

  const cleanSessionId = sessionId?.trim() || '';
  const isDisabled = disabled || !cleanSessionId;

  // Direct action state (quick copy summary / raw JSON download)
  const [directBusy, setDirectBusy] = useState(false);
  const directLockRef = useRef(false);
  const directAbortRef = useRef<AbortController | null>(null);

  // Preview modal state (shared cleanly between Markdown preview and HTML/PDF preview)
  const [modalFormat, setModalFormat] = useState<SessionReportFormat | null>(null);
  const [modalLoading, setModalLoading] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [payload, setPayload] = useState<SessionReportExportPayload | null>(null);
  const [mdViewMode, setMdViewMode] = useState<MarkdownPreviewMode>('rendered');
  const [copiedFull, setCopiedFull] = useState(false);

  const modalAbortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const copiedTimerRef = useRef<number | null>(null);

  // Reset modal & abort in-flight fetches whenever sessionId changes or component unmounts
  useEffect(() => {
    modalAbortRef.current?.abort();
    modalAbortRef.current = null;
    directAbortRef.current?.abort();
    directAbortRef.current = null;
    directLockRef.current = false;
    setDirectBusy(false);
    setModalFormat(null);
    setModalLoading(false);
    setModalError(null);
    setPayload(null);
    setCopiedFull(false);

    return () => {
      modalAbortRef.current?.abort();
      directAbortRef.current?.abort();
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, [cleanSessionId]);

  const loadModalReport = useCallback(
    async (format: SessionReportFormat) => {
      if (!cleanSessionId) return;
      modalAbortRef.current?.abort();
      const controller = new AbortController();
      modalAbortRef.current = controller;
      const seq = ++requestSeqRef.current;

      setModalFormat(format);
      setModalLoading(true);
      setModalError(null);
      setPayload(null);
      setCopiedFull(false);
      if (format === 'markdown') {
        setMdViewMode('rendered');
      }

      try {
        const data =
          format === 'markdown'
            ? await fetchSessionMarkdownReport(cleanSessionId, controller.signal)
            : await fetchSessionHtmlReport(cleanSessionId, controller.signal);

        if (seq !== requestSeqRef.current || controller.signal.aborted) return;
        setPayload(data);
      } catch (err: unknown) {
        if (seq !== requestSeqRef.current || controller.signal.aborted || isAbortError(err)) {
          return;
        }
        setModalError(getErrMsg(err, copy.loadErrorFallback));
      } finally {
        if (seq === requestSeqRef.current) {
          setModalLoading(false);
        }
      }
    },
    [cleanSessionId, copy.loadErrorFallback],
  );

  const closeModal = useCallback(() => {
    modalAbortRef.current?.abort();
    modalAbortRef.current = null;
    requestSeqRef.current += 1;
    setModalFormat(null);
    setModalLoading(false);
    setModalError(null);
    setCopiedFull(false);
  }, []);

  const handleQuickCopySummary = useCallback(async () => {
    if (!cleanSessionId || directLockRef.current) return;
    directLockRef.current = true;
    setDirectBusy(true);
    directAbortRef.current?.abort();
    const controller = new AbortController();
    directAbortRef.current = controller;

    try {
      const report = await fetchSessionMarkdownReport(cleanSessionId, controller.signal);
      if (controller.signal.aborted) return;
      const summary = extractMarkdownSummary(report.content, report.stats, lang);
      const ok = await copyText(summary || report.content);
      if (ok) {
        message.success(copy.toastCopiedSummary);
      } else {
        message.error(copy.toastCopyFailed);
      }
    } catch (err: unknown) {
      if (!controller.signal.aborted && !isAbortError(err)) {
        showApiError(err, copy.toastExportFailed);
      }
    } finally {
      if (directAbortRef.current === controller) {
        directAbortRef.current = null;
      }
      directLockRef.current = false;
      setDirectBusy(false);
    }
  }, [cleanSessionId, copy.toastCopiedSummary, copy.toastCopyFailed, copy.toastExportFailed, lang]);

  const handleExportRawJson = useCallback(async () => {
    if (!cleanSessionId || directLockRef.current) return;
    directLockRef.current = true;
    setDirectBusy(true);
    directAbortRef.current?.abort();
    const controller = new AbortController();
    directAbortRef.current = controller;

    try {
      const transcript = await fetchSessionRawTranscript(cleanSessionId, controller.signal);
      if (controller.signal.aborted) return;
      const filename = downloadSessionJsonTranscript(cleanSessionId, transcript);
      message.success(copy.toastDownloaded(filename));
    } catch (err: unknown) {
      if (!controller.signal.aborted && !isAbortError(err)) {
        showApiError(err, copy.toastExportFailed);
      }
    } finally {
      if (directAbortRef.current === controller) {
        directAbortRef.current = null;
      }
      directLockRef.current = false;
      setDirectBusy(false);
    }
  }, [cleanSessionId, copy]);

  const handleCopyFullMarkdown = useCallback(async () => {
    if (!payload?.content) return;
    const ok = await copyText(payload.content);
    if (!ok) {
      message.error(copy.toastCopyFailed);
      return;
    }
    setCopiedFull(true);
    message.success(copy.toastCopiedFull);
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = window.setTimeout(() => {
      setCopiedFull(false);
      copiedTimerRef.current = null;
    }, 2200);
  }, [copy.toastCopiedFull, copy.toastCopyFailed, payload]);

  const handleDownloadModalReport = useCallback(() => {
    if (!payload || !modalFormat) return;
    const shortId = cleanSessionId.slice(0, 8) || 'session';
    const ext = modalFormat === 'markdown' ? 'md' : 'html';
    const filename = downloadSessionReportFile(
      payload,
      `agent-session-${shortId}.${ext}`,
    );
    message.success(copy.toastDownloaded(filename));
  }, [cleanSessionId, copy, modalFormat, payload]);

  const handlePrintHtmlReport = useCallback(() => {
    if (!payload?.content) return;
    const result = openPrintableHtmlReport(payload.content);
    if (result.ok) {
      message.info(copy.toastPrintOpened, 4);
      return;
    }
    if (result.reason === 'popup_blocked') {
      message.warning(copy.toastPopupBlocked, 5);
    } else {
      message.warning(copy.toastPrintUnsupported, 4);
    }
  }, [copy.toastPopupBlocked, copy.toastPrintOpened, copy.toastPrintUnsupported, payload]);

  const handleMenuClick = useCallback<NonNullable<MenuProps['onClick']>>(
    ({ key }) => {
      switch (key as ExportMenuAction) {
        case 'markdown-preview':
          void loadModalReport('markdown');
          break;
        case 'html-pdf':
          void loadModalReport('html');
          break;
        case 'copy-summary':
          void handleQuickCopySummary();
          break;
        case 'raw-json':
          void handleExportRawJson();
          break;
      }
    },
    [handleExportRawJson, handleQuickCopySummary, loadModalReport],
  );

  const menuItems = useMemo<MenuProps['items']>(
    () => [
      {
        key: 'markdown-preview',
        icon: <FileMarkdownOutlined aria-hidden />,
        label: (
          <div style={{ paddingBlock: 2, maxWidth: 290 }}>
            <div style={{ fontWeight: 500, lineHeight: 1.35 }}>{copy.menuMarkdownTitle}</div>
            <Typography.Text type="secondary" style={{ fontSize: 11, display: 'block', marginTop: 2 }}>
              {copy.menuMarkdownDesc}
            </Typography.Text>
          </div>
        ),
      },
      {
        key: 'html-pdf',
        icon: <PrinterOutlined aria-hidden />,
        label: (
          <div style={{ paddingBlock: 2, maxWidth: 290 }}>
            <div style={{ fontWeight: 500, lineHeight: 1.35 }}>{copy.menuHtmlTitle}</div>
            <Typography.Text type="secondary" style={{ fontSize: 11, display: 'block', marginTop: 2 }}>
              {copy.menuHtmlDesc}
            </Typography.Text>
          </div>
        ),
      },
      {
        key: 'copy-summary',
        icon: <CopyOutlined aria-hidden />,
        label: (
          <div style={{ paddingBlock: 2, maxWidth: 290 }}>
            <div style={{ fontWeight: 500, lineHeight: 1.35 }}>{copy.menuCopySummaryTitle}</div>
            <Typography.Text type="secondary" style={{ fontSize: 11, display: 'block', marginTop: 2 }}>
              {copy.menuCopySummaryDesc}
            </Typography.Text>
          </div>
        ),
      },
      { type: 'divider' },
      {
        key: 'raw-json',
        icon: <CodeOutlined aria-hidden />,
        label: (
          <div style={{ paddingBlock: 2, maxWidth: 290 }}>
            <div style={{ fontWeight: 500, lineHeight: 1.35 }}>{copy.menuRawJsonTitle}</div>
            <Typography.Text type="secondary" style={{ fontSize: 11, display: 'block', marginTop: 2 }}>
              {copy.menuRawJsonDesc}
            </Typography.Text>
          </div>
        ),
      },
    ],
    [copy],
  );

  const hardenedHtml = useMemo(
    () => (modalFormat === 'html' && payload?.content ? hardenReportHtml(payload.content) : ''),
    [modalFormat, payload],
  );

  const triggerButton = (
    <Button
      size={size}
      type={type}
      className={className}
      icon={<ExportOutlined aria-hidden />}
      loading={directBusy}
      disabled={isDisabled}
      data-testid={testId}
      aria-label={copy.buttonLabel}
    >
      <Space size={4}>
        <span>{copy.buttonLabel}</span>
        <DownOutlined aria-hidden style={{ fontSize: 10 }} />
      </Space>
    </Button>
  );

  const modalTitleText =
    modalFormat === 'html' ? copy.modalHtmlTitle : copy.modalMarkdownTitle;

  const modalFooter = (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
      }}
    >
      <Typography.Text
        type="secondary"
        style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 6 }}
      >
        <SafetyCertificateOutlined aria-hidden />
        <span>{copy.redactedBadge}</span>
      </Typography.Text>
      <Space wrap>
        <Button onClick={closeModal} data-testid="session-report-modal-close">
          {copy.close}
        </Button>
        {modalFormat === 'markdown' ? (
          <>
            <Button
              icon={copiedFull ? <CheckOutlined aria-hidden /> : <CopyOutlined aria-hidden />}
              disabled={modalLoading || !payload?.content}
              onClick={() => void handleCopyFullMarkdown()}
              data-testid="session-report-copy-md"
            >
              {copiedFull ? copy.copied : copy.copyMarkdown}
            </Button>
            <Button
              type="primary"
              icon={<DownloadOutlined aria-hidden />}
              disabled={modalLoading || !payload}
              onClick={handleDownloadModalReport}
              data-testid="session-report-download-md"
            >
              {copy.downloadMd}
            </Button>
          </>
        ) : (
          <>
            <Button
              icon={<DownloadOutlined aria-hidden />}
              disabled={modalLoading || !payload}
              onClick={handleDownloadModalReport}
              data-testid="session-report-download-html"
            >
              {copy.downloadHtml}
            </Button>
            <Button
              type="primary"
              icon={<PrinterOutlined aria-hidden />}
              disabled={modalLoading || !payload?.content}
              onClick={handlePrintHtmlReport}
              data-testid="session-report-print-pdf"
            >
              {copy.printPdf}
            </Button>
          </>
        )}
      </Space>
    </div>
  );

  return (
    <>
      {isDisabled && !cleanSessionId ? (
        <Tooltip title={copy.noSessionTooltip}>
          <span>{triggerButton}</span>
        </Tooltip>
      ) : (
        <Dropdown
          trigger={['click']}
          placement={placement}
          disabled={isDisabled || directBusy}
          menu={{ items: menuItems, onClick: handleMenuClick }}
        >
          {triggerButton}
        </Dropdown>
      )}

      <Modal
        open={modalFormat !== null}
        onCancel={closeModal}
        width={900}
        destroyOnHidden
        centered
        footer={modalFooter}
        styles={{ body: { paddingTop: 12 } }}
        title={
          <Space size={8} wrap>
            {modalFormat === 'html' ? (
              <PrinterOutlined aria-hidden />
            ) : (
              <FileMarkdownOutlined aria-hidden />
            )}
            <span>{modalTitleText}</span>
            {sessionTitle?.trim() ? (
              <Typography.Text
                type="secondary"
                ellipsis
                style={{ fontWeight: 400, fontSize: 13, maxWidth: 360 }}
              >
                · {sessionTitle.trim()}
              </Typography.Text>
            ) : cleanSessionId ? (
              <Typography.Text
                code
                style={{ fontWeight: 400, fontSize: 12, fontFamily: FONT_STACKS.mono }}
              >
                {cleanSessionId.slice(0, 8)}
              </Typography.Text>
            ) : null}
          </Space>
        }
      >
        {modalLoading ? (
          <div
            data-testid="session-report-loading"
            style={{
              minHeight: 320,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 12,
            }}
          >
            <Spin size="large" />
            <Typography.Text type="secondary">{copy.loadingReport}</Typography.Text>
          </div>
        ) : modalError ? (
          <div style={{ paddingBlock: 24 }} data-testid="session-report-error">
            <Alert
              type="error"
              showIcon
              title={copy.loadErrorTitle}
              description={modalError}
              action={
                modalFormat ? (
                  <Button
                    size="small"
                    onClick={() => void loadModalReport(modalFormat)}
                    data-testid="session-report-retry"
                  >
                    {copy.retry}
                  </Button>
                ) : undefined
              }
            />
          </div>
        ) : payload ? (
          <div>
            <ReportStatsStrip stats={payload.stats} copy={copy} locale={locale} />

            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                marginBottom: 10,
              }}
            >
              <Space size={8} wrap>
                <Typography.Text
                  code
                  style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}
                  data-testid="session-report-filename"
                >
                  {payload.filename}
                </Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {formatReportBytes(payload.stats.contentBytes)}
                </Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  · {copy.exportedAtLabel}: {formatExportedTimestamp(payload.exportedAt, locale)}
                </Typography.Text>
              </Space>

              {modalFormat === 'markdown' ? (
                <Segmented<MarkdownPreviewMode>
                  size="small"
                  value={mdViewMode}
                  onChange={setMdViewMode}
                  options={[
                    {
                      value: 'rendered',
                      label: copy.viewRendered,
                      icon: <FileTextOutlined aria-hidden />,
                    },
                    {
                      value: 'source',
                      label: copy.viewSource,
                      icon: <CodeOutlined aria-hidden />,
                    },
                  ]}
                />
              ) : null}
            </div>

            {modalFormat === 'html' ? (
              <Alert
                type="info"
                showIcon
                style={{ marginBottom: 10 }}
                title={copy.htmlPrintHint}
              />
            ) : null}

            {!payload.content.trim() ? (
              <div
                style={{
                  minHeight: 260,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  border: `1px solid ${token.colorBorderSecondary}`,
                  borderRadius: token.borderRadiusLG,
                }}
              >
                <Empty description={copy.emptyReport} />
              </div>
            ) : modalFormat === 'markdown' ? (
              <div
                data-testid="session-report-md-preview"
                style={{
                  height: '56vh',
                  minHeight: 320,
                  maxHeight: 560,
                  overflowY: 'auto',
                  padding: '16px 20px',
                  borderRadius: token.borderRadiusLG,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  background: token.colorBgContainer,
                }}
              >
                {mdViewMode === 'rendered' ? (
                  <ReportMarkdownPreview source={payload.content} />
                ) : (
                  <pre
                    data-testid="session-report-md-source"
                    style={{
                      margin: 0,
                      fontFamily: FONT_STACKS.mono,
                      fontSize: 12,
                      lineHeight: 1.6,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      color: token.colorText,
                    }}
                  >
                    {payload.content}
                  </pre>
                )}
              </div>
            ) : (
              <div
                data-testid="session-report-html-preview"
                style={{
                  height: '56vh',
                  minHeight: 340,
                  maxHeight: 580,
                  overflow: 'hidden',
                  borderRadius: token.borderRadiusLG,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  background: token.colorBgContainer,
                }}
              >
                <iframe
                  title={copy.htmlIframeTitle}
                  sandbox=""
                  srcDoc={hardenedHtml}
                  style={{
                    width: '100%',
                    height: '100%',
                    border: 0,
                    display: 'block',
                  }}
                />
              </div>
            )}
          </div>
        ) : null}
      </Modal>
    </>
  );
}

export default SessionReportExportButton;
