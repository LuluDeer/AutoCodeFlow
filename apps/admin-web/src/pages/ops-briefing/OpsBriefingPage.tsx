// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1839 > 900、OpsBriefingPage@L928 函数体 1032 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 企业自动化运行简报大屏页面（对接 `/api/ops-briefing/summary` 与 `/api/ops-briefing/markdown`）。
 *
 * 核心能力：
 * 1. 时间窗口切换（24h / 72h / 7 天）+ 一键刷新 + 复制 Markdown 简报 + 下载 `.md`；
 * 2. 企业运行健康分 SVG 圆环仪表卡（0–100 + 状态胶囊 + 降级分区温和提示）与 4 张核心 KPI 卡；
 * 3. 按严重度排序的优先待办处置清单（Action Items），点击直达治理页；
 * 4. 高频失败任务榜（Top Failing Tasks）+ 中英双语 Markdown 交接简报预览抽屉。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Drawer,
  Grid,
  Row,
  Segmented,
  Skeleton,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import {
  ApiOutlined,
  AuditOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  DownloadOutlined,
  ExclamationCircleOutlined,
  FileTextOutlined,
  ReloadOutlined,
  RightOutlined,
  RobotOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import {
  getOpsBriefingMarkdown,
  getOpsBriefingSummary,
  type OpsBriefingActionCategory,
  type OpsBriefingActionSeverity,
  type OpsBriefingHealthLevel,
  type OpsBriefingLang,
  type OpsBriefingWindowHours,
} from '../../api/opsBriefing';
import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { useReducedMotion } from '../../components/feedback/useReducedMotion';
import { MetricTile, PageCanvas, SectionBlock } from '../../components/ui/page-kit';
import { FONT_STACKS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { getErrMsg } from '../../utils/error';
import { formatDateTime } from '../../utils/timeFormat';
import { formatNumber, formatPercent } from '../../utils/numberFormat';
import { message } from '../../utils/toast';

const { Text, Paragraph } = Typography;

export interface OpsBriefingTopFailingTask {
  taskId: string;
  taskName: string;
  failCount: number;
  lastError?: string | null;
}

export interface OpsBriefingExecutionsSummary {
  total: number;
  succeeded: number;
  failed: number;
  running: number;
  passRatePct: number;
  topFailingTasks: OpsBriefingTopFailingTask[];
}

export interface OpsBriefingApprovalsSummary {
  pendingCount: number;
  oldestPendingMinutes: number | null;
}

export interface OpsBriefingSessionsSummary {
  totalInWindow: number;
  runningCount: number;
  waitingApprovalCount: number;
  failedCount: number;
}

export interface OpsBriefingIntegrationsSummary {
  unhealthyMcpCount: number;
  failingSubscriptionsCount: number;
  deadLetterCount: number;
  expiringCredentialsCount: number;
}

export interface OpsBriefingActionItem {
  severity: OpsBriefingActionSeverity;
  category: OpsBriefingActionCategory;
  titleZh: string;
  titleEn: string;
  detailZh?: string;
  detailEn?: string;
  route: string;
  count?: number;
}

export interface OpsBriefingSummary {
  generatedAt: string;
  windowHours: number;
  healthScore: number;
  healthLevel: OpsBriefingHealthLevel;
  executions: OpsBriefingExecutionsSummary;
  approvals: OpsBriefingApprovalsSummary;
  sessions: OpsBriefingSessionsSummary;
  integrations: OpsBriefingIntegrationsSummary;
  actionItems: OpsBriefingActionItem[];
  degradedSections: string[];
}

export interface OpsBriefingMarkdownResponse {
  markdown: string;
  generatedAt: string;
  healthScore: number;
  windowHours: number;
  lang?: OpsBriefingLang;
  filename?: string;
}

export interface OpsBriefingSummaryQuery {
  windowHours?: number;
}

export interface OpsBriefingMarkdownQuery {
  windowHours?: number;
  lang?: OpsBriefingLang;
}

type BiFn = (zh: string, en: string) => string;
type MarkdownViewMode = 'rendered' | 'raw';

const SEVERITY_ORDER: Record<OpsBriefingActionSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  info: 3,
};

function clampScore(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function safeCount(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  return Math.round(value);
}

function formatPassRate(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const clamped = Math.max(0, Math.min(100, value));
  const rounded = Math.round(clamped * 10) / 10;
  return formatPercent(rounded, 1, 0);
}

function formatWaitMinutes(minutes: number | null | undefined, bi: BiFn): string {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0) {
    return bi('等待时长未知', 'Wait time unavailable');
  }
  const rounded = Math.round(minutes);
  if (rounded < 1) return bi('不足 1 分钟', '< 1 min');
  if (rounded < 60) return bi(`${rounded} 分钟`, `${rounded}m`);
  const hours = Math.floor(rounded / 60);
  const restMins = rounded % 60;
  if (hours < 24) {
    return restMins > 0
      ? bi(`${hours} 小时 ${restMins} 分`, `${hours}h ${restMins}m`)
      : bi(`${hours} 小时`, `${hours}h`);
  }
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours > 0
    ? bi(`${days} 天 ${restHours} 小时`, `${days}d ${restHours}h`)
    : bi(`${days} 天`, `${days}d`);
}

function formatWindowLabel(windowHours: number, bi: BiFn): string {
  if (windowHours === 24) return bi('近 24 小时', 'Last 24h');
  if (windowHours === 72) return bi('近 72 小时', 'Last 72h');
  if (windowHours === 168) return bi('近 7 天', 'Last 7 days');
  return bi(`近 ${windowHours} 小时`, `Last ${windowHours}h`);
}

function resolveSectionLabel(section: string, bi: BiFn): string {
  switch (section.toLowerCase()) {
    case 'executions':
      return bi('任务执行统计', 'Task Executions');
    case 'approvals':
      return bi('人工审批积压', 'Pending Approvals');
    case 'sessions':
      return bi('数字员工会话', 'Employee Sessions');
    case 'integrations':
      return bi('外部集成与死信', 'Integrations & DLQ');
    case 'credentials':
      return bi('凭据生命周期', 'Credential Lifecycle');
    case 'mcp':
    case 'mcpservers':
    case 'mcp_servers':
      return bi('MCP 服务健康', 'MCP Servers');
    case 'subscriptions':
      return bi('事件订阅', 'Event Subscriptions');
    case 'deadletters':
    case 'dead_letters':
      return bi('死信队列', 'Dead Letters');
    default:
      return section;
  }
}

function resolveCategoryLabel(category: OpsBriefingActionCategory, bi: BiFn): string {
  switch (category) {
    case 'executions':
      return bi('任务执行', 'Executions');
    case 'approvals':
      return bi('人工审批', 'Approvals');
    case 'sessions':
      return bi('数字员工会话', 'Sessions');
    case 'integrations':
      return bi('集成告警', 'Integrations');
    case 'credentials':
      return bi('凭据安全', 'Credentials');
    default:
      return category;
  }
}

function resolveSafeRoute(route: string | null | undefined): string {
  const trimmed = typeof route === 'string' ? route.trim() : '';
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  return '/dashboard';
}

function buildFallbackFilename(windowHours: number, lang: OpsBriefingLang, generatedAt?: string): string {
  const datePart =
    generatedAt && !Number.isNaN(new Date(generatedAt).getTime())
      ? new Date(generatedAt).toISOString().slice(0, 10)
      : new Date().toISOString().slice(0, 10);
  return `ops-briefing-${windowHours}h-${lang}-${datePart}.md`;
}

function triggerMarkdownDownload(content: string, filename: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------------------------
// 轻量安全 Markdown 渲染器（零 dangerouslySetInnerHTML，适配 AntD 6 亮/暗令牌）
// ---------------------------------------------------------------------------

type InlineToken =
  | { type: 'text'; value: string }
  | { type: 'code'; value: string }
  | { type: 'bold'; value: string };

type MarkdownBlock =
  | { type: 'heading'; level: number; text: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'code'; content: string }
  | { type: 'quote'; lines: string[] }
  | { type: 'hr' }
  | { type: 'paragraph'; text: string };

const INLINE_RE = /(`[^`]+`|\*\*[^*]+\*\*)/g;

function parseInlineTokens(raw: string): InlineToken[] {
  const out: InlineToken[] = [];
  let cursor = 0;
  for (const match of raw.matchAll(INLINE_RE)) {
    const idx = match.index ?? 0;
    if (idx > cursor) {
      out.push({ type: 'text', value: raw.slice(cursor, idx) });
    }
    const tokenText = match[0];
    if (tokenText.startsWith('`') && tokenText.endsWith('`')) {
      out.push({ type: 'code', value: tokenText.slice(1, -1) });
    } else if (tokenText.startsWith('**') && tokenText.endsWith('**')) {
      out.push({ type: 'bold', value: tokenText.slice(2, -2) });
    } else {
      out.push({ type: 'text', value: tokenText });
    }
    cursor = idx + tokenText.length;
  }
  if (cursor < raw.length) {
    out.push({ type: 'text', value: raw.slice(cursor) });
  }
  return out;
}

function splitTableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  return /^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(trimmed);
}

function parseMarkdownBlocks(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'code', content: codeLines.join('\n') });
      continue;
    }

    if (/^[-*_]{3,}$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length,
        text: headingMatch[2].trim(),
      });
      i += 1;
      continue;
    }

    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparatorLine(lines[i + 1])
    ) {
      const headers = splitTableCells(trimmed);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().includes('|')) {
        rows.push(splitTableCells(lines[i]));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'quote', lines: quoteLines });
      continue;
    }

    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'list', ordered: false, items });
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'list', ordered: true, items });
      continue;
    }

    const paraLines: string[] = [trimmed];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^(#{1,4}\s+|```|[-*+]\s+|\d+\.\s+|>\s?|[-*_]{3,}$)/.test(lines[i].trim())
    ) {
      if (
        lines[i].trim().includes('|') &&
        i + 1 < lines.length &&
        isTableSeparatorLine(lines[i + 1])
      ) {
        break;
      }
      paraLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join(' ') });
  }

  return blocks;
}

function BriefingMarkdownContent({ markdown }: { markdown: string }) {
  const { token } = theme.useToken();
  const blocks = useMemo(() => parseMarkdownBlocks(markdown), [markdown]);

  const renderInline = useCallback(
    (raw: string, keyPrefix: string): ReactNode =>
      parseInlineTokens(raw).map((item, idx) => {
        const key = `${keyPrefix}-${idx}`;
        if (item.type === 'code') {
          return (
            <code
              key={key}
              style={{
                fontFamily: FONT_STACKS.mono,
                fontSize: token.fontSizeSM,
                padding: '1px 5px',
                borderRadius: token.borderRadiusSM,
                background: token.colorFillTertiary,
                color: token.colorText,
                wordBreak: 'break-word',
              }}
            >
              {item.value}
            </code>
          );
        }
        if (item.type === 'bold') {
          return <strong key={key}>{item.value}</strong>;
        }
        return <span key={key}>{item.value}</span>;
      }),
    [token.borderRadiusSM, token.colorFillTertiary, token.colorText, token.fontSizeSM],
  );

  return (
    <div
      data-testid="ops-briefing-markdown-rendered"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: token.sizeSM,
        color: token.colorText,
        lineHeight: 1.65,
      }}
    >
      {blocks.map((block, idx) => {
        const key = `md-block-${idx}`;
        switch (block.type) {
          case 'heading': {
            const sizeByLevel: Record<number, number | string> = {
              1: token.fontSizeHeading3,
              2: token.fontSizeHeading4,
              3: token.fontSizeHeading5,
              4: token.fontSizeLG,
            };
            return (
              <div
                key={key}
                style={{
                  fontSize: sizeByLevel[block.level] ?? token.fontSizeLG,
                  fontWeight: 600,
                  marginTop: idx === 0 ? 0 : token.sizeXS,
                  paddingBottom: block.level <= 2 ? 4 : 0,
                  borderBottom:
                    block.level <= 2 ? `1px solid ${token.colorBorderSecondary}` : 'none',
                }}
              >
                {renderInline(block.text, key)}
              </div>
            );
          }
          case 'table':
            return (
              <div key={key} style={{ overflowX: 'auto' }}>
                <table
                  style={{
                    width: '100%',
                    borderCollapse: 'collapse',
                    fontSize: token.fontSizeSM,
                    border: `1px solid ${token.colorBorderSecondary}`,
                  }}
                >
                  <thead>
                    <tr style={{ background: token.colorFillAlter }}>
                      {block.headers.map((header, hIdx) => (
                        <th
                          key={`${key}-h-${hIdx}`}
                          style={{
                            textAlign: 'left',
                            padding: '6px 10px',
                            borderBottom: `1px solid ${token.colorBorderSecondary}`,
                            fontWeight: 600,
                          }}
                        >
                          {renderInline(header, `${key}-h-${hIdx}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rIdx) => (
                      <tr key={`${key}-r-${rIdx}`}>
                        {row.map((cell, cIdx) => (
                          <td
                            key={`${key}-r-${rIdx}-c-${cIdx}`}
                            style={{
                              padding: '6px 10px',
                              borderBottom: `1px solid ${token.colorBorderSecondary}`,
                              verticalAlign: 'top',
                            }}
                          >
                            {renderInline(cell, `${key}-r-${rIdx}-c-${cIdx}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'list': {
            const ListTag = block.ordered ? 'ol' : 'ul';
            return (
              <ListTag
                key={key}
                style={{
                  margin: 0,
                  paddingInlineStart: 20,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                {block.items.map((item, iIdx) => (
                  <li key={`${key}-i-${iIdx}`}>{renderInline(item, `${key}-i-${iIdx}`)}</li>
                ))}
              </ListTag>
            );
          }
          case 'code':
            return (
              <pre
                key={key}
                style={{
                  margin: 0,
                  padding: token.paddingSM,
                  borderRadius: token.borderRadius,
                  background: token.colorFillAlter,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  fontFamily: FONT_STACKS.mono,
                  fontSize: token.fontSizeSM,
                  overflowX: 'auto',
                }}
              >
                <code>{block.content}</code>
              </pre>
            );
          case 'quote':
            return (
              <blockquote
                key={key}
                style={{
                  margin: 0,
                  padding: `${token.paddingXXS}px ${token.paddingSM}px`,
                  borderInlineStart: `3px solid ${token.colorPrimaryBorder}`,
                  background: token.colorFillQuaternary,
                  color: token.colorTextSecondary,
                }}
              >
                {block.lines.map((qLine, qIdx) => (
                  <div key={`${key}-q-${qIdx}`}>{renderInline(qLine, `${key}-q-${qIdx}`)}</div>
                ))}
              </blockquote>
            );
          case 'hr':
            return (
              <hr
                key={key}
                style={{
                  border: 'none',
                  borderTop: `1px solid ${token.colorBorderSecondary}`,
                  margin: `${token.sizeXS}px 0`,
                }}
              />
            );
          default:
            return (
              <Paragraph key={key} style={{ margin: 0 }}>
                {renderInline(block.text, key)}
              </Paragraph>
            );
        }
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 健康分 SVG 圆环仪表组件（尊重 prefers-reduced-motion，零 transition: all）
// ---------------------------------------------------------------------------

interface HealthGaugeRingProps {
  score: number;
  level: OpsBriefingHealthLevel;
  levelLabel: string;
  scoreOutOfLabel: string;
  reducedMotion: boolean;
}

function HealthGaugeRing({
  score,
  level,
  levelLabel,
  scoreOutOfLabel,
  reducedMotion,
}: HealthGaugeRingProps) {
  const { token } = theme.useToken();
  const normalizedScore = clampScore(score);

  const size = 136;
  const strokeWidth = 10;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - normalizedScore / 100);

  const strokeColor =
    level === 'healthy'
      ? token.colorSuccess
      : level === 'attention'
        ? token.colorWarning
        : token.colorError;

  return (
    <div
      role="img"
      data-testid="ops-briefing-health-ring"
      aria-label={`${normalizedScore} / 100 — ${levelLabel}`}
      style={{
        position: 'relative',
        width: size,
        height: size,
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        style={{ transform: 'rotate(-90deg)' }}
        aria-hidden="true"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={token.colorFillSecondary}
          strokeWidth={strokeWidth}
        />
        <circle
          data-testid="ops-briefing-health-ring-progress"
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={strokeColor}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          style={{
            transition: reducedMotion
              ? 'none'
              : 'stroke-dashoffset 480ms cubic-bezier(0.22, 1, 0.36, 1), stroke 240ms ease',
          }}
        />
      </svg>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          pointerEvents: 'none',
        }}
      >
        <span
          data-testid="ops-briefing-health-score"
          style={{
            fontSize: 32,
            lineHeight: 1.1,
            fontWeight: 700,
            fontVariantNumeric: 'tabular-nums',
            color: strokeColor,
          }}
        >
          {normalizedScore}
        </span>
        <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
          {scoreOutOfLabel}
        </Text>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 优先待办行组件（带严重度色条、独立悬停反馈与键盘可达性）
// ---------------------------------------------------------------------------

interface ActionItemRowProps {
  item: OpsBriefingActionItem;
  isEn: boolean;
  bi: BiFn;
  reducedMotion: boolean;
  onNavigate: (route: string) => void;
}

function ActionItemRow({
  item,
  isEn,
  bi,
  reducedMotion,
  onNavigate,
}: ActionItemRowProps) {
  const { token } = theme.useToken();
  const [hovered, setHovered] = useState(false);

  const severityMeta = useMemo(() => {
    switch (item.severity) {
      case 'critical':
        return {
          tagColor: 'error' as const,
          accentColor: token.colorError,
          accentTextColor: token.colorError,
          bgColor: token.colorErrorBg,
          borderColor: token.colorErrorBorder,
          label: bi('紧急', 'Critical'),
        };
      case 'high':
        return {
          tagColor: 'warning' as const,
          accentColor: token.colorWarning,
          // 亮面 #b45309 落在 colorWarningBg(#f5ebdc) 上仅 4.26:1；文字档改用
          // 深一档的琥珀令牌（亮面 #92400e = 6.01:1，暗面 #fcd34d 自适应），
          // 边条/描边仍用图形色，保持琥珀语义。
          accentTextColor: 'var(--acf-color-warning-text)',
          bgColor: token.colorWarningBg,
          borderColor: token.colorWarningBorder,
          label: bi('高优', 'High'),
        };
      case 'medium':
        return {
          tagColor: 'processing' as const,
          accentColor: token.colorInfo,
          accentTextColor: token.colorInfo,
          bgColor: token.colorInfoBg,
          borderColor: token.colorInfoBorder,
          label: bi('中优', 'Medium'),
        };
      default:
        return {
          tagColor: 'default' as const,
          accentColor: token.colorTextTertiary,
          accentTextColor: token.colorTextTertiary,
          bgColor: token.colorFillAlter,
          borderColor: token.colorBorderSecondary,
          label: bi('提示', 'Info'),
        };
    }
  }, [
    bi,
    item.severity,
    token.colorBorderSecondary,
    token.colorError,
    token.colorErrorBg,
    token.colorErrorBorder,
    token.colorFillAlter,
    token.colorInfo,
    token.colorInfoBg,
    token.colorInfoBorder,
    token.colorTextTertiary,
    token.colorWarning,
    token.colorWarningBg,
    token.colorWarningBorder,
  ]);

  const title = isEn ? item.titleEn || item.titleZh : item.titleZh || item.titleEn;
  const detail = isEn ? item.detailEn || item.detailZh : item.detailZh || item.detailEn;
  const targetRoute = resolveSafeRoute(item.route);

  return (
    <button
      type="button"
      data-testid="ops-briefing-action-item"
      data-severity={item.severity}
      data-route={targetRoute}
      onClick={() => onNavigate(targetRoute)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        width: '100%',
        textAlign: 'left',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: token.sizeSM,
        padding: `${token.paddingSM}px ${token.padding}px`,
        borderRadius: token.borderRadiusLG,
        border: `1px solid ${hovered ? severityMeta.accentColor : severityMeta.borderColor}`,
        borderInlineStart: `4px solid ${severityMeta.accentColor}`,
        background: hovered ? token.colorBgElevated : severityMeta.bgColor,
        cursor: 'pointer',
        color: token.colorText,
        boxShadow: hovered ? token.boxShadowTertiary : 'none',
        transition: reducedMotion
          ? 'none'
          : 'background-color 160ms ease, border-color 160ms ease, box-shadow 160ms ease',
      }}
    >
      <div style={{ minWidth: 0, flex: 1 }}>
        <Space wrap size={[6, 4]} style={{ marginBottom: 4 }}>
          <Tag color={severityMeta.tagColor} style={{ marginInlineEnd: 0 }}>
            {severityMeta.label}
          </Tag>
          <Tag style={{ marginInlineEnd: 0 }}>
            {resolveCategoryLabel(item.category, bi)}
          </Tag>
          {typeof item.count === 'number' && Number.isFinite(item.count) ? (
            <Text
              strong
              style={{
                fontSize: token.fontSizeSM,
                fontVariantNumeric: 'tabular-nums',
                color: severityMeta.accentTextColor,
              }}
            >
              {bi(`涉及 ${item.count} 项`, `${item.count} items`)}
            </Text>
          ) : null}
        </Space>
        <div
          style={{
            fontWeight: 600,
            fontSize: token.fontSize,
            color: token.colorText,
            lineHeight: 1.4,
            wordBreak: 'break-word',
          }}
        >
          {title}
        </div>
        {detail ? (
          <Text
            type="secondary"
            style={{
              display: 'block',
              marginTop: 2,
              fontSize: token.fontSizeSM,
              lineHeight: 1.45,
              wordBreak: 'break-word',
            }}
          >
            {detail}
          </Text>
        ) : null}
      </div>
      <Space
        size={4}
        style={{
          flexShrink: 0,
          color: token.colorPrimary,
          fontSize: token.fontSizeSM,
          fontWeight: 500,
        }}
      >
        <span>{bi('前往处置', 'Open')}</span>
        <RightOutlined aria-hidden="true" />
      </Space>
    </button>
  );
}

// ---------------------------------------------------------------------------
// 主页面：OpsBriefingPage
// ---------------------------------------------------------------------------

export default function OpsBriefingPage() {
  const { i18n } = useTranslation();
  const navigate = useNavigate();
  const { token } = theme.useToken();
  const screens = Grid.useBreakpoint();
  const reducedMotion = useReducedMotion();

  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const uiLang: OpsBriefingLang = isEn ? 'en' : 'zh';
  const bi: BiFn = useCallback((zh: string, en: string) => (isEn ? en : zh), [isEn]);

  const [windowHours, setWindowHours] = useState<OpsBriefingWindowHours>(24);
  const [summary, setSummary] = useState<OpsBriefingSummary | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<unknown>(null);
  const [reloadSeq, setReloadSeq] = useState<number>(0);

  const [copyingMarkdown, setCopyingMarkdown] = useState<boolean>(false);
  const [downloadingMarkdown, setDownloadingMarkdown] = useState<boolean>(false);

  // Markdown 抽屉状态
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [drawerLang, setDrawerLang] = useState<OpsBriefingLang>(uiLang);
  const [drawerViewMode, setDrawerViewMode] = useState<MarkdownViewMode>('rendered');
  const [drawerData, setDrawerData] = useState<OpsBriefingMarkdownResponse | null>(null);
  const [drawerLoading, setDrawerLoading] = useState<boolean>(false);
  const [drawerError, setDrawerError] = useState<unknown>(null);

  const summarySeqRef = useRef<number>(0);
  const drawerSeqRef = useRef<number>(0);
  const markdownCacheRef = useRef<Map<string, OpsBriefingMarkdownResponse>>(new Map());

  const loadSummary = useCallback(
    async (targetWindow: OpsBriefingWindowHours, signal?: AbortSignal) => {
      const seq = ++summarySeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const res = await getOpsBriefingSummary({ windowHours: targetWindow }, signal);
        if (signal?.aborted || seq !== summarySeqRef.current) return;
        setSummary(res);
      } catch (err: unknown) {
        if (signal?.aborted || seq !== summarySeqRef.current) return;
        setError(err);
      } finally {
        if (!signal?.aborted && seq === summarySeqRef.current) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadSummary(windowHours, controller.signal);
    return () => controller.abort();
  }, [loadSummary, windowHours, reloadSeq]);

  const fetchMarkdownBriefing = useCallback(
    async (
      targetWindow: OpsBriefingWindowHours,
      lang: OpsBriefingLang,
      force = false,
      signal?: AbortSignal,
    ): Promise<OpsBriefingMarkdownResponse> => {
      const cacheKey = `${targetWindow}:${lang}:${reloadSeq}`;
      if (!force) {
        const cached = markdownCacheRef.current.get(cacheKey);
        if (cached) return cached;
      }
      const res = await getOpsBriefingMarkdown(
        { windowHours: targetWindow, lang },
        signal,
      );
      const normalized: OpsBriefingMarkdownResponse = {
        markdown: typeof res?.markdown === 'string' ? res.markdown : '',
        generatedAt: res?.generatedAt ?? new Date().toISOString(),
        healthScore: clampScore(res?.healthScore),
        windowHours: res?.windowHours ?? targetWindow,
        lang: res?.lang ?? lang,
        filename:
          res?.filename || buildFallbackFilename(targetWindow, lang, res?.generatedAt),
      };
      markdownCacheRef.current.set(cacheKey, normalized);
      return normalized;
    },
    [reloadSeq],
  );

  const loadDrawerMarkdown = useCallback(
    async (
      targetWindow: OpsBriefingWindowHours,
      lang: OpsBriefingLang,
      force = false,
      signal?: AbortSignal,
    ) => {
      const seq = ++drawerSeqRef.current;
      setDrawerLoading(true);
      setDrawerError(null);
      try {
        const res = await fetchMarkdownBriefing(targetWindow, lang, force, signal);
        if (signal?.aborted || seq !== drawerSeqRef.current) return;
        setDrawerData(res);
      } catch (err: unknown) {
        if (signal?.aborted || seq !== drawerSeqRef.current) return;
        setDrawerError(err);
      } finally {
        if (!signal?.aborted && seq === drawerSeqRef.current) {
          setDrawerLoading(false);
        }
      }
    },
    [fetchMarkdownBriefing],
  );

  useEffect(() => {
    if (!drawerOpen) return undefined;
    const controller = new AbortController();
    void loadDrawerMarkdown(windowHours, drawerLang, false, controller.signal);
    return () => controller.abort();
  }, [drawerOpen, drawerLang, windowHours, loadDrawerMarkdown]);

  const handleRefresh = useCallback(() => {
    markdownCacheRef.current.clear();
    setReloadSeq((v) => v + 1);
  }, []);

  const handleOpenMarkdownDrawer = useCallback(() => {
    setDrawerLang(uiLang);
    setDrawerOpen(true);
  }, [uiLang]);

  const handleCopyMarkdown = useCallback(
    async (langOverride?: OpsBriefingLang) => {
      const lang = langOverride ?? uiLang;
      setCopyingMarkdown(true);
      try {
        const data = await fetchMarkdownBriefing(windowHours, lang, false);
        if (!data.markdown.trim()) {
          message.warning(bi('简报内容为空，暂无法复制', 'Briefing content is empty'));
          return;
        }
        const ok = await copyText(data.markdown);
        if (ok) {
          message.success(
            bi('已复制 Markdown 运维简报到剪贴板', 'Markdown briefing copied to clipboard'),
          );
        } else {
          message.error(
            bi(
              '复制到剪贴板失败，请检查浏览器权限或改用下载',
              'Failed to copy to clipboard. Check browser permissions or download instead.',
            ),
          );
        }
      } catch (err: unknown) {
        message.error(
          getErrMsg(
            err,
            bi('获取 Markdown 简报失败', 'Failed to load Markdown briefing'),
          ),
        );
      } finally {
        setCopyingMarkdown(false);
      }
    },
    [bi, fetchMarkdownBriefing, uiLang, windowHours],
  );

  const handleDownloadMarkdown = useCallback(
    async (langOverride?: OpsBriefingLang) => {
      const lang = langOverride ?? uiLang;
      setDownloadingMarkdown(true);
      try {
        const data = await fetchMarkdownBriefing(windowHours, lang, false);
        if (!data.markdown.trim()) {
          message.warning(bi('简报内容为空，暂无法下载', 'Briefing content is empty'));
          return;
        }
        const filename =
          data.filename || buildFallbackFilename(windowHours, lang, data.generatedAt);
        triggerMarkdownDownload(data.markdown, filename);
        message.success(bi(`已开始下载 ${filename}`, `Downloading ${filename}`));
      } catch (err: unknown) {
        message.error(
          getErrMsg(
            err,
            bi('下载 Markdown 简报失败', 'Failed to download Markdown briefing'),
          ),
        );
      } finally {
        setDownloadingMarkdown(false);
      }
    },
    [bi, fetchMarkdownBriefing, uiLang, windowHours],
  );

  // 汇总衍生指标（空值容错）
  const executions = summary?.executions;
  const approvals = summary?.approvals;
  const sessions = summary?.sessions;
  const integrations = summary?.integrations;
  const degradedSections = useMemo(
    () => (Array.isArray(summary?.degradedSections) ? summary.degradedSections : []),
    [summary],
  );

  const sortedActionItems = useMemo(() => {
    const raw = Array.isArray(summary?.actionItems) ? summary.actionItems : [];
    return [...raw].sort(
      (a, b) =>
        (SEVERITY_ORDER[a.severity] ?? 99) - (SEVERITY_ORDER[b.severity] ?? 99),
    );
  }, [summary]);

  const topFailingTasks = useMemo(
    () =>
      Array.isArray(executions?.topFailingTasks) ? executions.topFailingTasks : [],
    [executions],
  );

  const healthMeta = useMemo(() => {
    const level: OpsBriefingHealthLevel = summary?.healthLevel ?? 'attention';
    if (level === 'healthy') {
      return {
        level,
        color: 'success' as const,
        icon: <CheckCircleOutlined />,
        label: bi('健康', 'Healthy'),
        subtitle: bi(
          '核心自动化链路运行平稳，无阻断级风险。',
          'Core automation pipelines are stable with no blocking incidents.',
        ),
      };
    }
    if (level === 'critical') {
      return {
        level,
        color: 'error' as const,
        icon: <CloseCircleOutlined />,
        label: bi('紧急', 'Critical'),
        subtitle: bi(
          '存在高影响异常或严重积压，建议立即按待办清单处置。',
          'High-impact anomalies or severe backlogs detected; address priority actions now.',
        ),
      };
    }
    return {
      level,
      color: 'warning' as const,
      icon: <ExclamationCircleOutlined />,
      label: bi('需关注', 'Needs Attention'),
      subtitle: bi(
        '存在待处理告警、审批积压或部分失败任务，建议值班跟进。',
        'Pending alerts, approval backlogs, or task failures require operator review.',
      ),
    };
  }, [bi, summary?.healthLevel]);

  const integrationRiskTotal = useMemo(() => {
    if (!integrations) return 0;
    return (
      safeCount(integrations.unhealthyMcpCount) +
      safeCount(integrations.failingSubscriptionsCount) +
      safeCount(integrations.deadLetterCount) +
      safeCount(integrations.expiringCredentialsCount)
    );
  }, [integrations]);

  const degradedSeparator = bi('、', ', ');
  const degradedListText = useMemo(
    () =>
      degradedSections
        .map((section) => resolveSectionLabel(section, bi))
        .join(degradedSeparator),
    [bi, degradedSections, degradedSeparator],
  );

  const executionsDegraded = useMemo(
    () => degradedSections.some((s) => s.toLowerCase() === 'executions'),
    [degradedSections],
  );

  const headerActions = (
    <Space wrap size="small" align="center">
      <Segmented<OpsBriefingWindowHours>
        data-testid="ops-briefing-window-segmented"
        aria-label={bi('统计时间窗口', 'Reporting time window')}
        value={windowHours}
        onChange={(val) => setWindowHours(val)}
        options={[
          { label: bi('24 小时', '24h'), value: 24 },
          { label: bi('72 小时', '72h'), value: 72 },
          { label: bi('7 天', '7d'), value: 168 },
        ]}
      />
      <Button
        data-testid="ops-briefing-refresh-btn"
        icon={<ReloadOutlined />}
        loading={loading}
        onClick={handleRefresh}
      >
        {bi('刷新', 'Refresh')}
      </Button>
      <Button
        data-testid="ops-briefing-preview-btn"
        icon={<FileTextOutlined />}
        onClick={handleOpenMarkdownDrawer}
      >
        {bi('简报预览', 'Preview')}
      </Button>
      <Button
        data-testid="ops-briefing-copy-md-btn"
        icon={<CopyOutlined />}
        loading={copyingMarkdown}
        onClick={() => void handleCopyMarkdown()}
      >
        {bi('复制 Markdown 简报', 'Copy Markdown')}
      </Button>
      <Button
        data-testid="ops-briefing-download-md-btn"
        type="primary"
        icon={<DownloadOutlined />}
        loading={downloadingMarkdown}
        onClick={() => void handleDownloadMarkdown()}
      >
        {bi('下载 .md', 'Download .md')}
      </Button>
    </Space>
  );

  const renderSkeleton = () => (
    <Space orientation="vertical" size={token.paddingLG} style={{ width: '100%' }}>
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={8} xl={7}>
          <Card size="small">
            <Skeleton active paragraph={{ rows: 4 }} />
          </Card>
        </Col>
        <Col xs={24} lg={16} xl={17}>
          <Row gutter={[16, 16]}>
            {[0, 1, 2, 3].map((idx) => (
              <Col key={idx} xs={24} sm={12}>
                <Card size="small">
                  <Skeleton active paragraph={{ rows: 2 }} />
                </Card>
              </Col>
            ))}
          </Row>
        </Col>
      </Row>
      <Row gutter={[16, 16]}>
        <Col xs={24} xl={14}>
          <Card size="small">
            <Skeleton active paragraph={{ rows: 5 }} />
          </Card>
        </Col>
        <Col xs={24} xl={10}>
          <Card size="small">
            <Skeleton active paragraph={{ rows: 5 }} />
          </Card>
        </Col>
      </Row>
    </Space>
  );

  return (
    <PageCanvas testId="ops-briefing-page">
      <PageHeader
        title={bi('自动化运行简报', 'Automation Ops Briefing')}
        description={bi(
          '实时汇总任务执行、待审批积压、数字员工会话与外部集成健康状态，支持一键导出中英文值班交接简报。',
          'Aggregate task execution reliability, approval backlogs, digital employee sessions, and integration health with one-click bilingual handoff briefings.',
        )}
        extra={headerActions}
      />

      {!summary && loading ? renderSkeleton() : null}

      {!summary && !loading && error ? (
        <StateError
          error={error}
          title={bi('加载自动化运行简报失败', 'Failed to load Ops Briefing')}
          onRetry={handleRefresh}
        />
      ) : null}

      {summary ? (
        <>
          {error ? (
            <Alert
              type="error"
              showIcon
              data-testid="ops-briefing-refresh-error"
              title={bi(
                '最新一次刷新失败，当前仍显示上次已加载的数据快照。',
                'Latest refresh failed; showing the previous snapshot.',
              )}
              description={getErrMsg(
                error,
                bi('请检查网络或后端服务状态后重试。', 'Check connectivity and retry.'),
              )}
              action={
                <Button size="small" onClick={handleRefresh}>
                  {bi('重试', 'Retry')}
                </Button>
              }
            />
          ) : null}

          {degradedSections.length > 0 ? (
            <Alert
              type="warning"
              showIcon
              data-testid="ops-briefing-degraded-alert"
              icon={<WarningOutlined />}
              title={bi(
                '部分统计分区处于降级模式',
                'Some briefing sections are currently degraded',
              )}
              description={bi(
                `以下数据源暂未返回完整指标：${degradedListText}。其余分区的实时健康数据与处置入口仍可正常使用。`,
                `Partial telemetry unavailable for: ${degradedListText}. Remaining sections and remediation actions stay live.`,
              )}
            />
          ) : null}

          {/* 顶部仪表卡 + 4 张核心 KPI 卡 */}
          <Row gutter={[16, 16]} align="stretch">
            <Col xs={24} lg={8} xl={7}>
              <SectionBlock testId="ops-briefing-health-card" height="100%">
                <div
                  style={{
                    display: 'flex',
                    flexDirection: screens.sm === false ? 'column' : 'row',
                    alignItems: 'center',
                    gap: token.paddingLG,
                    height: '100%',
                  }}
                >
                  <HealthGaugeRing
                    score={summary.healthScore}
                    level={healthMeta.level}
                    levelLabel={healthMeta.label}
                    scoreOutOfLabel="/ 100"
                    reducedMotion={reducedMotion}
                  />
                  <Space
                    orientation="vertical"
                    size={token.sizeXS}
                    style={{
                      minWidth: 0,
                      flex: 1,
                      width: screens.sm === false ? '100%' : undefined,
                      alignItems: screens.sm === false ? 'center' : 'flex-start',
                      textAlign: screens.sm === false ? 'center' : 'left',
                    }}
                  >
                    <Space wrap size={8}>
                      <Text strong style={{ fontSize: token.fontSizeLG }}>
                        {bi('运行健康分', 'Ops Health Score')}
                      </Text>
                      <Tag
                        data-testid="ops-briefing-health-level-tag"
                        color={healthMeta.color}
                        icon={healthMeta.icon}
                        style={{ marginInlineEnd: 0, borderRadius: 999 }}
                      >
                        {healthMeta.label}
                      </Tag>
                    </Space>
                    <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                      {healthMeta.subtitle}
                    </Text>
                    <Space
                      orientation="vertical"
                      size={2}
                      style={{ marginTop: token.sizeXXS }}
                    >
                      <Text
                        type="secondary"
                        style={{
                          fontSize: token.fontSizeSM,
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        <ClockCircleOutlined style={{ marginInlineEnd: 6 }} />
                        {bi('窗口：', 'Window: ')}
                        {formatWindowLabel(summary.windowHours || windowHours, bi)}
                      </Text>
                      <Text
                        type="secondary"
                        style={{
                          fontSize: token.fontSizeSM,
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {bi('快照时间：', 'Generated: ')}
                        {formatDateTime(summary.generatedAt)}
                      </Text>
                    </Space>
                  </Space>
                </div>
              </SectionBlock>
            </Col>

            <Col xs={24} lg={16} xl={17}>
              <Row gutter={[16, 16]} style={{ height: '100%' }}>
                {/* KPI 1：任务通过率与失败数 */}
                <Col xs={24} sm={12}>
                  <MetricTile
                    testId="ops-briefing-kpi-executions"
                    label={bi('任务通过率与失败数', 'Task Pass Rate & Failures')}
                    value={
                      safeCount(executions?.total) > 0
                        ? formatPassRate(executions?.passRatePct)
                        : '—'
                    }
                    valueColor={
                      safeCount(executions?.total) === 0
                        ? token.colorTextSecondary
                        : safeCount(executions?.failed) > 0 &&
                            (executions?.passRatePct ?? 100) < 85
                          ? token.colorError
                          : safeCount(executions?.failed) > 0
                            ? token.colorWarning
                            : token.colorSuccess
                    }
                    icon={<ThunderboltOutlined style={{ color: token.colorPrimary }} />}
                    hint={
                      safeCount(executions?.total) > 0
                        ? bi(
                            `失败 ${formatNumber(safeCount(executions?.failed))} 次 · 成功 ${formatNumber(safeCount(executions?.succeeded))} · 运行中 ${formatNumber(safeCount(executions?.running))} · 总计 ${formatNumber(safeCount(executions?.total))}`,
                            `${formatNumber(safeCount(executions?.failed))} failed · ${formatNumber(safeCount(executions?.succeeded))} succeeded · ${formatNumber(safeCount(executions?.running))} running · ${formatNumber(safeCount(executions?.total))} total`,
                          )
                        : bi('当前统计窗口内暂无任务执行', 'No task executions in this window')
                    }
                  />
                </Col>

                {/* KPI 2：待审批积压与最长等待时长 */}
                <Col xs={24} sm={12}>
                  <MetricTile
                    testId="ops-briefing-kpi-approvals"
                    label={bi('待审批积压', 'Pending Approvals')}
                    value={safeCount(approvals?.pendingCount)}
                    valueColor={
                      safeCount(approvals?.pendingCount) >= 10 ||
                      (approvals?.oldestPendingMinutes ?? 0) >= 120
                        ? token.colorError
                        : safeCount(approvals?.pendingCount) > 0
                          ? token.colorWarning
                          : token.colorSuccess
                    }
                    icon={<AuditOutlined style={{ color: token.colorWarning }} />}
                    hint={
                      safeCount(approvals?.pendingCount) > 0
                        ? bi(
                            `最长已等待 ${formatWaitMinutes(approvals?.oldestPendingMinutes, bi)}`,
                            `Oldest waiting ${formatWaitMinutes(approvals?.oldestPendingMinutes, bi)}`,
                          )
                        : bi('当前无待人工审批积压', 'No pending approval backlog')
                    }
                  />
                </Col>

                {/* KPI 3：活跃 / 异常数字员工会话 */}
                <Col xs={24} sm={12}>
                  <MetricTile
                    testId="ops-briefing-kpi-sessions"
                    label={bi('数字员工会话', 'Employee Sessions')}
                    value={safeCount(sessions?.totalInWindow)}
                    valueColor={
                      safeCount(sessions?.failedCount) > 0
                        ? token.colorError
                        : safeCount(sessions?.waitingApprovalCount) > 0
                          ? token.colorWarning
                          : token.colorPrimary
                    }
                    icon={<RobotOutlined style={{ color: token.colorInfo }} />}
                    hint={bi(
                      `运行中 ${formatNumber(safeCount(sessions?.runningCount))} · 待审批 ${formatNumber(safeCount(sessions?.waitingApprovalCount))} · 异常 ${formatNumber(safeCount(sessions?.failedCount))}`,
                      `${formatNumber(safeCount(sessions?.runningCount))} active · ${formatNumber(safeCount(sessions?.waitingApprovalCount))} waiting · ${formatNumber(safeCount(sessions?.failedCount))} failed`,
                    )}
                  />
                </Col>

                {/* KPI 4：集成与凭据隐患数 */}
                <Col xs={24} sm={12}>
                  <MetricTile
                    testId="ops-briefing-kpi-integrations"
                    label={bi('集成与凭据隐患', 'Integration & Credential Risks')}
                    value={integrationRiskTotal}
                    valueColor={
                      integrationRiskTotal === 0
                        ? token.colorSuccess
                        : safeCount(integrations?.unhealthyMcpCount) > 0 ||
                            safeCount(integrations?.deadLetterCount) > 0
                          ? token.colorError
                          : token.colorWarning
                    }
                    icon={<ApiOutlined style={{ color: token.colorError }} />}
                    hint={bi(
                      `异常 MCP ${safeCount(integrations?.unhealthyMcpCount)} · 失败订阅 ${safeCount(integrations?.failingSubscriptionsCount)} · 死信 ${safeCount(integrations?.deadLetterCount)} · 临期凭据 ${safeCount(integrations?.expiringCredentialsCount)}`,
                      `${safeCount(integrations?.unhealthyMcpCount)} unhealthy MCP · ${safeCount(integrations?.failingSubscriptionsCount)} failing subs · ${safeCount(integrations?.deadLetterCount)} DLQ · ${safeCount(integrations?.expiringCredentialsCount)} expiring creds`,
                    )}
                  />
                </Col>
              </Row>
            </Col>
          </Row>

          {/* 下半区：优先待办处置清单 + 高频失败任务榜 */}
          <Row gutter={[16, 16]} align="stretch">
            <Col xs={24} xl={14}>
              <SectionBlock
                testId="ops-briefing-action-items-section"
                height="100%"
                title={bi('优先待办处置清单', 'Priority Action Items')}
                description={bi(
                  '按严重度自动排序，点击条目一键直达对应治理页面处理。',
                  'Ordered by severity; click any item to jump straight to its governance page.',
                )}
                extra={
                  <Tag
                    color={sortedActionItems.length > 0 ? 'warning' : 'success'}
                    style={{ marginInlineEnd: 0 }}
                  >
                    {bi(
                      `${sortedActionItems.length} 项待处置`,
                      `${sortedActionItems.length} items`,
                    )}
                  </Tag>
                }
              >
                {sortedActionItems.length > 0 ? (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: token.sizeSM,
                    }}
                  >
                    {sortedActionItems.map((item, idx) => (
                      <ActionItemRow
                        key={`${item.category}-${item.severity}-${item.route}-${idx}`}
                        item={item}
                        isEn={isEn}
                        bi={bi}
                        reducedMotion={reducedMotion}
                        onNavigate={(route) => navigate(route)}
                      />
                    ))}
                  </div>
                ) : (
                  <div
                    data-testid="ops-briefing-action-items-empty"
                    style={{
                      padding: `${token.paddingLG}px ${token.padding}px`,
                      textAlign: 'center',
                      borderRadius: token.borderRadius,
                      background: token.colorFillQuaternary,
                    }}
                  >
                    <CheckCircleOutlined
                      style={{
                        fontSize: 28,
                        color:
                          degradedSections.length > 0
                            ? token.colorWarning
                            : token.colorSuccess,
                        marginBottom: token.sizeXS,
                      }}
                    />
                    <div>
                      <Text strong>
                        {degradedSections.length > 0
                          ? bi(
                              '未检出已上报的高优待办（存在降级分区）',
                              'No reported priority actions (some sections degraded)',
                            )
                          : bi(
                              '当前窗口内无高优待处置风险项',
                              'No priority action items in this window',
                            )}
                      </Text>
                    </div>
                    <Text
                      type="secondary"
                      style={{ fontSize: token.fontSizeSM, display: 'block', marginTop: 4 }}
                    >
                      {bi(
                        '所有已监测自动化服务与凭据均处于健康阈值内。',
                        'All monitored automation services and credentials are within healthy thresholds.',
                      )}
                    </Text>
                  </div>
                )}
              </SectionBlock>
            </Col>

            <Col xs={24} xl={10}>
              <SectionBlock
                testId="ops-briefing-top-failing-section"
                height="100%"
                title={bi('高频失败任务榜', 'Top Failing Tasks')}
                description={bi(
                  '统计窗口内失败次数最多的自动化任务与最近一次错误摘要。',
                  'Tasks with the highest failure counts and latest error summaries in this window.',
                )}
                extra={
                  <Button
                    type="link"
                    size="small"
                    style={{ paddingInline: 0 }}
                    onClick={() => navigate('/executions')}
                  >
                    {bi('全部执行', 'All Executions')}
                  </Button>
                }
              >
                {topFailingTasks.length > 0 ? (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: token.sizeSM,
                    }}
                  >
                    {topFailingTasks.map((task, idx) => {
                      const rank = String(idx + 1).padStart(2, '0');
                      const errText = task.lastError?.trim() || '';
                      return (
                        <div
                          key={`${task.taskId}-${idx}`}
                          data-testid="ops-briefing-failing-task-row"
                          style={{
                            padding: `${token.paddingSM}px ${token.padding}px`,
                            borderRadius: token.borderRadius,
                            border: `1px solid ${token.colorBorderSecondary}`,
                            background: token.colorFillQuaternary,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6,
                          }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: token.sizeXS,
                            }}
                          >
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: token.sizeXS,
                                minWidth: 0,
                                flex: 1,
                              }}
                            >
                              <Text
                                type="secondary"
                                style={{
                                  fontFamily: FONT_STACKS.mono,
                                  fontSize: token.fontSizeSM,
                                  flexShrink: 0,
                                }}
                              >
                                {rank}
                              </Text>
                              <Tooltip title={task.taskName}>
                                <Button
                                  type="link"
                                  size="small"
                                  onClick={() =>
                                    navigate(`/tasks/${encodeURIComponent(task.taskId)}`)
                                  }
                                  style={{
                                    padding: 0,
                                    minHeight: 24,
                                    fontWeight: 600,
                                    maxWidth: '100%',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                    textAlign: 'left',
                                  }}
                                >
                                  {task.taskName}
                                </Button>
                              </Tooltip>
                            </div>
                            <Tag
                              color="error"
                              style={{
                                marginInlineEnd: 0,
                                flexShrink: 0,
                                fontVariantNumeric: 'tabular-nums',
                              }}
                            >
                              {bi(
                                `${safeCount(task.failCount)} 次失败`,
                                `${safeCount(task.failCount)} fails`,
                              )}
                            </Tag>
                          </div>
                          {errText ? (
                            <Tooltip title={errText}>
                              <div
                                style={{
                                  margin: 0,
                                  fontSize: token.fontSizeSM,
                                  fontFamily: FONT_STACKS.mono,
                                  color: token.colorTextSecondary,
                                  wordBreak: 'break-word',
                                  display: '-webkit-box',
                                  WebkitLineClamp: 2,
                                  WebkitBoxOrient: 'vertical',
                                  overflow: 'hidden',
                                }}
                              >
                                {errText}
                              </div>
                            </Tooltip>
                          ) : (
                            <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                              {bi('无最近错误摘要', 'No recent error summary')}
                            </Text>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div
                    data-testid="ops-briefing-top-failing-empty"
                    style={{
                      padding: `${token.paddingLG}px ${token.padding}px`,
                      textAlign: 'center',
                      borderRadius: token.borderRadius,
                      background: token.colorFillQuaternary,
                    }}
                  >
                    {executionsDegraded ? (
                      <>
                        <WarningOutlined
                          style={{
                            fontSize: 28,
                            color: token.colorWarning,
                            marginBottom: token.sizeXS,
                          }}
                        />
                        <div>
                          <Text strong>
                            {bi(
                              '执行指标暂不可用，无法评估高频失败任务',
                              'Execution telemetry unavailable',
                            )}
                          </Text>
                        </div>
                      </>
                    ) : (
                      <>
                        <CheckCircleOutlined
                          style={{
                            fontSize: 28,
                            color: token.colorSuccess,
                            marginBottom: token.sizeXS,
                          }}
                        />
                        <div>
                          <Text strong>
                            {bi('当前窗口内无失败任务', 'No failing tasks in this window')}
                          </Text>
                        </div>
                        <Text
                          type="secondary"
                          style={{
                            fontSize: token.fontSizeSM,
                            display: 'block',
                            marginTop: 4,
                          }}
                        >
                          {bi(
                            '所有已触发任务均已成功通过或正在执行中。',
                            'All triggered tasks have succeeded or are still running.',
                          )}
                        </Text>
                      </>
                    )}
                  </div>
                )}
              </SectionBlock>
            </Col>
          </Row>
        </>
      ) : null}

      {/* 中英双语 Markdown 交接简报预览抽屉 */}
      <Drawer
        data-testid="ops-briefing-markdown-drawer"
        open={drawerOpen}
        size="large"
        destroyOnHidden
        onClose={() => setDrawerOpen(false)}
        title={bi('Markdown 值班交接简报预览', 'Markdown Handoff Briefing Preview')}
        extra={
          <Space wrap size="small">
            <Button
              size="small"
              icon={<CopyOutlined />}
              loading={copyingMarkdown}
              onClick={() => void handleCopyMarkdown(drawerLang)}
            >
              {bi('复制', 'Copy')}
            </Button>
            <Button
              size="small"
              type="primary"
              icon={<DownloadOutlined />}
              loading={downloadingMarkdown}
              onClick={() => void handleDownloadMarkdown(drawerLang)}
            >
              {bi('下载 .md', 'Download .md')}
            </Button>
          </Space>
        }
      >
        <Space
          orientation="vertical"
          size={token.padding}
          style={{ width: '100%' }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: token.sizeSM,
            }}
          >
            <Space wrap size="small">
              <Segmented<OpsBriefingLang>
                data-testid="ops-briefing-drawer-lang"
                aria-label={bi('简报语言', 'Briefing language')}
                value={drawerLang}
                onChange={(val) => setDrawerLang(val)}
                options={[
                  { label: '中文', value: 'zh' },
                  { label: 'English', value: 'en' },
                ]}
              />
              <Segmented<MarkdownViewMode>
                data-testid="ops-briefing-drawer-mode"
                aria-label={bi('展示模式', 'Display mode')}
                value={drawerViewMode}
                onChange={(val) => setDrawerViewMode(val)}
                options={[
                  { label: bi('排版视图', 'Rendered'), value: 'rendered' },
                  { label: bi('Markdown 源码', 'Raw'), value: 'raw' },
                ]}
              />
            </Space>
            {drawerData ? (
              <Text
                type="secondary"
                style={{
                  fontSize: token.fontSizeSM,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {bi('健康分 ', 'Score ')}
                {clampScore(drawerData.healthScore)}
                {' · '}
                {formatDateTime(drawerData.generatedAt)}
              </Text>
            ) : null}
          </div>

          {drawerLoading ? (
            <div style={{ padding: token.paddingXL, textAlign: 'center' }}>
              <Spin />
            </div>
          ) : drawerError ? (
            <StateError
              error={drawerError}
              title={bi('加载 Markdown 简报失败', 'Failed to load Markdown briefing')}
              onRetry={() => void loadDrawerMarkdown(windowHours, drawerLang, true)}
            />
          ) : drawerData?.markdown ? (
            drawerViewMode === 'rendered' ? (
              <Card size="small">
                <BriefingMarkdownContent markdown={drawerData.markdown} />
              </Card>
            ) : (
              <pre
                data-testid="ops-briefing-markdown-raw"
                style={{
                  margin: 0,
                  padding: token.padding,
                  borderRadius: token.borderRadius,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  background: token.colorFillAlter,
                  fontFamily: FONT_STACKS.mono,
                  fontSize: token.fontSizeSM,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  color: token.colorText,
                }}
              >
                {drawerData.markdown}
              </pre>
            )
          ) : (
            <Alert
              type="info"
              showIcon
              title={bi('暂无简报正文内容', 'No briefing content available')}
            />
          )}
        </Space>
      </Drawer>
    </PageCanvas>
  );
}
