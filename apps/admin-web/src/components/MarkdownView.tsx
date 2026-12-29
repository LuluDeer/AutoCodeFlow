import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Tooltip, Typography, theme } from 'antd';
import { CheckOutlined, CopyOutlined, DownOutlined, UpOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  parseMarkdown,
  sanitizeUrl,
  tableToTsv,
  type InlineNode,
  type MarkdownBlock,
  type TableAlign,
} from '../utils/markdown';
import { stabilizeStreamingMarkdown } from '../utils/streaming-markdown-stabilizer';
import { FONT_STACKS } from '../theme/tokens';
import { copyText } from '../utils/clipboard';
import { message } from '../utils/toast';
import CodeBlockCard from './markdown/CodeBlockCard';
import MathFormulaCard, { extractBlockFormula, splitTextByMath } from './MathFormulaCard';
import CitationPill, {
  type CitationScoreTier,
  type CitationSensitivity,
  type CitationSourceKind,
  type MarkdownCitationItem,
} from './markdown/CitationPill';
import { useRichPreviewI18n } from './rich-preview/rich-preview-i18n';
import InlineMarkdownTableExport from './workbench/InlineMarkdownTableExport';
import '../i18n';

export type {
  CitationScoreTier,
  CitationSensitivity,
  CitationSourceKind,
  MarkdownCitationItem,
};

const { Text, Paragraph } = Typography;

/** 长文判定阈值：块数或字符数超过即默认折叠，给「展开全文」出口。 */
const LONG_BLOCKS = 5;
const LONG_CHARS = 280;
const COLLAPSED_HEIGHT = 180;
const EXPANDED_HEIGHT = 520;

/** 行内引用标记：`[1]` 或 `[1#2]`（仅数字编号，避免误伤普通方括号）。 */
const CITATION_MARKER_RE = /\[(\d{1,3})(?:#(\d{1,3}))?\]/g;

type TokenSet = ReturnType<typeof theme.useToken>['token'];

interface CitationRenderContext {
  byIndex: Map<number, MarkdownCitationItem>;
  byIndexPart: Map<string, MarkdownCitationItem>;
  onSelect?: (citation: MarkdownCitationItem) => void;
}

function buildCitationContext(
  citations: MarkdownCitationItem[] | undefined,
  onSelect: ((citation: MarkdownCitationItem) => void) | undefined,
): CitationRenderContext | null {
  if (!citations || citations.length === 0) return null;
  const byIndex = new Map<number, MarkdownCitationItem>();
  const byIndexPart = new Map<string, MarkdownCitationItem>();
  for (const item of citations) {
    if (!Number.isInteger(item.index) || item.index < 1) continue;
    if (!byIndex.has(item.index)) byIndex.set(item.index, item);
    if (typeof item.part === 'number' && Number.isInteger(item.part) && item.part >= 1) {
      byIndexPart.set(`${item.index}#${item.part}`, item);
    }
    if (
      typeof item.ordinal === 'number' &&
      Number.isInteger(item.ordinal) &&
      item.ordinal >= 1 &&
      !byIndexPart.has(`${item.index}#${item.ordinal}`)
    ) {
      byIndexPart.set(`${item.index}#${item.ordinal}`, item);
    }
  }
  if (byIndex.size === 0) return null;
  return { byIndex, byIndexPart, onSelect };
}

/** 将纯文本中的 `[n]` / `[n#p]` 替换为可点击引用胶囊；未命中的标记保持原样。 */
function renderTextWithCitations(
  text: string,
  keyPrefix: string,
  ctx: CitationRenderContext,
): React.ReactNode {
  if (!text.includes('[')) return <span key={keyPrefix}>{text}</span>;

  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let matchIndex = 0;
  const re = new RegExp(CITATION_MARKER_RE.source, 'g');
  let match: RegExpExecArray | null;

  while ((match = re.exec(text)) !== null) {
    const idx = Number(match[1]);
    const part = match[2] !== undefined ? Number(match[2]) : undefined;
    const exactPartHit =
      part !== undefined ? ctx.byIndexPart.get(`${idx}#${part}`) : undefined;
    const matched = exactPartHit ?? ctx.byIndex.get(idx);
    if (!matched) continue;

    if (match.index > lastIndex) {
      parts.push(
        <span key={`${keyPrefix}-t${matchIndex}`}>
          {text.slice(lastIndex, match.index)}
        </span>,
      );
    }

    const resolved =
      part !== undefined && !exactPartHit && matched.part !== part
        ? { ...matched, part }
        : matched;
    parts.push(
      <CitationPill
        key={`${keyPrefix}-c${matchIndex}`}
        citation={resolved}
        part={part}
        label={match[0]}
        onSelect={ctx.onSelect}
      />,
    );
    lastIndex = match.index + match[0].length;
    matchIndex += 1;
  }

  if (matchIndex === 0) return <span key={keyPrefix}>{text}</span>;
  if (lastIndex < text.length) {
    parts.push(<span key={`${keyPrefix}-tail`}>{text.slice(lastIndex)}</span>);
  }
  return parts;
}

/** 行内 AST → React 节点；文本默认由 React 转义，外链经协议白名单二次校验。 */
function renderInline(
  nodes: InlineNode[],
  keyPrefix: string,
  token: TokenSet,
  citationCtx: CitationRenderContext | null,
  insideLink = false,
): React.ReactNode {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case 'code':
        return (
          <Text key={key} code style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}>
            {node.text}
          </Text>
        );
      case 'bold':
        return (
          <strong key={key}>
            {renderInline(node.children, `${key}-b`, token, citationCtx, insideLink)}
          </strong>
        );
      case 'italic':
        return (
          <em key={key}>
            {renderInline(node.children, `${key}-i`, token, citationCtx, insideLink)}
          </em>
        );
      case 'strike':
        return (
          <del key={key}>
            {renderInline(node.children, `${key}-s`, token, citationCtx, insideLink)}
          </del>
        );
      case 'link': {
        const safeHref = sanitizeUrl(node.href);
        if (!safeHref) {
          return (
            <span key={key}>
              {renderInline(node.children, `${key}-t`, token, citationCtx, insideLink)}
            </span>
          );
        }
        return (
          <a
            key={key}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              color: token.colorLink,
              textDecoration: 'underline',
              textUnderlineOffset: 2,
              wordBreak: 'break-word',
            }}
          >
            {renderInline(node.children, `${key}-l`, token, citationCtx, true)}
          </a>
        );
      }
      default:
        if (!insideLink && node.text.includes('$')) {
          return renderTextWithMath(node.text, key, citationCtx);
        }
        if (citationCtx && !insideLink) {
          return renderTextWithCitations(node.text, key, citationCtx);
        }
        return <span key={key}>{node.text}</span>;
    }
  });
}

/** 行内文本 → 普通文本 / 行内 `$...$` / 显示 `$$...$$`（转义后仍走 React 文本节点）。 */
function renderTextWithMath(
  text: string,
  keyPrefix: string,
  citationCtx: CitationRenderContext | null,
): React.ReactNode {
  const segments = splitTextByMath(text);
  if (segments.length === 1 && segments[0].kind === 'text') {
    return citationCtx
      ? renderTextWithCitations(segments[0].text, keyPrefix, citationCtx)
      : <span key={keyPrefix}>{segments[0].text}</span>;
  }
  return segments.map((segment, idx) => {
    if (segment.kind === 'text') {
      const textKey = `${keyPrefix}-mtext-${idx}`;
      return citationCtx
        ? renderTextWithCitations(segment.text, textKey, citationCtx)
        : <span key={textKey}>{segment.text}</span>;
    }
    return (
      <MathFormulaCard
        key={`${keyPrefix}-math-${idx}`}
        tex={segment.tex}
        display={segment.display}
      />
    );
  });
}

function GfmTableCard({
  block,
  keyPrefix,
  token,
  citationCtx,
}: {
  block: Extract<MarkdownBlock, { type: 'table' }>;
  keyPrefix: string;
  token: TokenSet;
  citationCtx: CitationRenderContext | null;
}) {
  const { t } = useTranslation();
  const { rt } = useRichPreviewI18n();
  const [copiedTsv, setCopiedTsv] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopyTsv = async () => {
    const ok = await copyText(tableToTsv(block.rawHeaders, block.rawRows));
    if (ok) {
      setCopiedTsv(true);
      message.success(rt('richPreview.copiedTsv'));
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopiedTsv(false), 1800);
    } else {
      message.error(t('common.copyFailed'));
    }
  };

  const handleTableExport = (
    action: 'copy-csv' | 'download-csv' | 'copy-markdown',
    ok: boolean,
  ) => {
    if (action === 'copy-csv') {
      if (ok) {
        message.success(rt('richPreview.copiedCsv'));
      } else {
        message.error(t('common.copyFailed'));
      }
    }
  };

  const toTextAlign = (align: TableAlign): React.CSSProperties['textAlign'] =>
    align ?? 'left';

  const tableNode = (
    <table
      style={{
        width: '100%',
        borderCollapse: 'collapse',
        fontSize: 12.5,
        lineHeight: 1.5,
      }}
    >
      <thead>
        <tr
          style={{
            background: token.colorFillAlter,
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          {block.headers.map((headerNodes, colIdx) => (
            <th
              key={colIdx}
              style={{
                padding: '7px 12px',
                fontWeight: 600,
                textAlign: toTextAlign(block.aligns[colIdx] ?? null),
                whiteSpace: 'nowrap',
                color: token.colorText,
                borderRight:
                  colIdx < block.headers.length - 1
                    ? `1px solid ${token.colorBorderSecondary}`
                    : undefined,
              }}
            >
              {renderInline(headerNodes, `${keyPrefix}-th-${colIdx}`, token, citationCtx)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {block.rows.map((row, rowIdx) => (
          <tr
            key={rowIdx}
            style={{
              background:
                rowIdx % 2 === 1 ? token.colorFillQuaternary : token.colorBgContainer,
              borderBottom:
                rowIdx < block.rows.length - 1
                  ? `1px solid ${token.colorBorderSecondary}`
                  : undefined,
            }}
          >
            {row.map((cellNodes, colIdx) => (
              <td
                key={colIdx}
                style={{
                  padding: '6px 12px',
                  textAlign: toTextAlign(block.aligns[colIdx] ?? null),
                  color: token.colorText,
                  verticalAlign: 'top',
                  borderRight:
                    colIdx < row.length - 1
                      ? `1px solid ${token.colorBorderSecondary}`
                      : undefined,
                }}
              >
                {renderInline(cellNodes, `${keyPrefix}-td-${rowIdx}-${colIdx}`, token, citationCtx)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <div
      data-testid="markdown-table-card"
      style={{
        margin: '10px 0',
        borderRadius: 8,
        border: `1px solid ${token.colorBorderSecondary}`,
        overflow: 'hidden',
        background: token.colorBgContainer,
      }}
    >
      <InlineMarkdownTableExport
        embedded
        headers={block.rawHeaders}
        rows={block.rawRows}
        alignments={block.aligns}
        copyCsvTestId="markdown-table-copy-csv"
        csvLineEnding={'\n'}
        copyFn={(text) => copyText(text)}
        onExport={handleTableExport}
        headerLeading={
          <Text type="secondary" style={{ fontSize: 11 }}>
            {rt('richPreview.tableSummary', {
              rows: block.rows.length,
              cols: block.headers.length,
            })}
          </Text>
        }
        extraToolbarActions={
          <Tooltip title={rt('richPreview.copyTsvTip')}>
            <button
              type="button"
              className="acf-w56-table-btn"
              data-testid="markdown-table-copy-tsv"
              data-status={copiedTsv ? 'ok' : undefined}
              onClick={() => void handleCopyTsv()}
            >
              {copiedTsv ? (
                <CheckOutlined aria-hidden style={{ color: token.colorSuccess }} />
              ) : (
                <CopyOutlined aria-hidden />
              )}
              <span>{rt('richPreview.copyTsv')}</span>
            </button>
          </Tooltip>
        }
      >
        {tableNode}
      </InlineMarkdownTableExport>
    </div>
  );
}

function renderBlock(
  block: MarkdownBlock,
  idx: number,
  token: TokenSet,
  citationCtx: CitationRenderContext | null,
  keyPrefix = 'block',
): React.ReactNode {
  const key = `${keyPrefix}-${idx}`;
  switch (block.type) {
    case 'code': {
      const formula = extractBlockFormula(block.lang, block.text);
      if (formula) {
        return <MathFormulaCard key={key} tex={formula} display />;
      }
      return <CodeBlockCard key={key} lang={block.lang} text={block.text} />;
    }
    case 'table':
      return (
        <GfmTableCard
          key={key}
          block={block}
          keyPrefix={key}
          token={token}
          citationCtx={citationCtx}
        />
      );
    case 'heading': {
      const level = Math.min(block.level, 6);
      const fontSize =
        level === 1 ? 17 : level === 2 ? 15 : level === 3 ? 14 : 13;
      return (
        <div
          key={key}
          style={{
            fontSize,
            fontWeight: 600,
            margin: '10px 0 6px',
            color: token.colorText,
          }}
        >
          {renderInline(block.children, `${key}-h`, token, citationCtx)}
        </div>
      );
    }
    case 'blockquote':
      return (
        <blockquote
          key={key}
          style={{
            margin: '8px 0',
            padding: '4px 12px',
            borderLeft: `3px solid ${token.colorBorder}`,
            color: token.colorTextSecondary,
            background: token.colorFillQuaternary,
            borderRadius: '0 6px 6px 0',
          }}
        >
          {block.children.map((child, childIdx) =>
            renderBlock(child, childIdx, token, citationCtx, `${key}-q`),
          )}
        </blockquote>
      );
    case 'hr':
      return (
        <hr
          key={key}
          style={{
            margin: '10px 0',
            border: 0,
            borderTop: `1px solid ${token.colorBorderSecondary}`,
          }}
        />
      );
    case 'ul':
      return (
        <ul key={key} style={{ margin: '6px 0', paddingLeft: 20 }}>
          {block.items.map((item, i) => (
            <li key={i}>{renderInline(item, `${key}-u${i}`, token, citationCtx)}</li>
          ))}
        </ul>
      );
    case 'ol':
      return (
        <ol key={key} style={{ margin: '6px 0', paddingLeft: 20 }}>
          {block.items.map((item, i) => (
            <li key={i}>{renderInline(item, `${key}-o${i}`, token, citationCtx)}</li>
          ))}
        </ol>
      );
    default:
      return (
        <Paragraph key={key} style={{ margin: '6px 0' }}>
          {renderInline(block.children, `${key}-p`, token, citationCtx)}
        </Paragraph>
      );
  }
}

export interface MarkdownViewProps {
  source: string;
  /** 外层容器追加样式（详情 Descriptions 条目内联消费） */
  style?: React.CSSProperties;
  /** 禁用长文自动折叠（产物预览弹窗等全高容器使用；默认 false 保持工作台/任务详情原有折叠体验） */
  disableCollapse?: boolean;
  /** 可选行内引用来源列表；提供非空数组时将正文中的 `[n]` / `[n#p]` 解析为交互式引用胶囊。 */
  citations?: MarkdownCitationItem[];
  /** 点击行内引用胶囊时的回调（例如在右侧检查面板停靠预览来源）。 */
  onSelectCitation?: (citation: MarkdownCitationItem) => void;
  /** 流式增量渲染模式：自动闭合未完成的代码围栏、行内格式与表格，避免半成品语法闪烁。 */
  streaming?: boolean;
}

/**
 * 安全 Markdown 渲染组件：支持 GFM 表格（对齐 + 一键复制 TSV/CSV）、增强代码块
 * （>18 行折叠 + 软换行 + 复制 + diff 自动高亮 + 内联沙箱 HTML/SVG 预览 + 离线 Mermaid 流程图/时序图）、
 * 安全外链白名单、可选行内引用胶囊（`[n]` / `[n#p]`）与长文折叠。
 */
function MarkdownViewImpl({
  source,
  style,
  disableCollapse = false,
  citations,
  onSelectCitation,
  streaming = false,
}: MarkdownViewProps) {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  const effectiveSource = useMemo(
    () => (streaming ? stabilizeStreamingMarkdown(source) : source),
    [source, streaming],
  );
  const blocks = useMemo(() => parseMarkdown(effectiveSource), [effectiveSource]);
  const citationCtx = useMemo(
    () => buildCitationContext(citations, onSelectCitation),
    [citations, onSelectCitation],
  );
  const long = !disableCollapse && (blocks.length > LONG_BLOCKS || source.length > LONG_CHARS);
  const [expanded, setExpanded] = useState(false);

  if (blocks.length === 0) return <Text type="secondary">-</Text>;

  return (
    <div style={{ fontSize: 13, ...style }}>
      <div
        style={
          disableCollapse
            ? undefined
            : {
                maxHeight: long && !expanded ? COLLAPSED_HEIGHT : EXPANDED_HEIGHT,
                overflowY: long || source.length > EXPANDED_HEIGHT ? 'auto' : undefined,
              }
        }
      >
        {blocks.map((block, idx) => renderBlock(block, idx, token, citationCtx))}
      </div>
      {long && (
        <Button
          type="text"
          size="small"
          style={{ paddingInline: 0, marginTop: 4 }}
          icon={expanded ? <UpOutlined /> : <DownOutlined />}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? t('taskDetail.runbook.collapse') : t('taskDetail.runbook.expand')}
        </Button>
      )}
    </div>
  );
}

const MarkdownView = memo(MarkdownViewImpl);
MarkdownView.displayName = 'MarkdownView';

export default MarkdownView;
