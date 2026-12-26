import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Space, Tooltip, Typography, theme } from 'antd';
import { CheckOutlined, CopyOutlined, DownOutlined, UpOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  parseMarkdown,
  sanitizeUrl,
  tableToCsv,
  tableToTsv,
  type InlineNode,
  type MarkdownBlock,
  type TableAlign,
} from '../utils/markdown';
import { FONT_STACKS } from '../theme/tokens';
import { copyText } from '../utils/clipboard';
import { message } from '../utils/toast';
import DiffCodePreview from './rich-preview/DiffCodePreview';
import { useRichPreviewI18n } from './rich-preview/rich-preview-i18n';
import '../i18n';

const { Text, Paragraph } = Typography;

/** 长文判定阈值：块数或字符数超过即默认折叠，给「展开全文」出口。 */
const LONG_BLOCKS = 5;
const LONG_CHARS = 280;
const COLLAPSED_HEIGHT = 180;
const EXPANDED_HEIGHT = 520;

const DIFF_LANGS = new Set(['diff', 'patch', 'udiff']);

type TokenSet = ReturnType<typeof theme.useToken>['token'];

/** 行内 AST → React 节点；文本默认由 React 转义，外链经协议白名单二次校验。 */
function renderInline(
  nodes: InlineNode[],
  keyPrefix: string,
  token: TokenSet,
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
        return <strong key={key}>{renderInline(node.children, `${key}-b`, token)}</strong>;
      case 'italic':
        return <em key={key}>{renderInline(node.children, `${key}-i`, token)}</em>;
      case 'strike':
        return <del key={key}>{renderInline(node.children, `${key}-s`, token)}</del>;
      case 'link': {
        const safeHref = sanitizeUrl(node.href);
        if (!safeHref) {
          return <span key={key}>{renderInline(node.children, `${key}-t`, token)}</span>;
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
            {renderInline(node.children, `${key}-l`, token)}
          </a>
        );
      }
      default:
        return <span key={key}>{node.text}</span>;
    }
  });
}

function CodeBlockCard({
  lang,
  text,
  token,
}: {
  lang: string;
  text: string;
  token: TokenSet;
}) {
  const { t } = useTranslation();
  const { rt } = useRichPreviewI18n();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  if (DIFF_LANGS.has(lang.toLowerCase())) {
    return (
      <div style={{ margin: '8px 0' }}>
        <DiffCodePreview content={text} compact maxHeight={360} />
      </div>
    );
  }

  const handleCopy = async () => {
    const ok = await copyText(text);
    if (ok) {
      setCopied(true);
      message.success(rt('richPreview.copied'));
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } else {
      message.error(t('common.copyFailed'));
    }
  };

  return (
    <div
      data-testid="markdown-code-block"
      data-lang={lang || 'text'}
      style={{
        margin: '8px 0',
        borderRadius: 8,
        border: `1px solid ${token.colorBorderSecondary}`,
        overflow: 'hidden',
        background: token.colorFillQuaternary,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '4px 10px',
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
          background: token.colorFillTertiary,
        }}
      >
        <Text
          type="secondary"
          style={{
            fontFamily: FONT_STACKS.mono,
            fontSize: 11,
            fontWeight: 500,
            userSelect: 'none',
          }}
        >
          {lang || 'text'}
        </Text>
        <Tooltip title={rt('richPreview.copyCode')}>
          <Button
            size="small"
            type="text"
            data-testid="markdown-code-copy-btn"
            style={{ height: 22, paddingInline: 6, fontSize: 12 }}
            icon={copied ? <CheckOutlined style={{ color: token.colorSuccess }} /> : <CopyOutlined />}
            onClick={() => void handleCopy()}
          >
            {copied ? rt('richPreview.copied') : rt('richPreview.copy')}
          </Button>
        </Tooltip>
      </div>
      <pre
        style={{
          margin: 0,
          padding: '10px 12px',
          fontFamily: FONT_STACKS.mono,
          fontSize: 12,
          lineHeight: 1.55,
          overflowX: 'auto',
          color: token.colorText,
        }}
      >
        <code>{text}</code>
      </pre>
    </div>
  );
}

function GfmTableCard({
  block,
  keyPrefix,
  token,
}: {
  block: Extract<MarkdownBlock, { type: 'table' }>;
  keyPrefix: string;
  token: TokenSet;
}) {
  const { t } = useTranslation();
  const { rt } = useRichPreviewI18n();
  const [copiedMode, setCopiedMode] = useState<'tsv' | 'csv' | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = async (mode: 'tsv' | 'csv') => {
    const payload =
      mode === 'tsv'
        ? tableToTsv(block.rawHeaders, block.rawRows)
        : tableToCsv(block.rawHeaders, block.rawRows);
    const ok = await copyText(payload);
    if (ok) {
      setCopiedMode(mode);
      message.success(mode === 'tsv' ? rt('richPreview.copiedTsv') : rt('richPreview.copiedCsv'));
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopiedMode(null), 1800);
    } else {
      message.error(t('common.copyFailed'));
    }
  };

  const toTextAlign = (align: TableAlign): React.CSSProperties['textAlign'] =>
    align ?? 'left';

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
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 8,
          padding: '4px 10px',
          background: token.colorFillQuaternary,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Text type="secondary" style={{ fontSize: 11 }}>
          {rt('richPreview.tableSummary', {
            rows: block.rows.length,
            cols: block.headers.length,
          })}
        </Text>
        <Space size={4}>
          <Tooltip title={rt('richPreview.copyTsvTip')}>
            <Button
              size="small"
              type="text"
              data-testid="markdown-table-copy-tsv"
              style={{ height: 22, paddingInline: 6, fontSize: 12 }}
              icon={
                copiedMode === 'tsv' ? (
                  <CheckOutlined style={{ color: token.colorSuccess }} />
                ) : (
                  <CopyOutlined />
                )
              }
              onClick={() => void handleCopy('tsv')}
            >
              {rt('richPreview.copyTsv')}
            </Button>
          </Tooltip>
          <Button
            size="small"
            type="text"
            data-testid="markdown-table-copy-csv"
            style={{ height: 22, paddingInline: 6, fontSize: 12 }}
            icon={
              copiedMode === 'csv' ? (
                <CheckOutlined style={{ color: token.colorSuccess }} />
              ) : (
                <CopyOutlined />
              )
            }
            onClick={() => void handleCopy('csv')}
          >
            {rt('richPreview.copyCsv')}
          </Button>
        </Space>
      </div>

      <div style={{ overflowX: 'auto' }}>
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
                  {renderInline(headerNodes, `${keyPrefix}-th-${colIdx}`, token)}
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
                    {renderInline(cellNodes, `${keyPrefix}-td-${rowIdx}-${colIdx}`, token)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function renderBlock(
  block: MarkdownBlock,
  idx: number,
  token: TokenSet,
  keyPrefix = 'block',
): React.ReactNode {
  const key = `${keyPrefix}-${idx}`;
  switch (block.type) {
    case 'code':
      return <CodeBlockCard key={key} lang={block.lang} text={block.text} token={token} />;
    case 'table':
      return <GfmTableCard key={key} block={block} keyPrefix={key} token={token} />;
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
          {renderInline(block.children, `${key}-h`, token)}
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
            renderBlock(child, childIdx, token, `${key}-q`),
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
            <li key={i}>{renderInline(item, `${key}-u${i}`, token)}</li>
          ))}
        </ul>
      );
    case 'ol':
      return (
        <ol key={key} style={{ margin: '6px 0', paddingLeft: 20 }}>
          {block.items.map((item, i) => (
            <li key={i}>{renderInline(item, `${key}-o${i}`, token)}</li>
          ))}
        </ol>
      );
    default:
      return (
        <Paragraph key={key} style={{ margin: '6px 0' }}>
          {renderInline(block.children, `${key}-p`, token)}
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
}

/**
 * 安全 Markdown 渲染组件：支持 GFM 表格（对齐 + 一键复制 TSV/CSV）、代码块
 * （语言标签 + 复制 + diff/patch 自动红绿行号高亮）、安全外链白名单与长文折叠。
 */
function MarkdownViewImpl({
  source,
  style,
  disableCollapse = false,
}: MarkdownViewProps) {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  const blocks = useMemo(() => parseMarkdown(source), [source]);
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
        {blocks.map((block, idx) => renderBlock(block, idx, token))}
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
