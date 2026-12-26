import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { Button, Segmented, Space, Tag, Typography, theme } from 'antd';
import { CopyOutlined, EyeOutlined, CodeOutlined } from '@ant-design/icons';
import type {
  NotificationTemplateChannel,
  NotificationTemplateFormat,
} from '../../api/notificationTemplates';
import { copyText } from '../../utils/clipboard';
import { message } from '../../utils/toast';
import { channelTagColor } from './helpers';
import { useNotificationTemplatesLocale } from './locale';

const { Text } = Typography;

export interface TemplatePreviewRendererProps {
  title: string;
  body: string;
  format: NotificationTemplateFormat;
  channel: NotificationTemplateChannel;
}

const INLINE_TOKEN_RE =
  /(\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*)/g;

function renderInlineMarkdown(line: string, linkColor: string, codeBg: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  const re = new RegExp(INLINE_TOKEN_RE.source, 'g');
  let keyCounter = 0;

  while ((match = re.exec(line)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(line.slice(lastIndex, match.index));
    }

    if (match[2] && match[3]) {
      // Safe http(s) link
      nodes.push(
        <a
          key={`lnk-${keyCounter++}`}
          href={match[3]}
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: linkColor, textDecoration: 'underline' }}
        >
          {match[2]}
        </a>,
      );
    } else if (match[4]) {
      nodes.push(
        <code
          key={`code-${keyCounter++}`}
          style={{
            background: codeBg,
            padding: '1px 5px',
            borderRadius: 4,
            fontSize: '0.9em',
            fontFamily: 'var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)',
          }}
        >
          {match[4]}
        </code>,
      );
    } else if (match[5]) {
      nodes.push(<strong key={`b-${keyCounter++}`}>{match[5]}</strong>);
    } else if (match[6]) {
      nodes.push(<em key={`i-${keyCounter++}`}>{match[6]}</em>);
    }

    lastIndex = re.lastIndex;
  }

  if (lastIndex < line.length) {
    nodes.push(line.slice(lastIndex));
  }

  return nodes.length > 0 ? nodes : [line];
}

function SafeMarkdownBody({ content }: { content: string }) {
  const { token } = theme.useToken();

  const blocks = useMemo(() => {
    const lines = content.replace(/\r\n/g, '\n').split('\n');
    const out: ReactNode[] = [];
    let i = 0;
    let keyIdx = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Fenced code block
      if (line.trim().startsWith('```')) {
        const codeLines: string[] = [];
        i += 1;
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          codeLines.push(lines[i]);
          i += 1;
        }
        i += 1; // skip closing fence
        out.push(
          <pre
            key={`pre-${keyIdx++}`}
            className="acf-nt-md-codeblock"
            style={{
              background: token.colorFillAlter,
              border: `1px solid ${token.colorBorderSecondary}`,
              borderRadius: token.borderRadiusSM,
            }}
          >
            <code>{codeLines.join('\n')}</code>
          </pre>,
        );
        continue;
      }

      // Blank line
      if (!line.trim()) {
        i += 1;
        continue;
      }

      // Horizontal rule
      if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
        out.push(
          <hr
            key={`hr-${keyIdx++}`}
            style={{ border: 0, borderTop: `1px solid ${token.colorBorderSecondary}`, margin: '10px 0' }}
          />,
        );
        i += 1;
        continue;
      }

      // Headings
      const headingMatch = /^(#{1,4})\s+(.*)$/.exec(line);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const fontSize = level === 1 ? 16 : level === 2 ? 15 : 14;
        out.push(
          <div
            key={`h-${keyIdx++}`}
            style={{
              fontWeight: 600,
              fontSize,
              lineHeight: 1.4,
              margin: '8px 0 4px',
              color: token.colorTextHeading,
            }}
          >
            {renderInlineMarkdown(headingMatch[2], token.colorLink, token.colorFillTertiary)}
          </div>,
        );
        i += 1;
        continue;
      }

      // Blockquote
      if (/^\s*>\s?/.test(line)) {
        const quoteLines: string[] = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
          i += 1;
        }
        out.push(
          <blockquote
            key={`bq-${keyIdx++}`}
            style={{
              margin: '6px 0',
              padding: '4px 10px',
              borderLeft: `3px solid ${token.colorPrimaryBorder}`,
              background: token.colorFillQuaternary,
              color: token.colorTextSecondary,
              borderRadius: '0 4px 4px 0',
            }}
          >
            {quoteLines.map((ql, idx) => (
              <div key={idx}>
                {renderInlineMarkdown(ql, token.colorLink, token.colorFillTertiary)}
              </div>
            ))}
          </blockquote>,
        );
        continue;
      }

      // Unordered list
      if (/^\s*[-*+]\s+/.test(line)) {
        const listItems: string[] = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          listItems.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
          i += 1;
        }
        out.push(
          <ul key={`ul-${keyIdx++}`} className="acf-nt-md-list">
            {listItems.map((itemText, idx) => (
              <li key={idx}>
                {renderInlineMarkdown(itemText, token.colorLink, token.colorFillTertiary)}
              </li>
            ))}
          </ul>,
        );
        continue;
      }

      // Ordered list
      if (/^\s*\d+\.\s+/.test(line)) {
        const listItems: string[] = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          listItems.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
          i += 1;
        }
        out.push(
          <ol key={`ol-${keyIdx++}`} className="acf-nt-md-list">
            {listItems.map((itemText, idx) => (
              <li key={idx}>
                {renderInlineMarkdown(itemText, token.colorLink, token.colorFillTertiary)}
              </li>
            ))}
          </ol>,
        );
        continue;
      }

      // Paragraph (collect consecutive non-block lines)
      const paraLines: string[] = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !lines[i].trim().startsWith('```') &&
        !/^(#{1,4})\s+/.test(lines[i]) &&
        !/^\s*[-*+]\s+/.test(lines[i]) &&
        !/^\s*\d+\.\s+/.test(lines[i]) &&
        !/^\s*>\s?/.test(lines[i]) &&
        !/^\s*([-*_])\1{2,}\s*$/.test(lines[i])
      ) {
        paraLines.push(lines[i]);
        i += 1;
      }

      out.push(
        <p key={`p-${keyIdx++}`} className="acf-nt-md-para">
          {paraLines.map((pl, idx) => (
            <Fragment key={idx}>
              {idx > 0 && <br />}
              {renderInlineMarkdown(pl, token.colorLink, token.colorFillTertiary)}
            </Fragment>
          ))}
        </p>,
      );
    }

    return out;
  }, [content, token.colorBorderSecondary, token.colorFillAlter, token.colorFillQuaternary, token.colorFillTertiary, token.colorLink, token.colorPrimaryBorder, token.colorTextHeading, token.colorTextSecondary, token.borderRadiusSM]);

  return <div className="acf-nt-md-root">{blocks}</div>;
}

export default function TemplatePreviewRenderer({
  title,
  body,
  format,
  channel,
}: TemplatePreviewRendererProps) {
  const { token } = theme.useToken();
  const { text, channelLabel, formatLabel } = useNotificationTemplatesLocale();
  const [viewMode, setViewMode] = useState<'rendered' | 'raw'>('rendered');

  const htmlSrcDoc = useMemo(() => {
    if (format !== 'html') return '';
    return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 12px 14px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    font-size: 13px;
    line-height: 1.65;
    color: ${token.colorText};
    background: ${token.colorBgContainer};
    word-break: break-word;
  }
  a { color: ${token.colorLink}; }
  pre, code {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    background: ${token.colorFillAlter};
    border-radius: 4px;
  }
  code { padding: 1px 4px; }
  pre { padding: 8px 10px; overflow-x: auto; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border: 1px solid ${token.colorBorderSecondary}; padding: 6px 8px; text-align: left; }
</style>
</head>
<body>${body}</body>
</html>`;
  }, [body, format, token.colorBgContainer, token.colorBorderSecondary, token.colorFillAlter, token.colorLink, token.colorText]);

  const handleCopy = async () => {
    const combined = `${title}\n\n${body}`;
    const ok = await copyText(combined);
    if (ok) {
      message.success(text('copyRenderedSuccess'));
    } else {
      message.error(text('copyRenderedFailed'));
    }
  };

  return (
    <div
      className="acf-nt-preview-card"
      data-testid="nt-preview-card"
      style={{
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadiusLG,
        background: token.colorBgContainer,
        overflow: 'hidden',
      }}
    >
      {/* Mock notification header bar */}
      <div
        className="acf-nt-preview-card-bar"
        style={{
          background: token.colorFillAlter,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Space size={6} wrap>
          <Tag color={channelTagColor(channel)} style={{ margin: 0 }}>
            {channelLabel(channel)}
          </Tag>
          <Tag style={{ margin: 0 }}>{formatLabel(format)}</Tag>
        </Space>
        <Space size={6}>
          {format !== 'text' && (
            <Segmented
              size="small"
              value={viewMode}
              onChange={(val) => setViewMode(val as 'rendered' | 'raw')}
              options={[
                {
                  value: 'rendered',
                  label: (
                    <Space size={4}>
                      <EyeOutlined />
                      <span>{text('previewViewRendered')}</span>
                    </Space>
                  ),
                },
                {
                  value: 'raw',
                  label: (
                    <Space size={4}>
                      <CodeOutlined />
                      <span>{text('previewViewRaw')}</span>
                    </Space>
                  ),
                },
              ]}
            />
          )}
          <Button
            size="small"
            type="text"
            icon={<CopyOutlined />}
            onClick={handleCopy}
            title={text('copyRendered')}
            aria-label={text('copyRendered')}
          />
        </Space>
      </div>

      {/* Rendered Title */}
      <div
        className="acf-nt-preview-section"
        style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      >
        <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>
          {text('previewTitleLabel')}
        </Text>
        <div
          className="acf-nt-preview-title"
          data-testid="nt-preview-rendered-title"
          style={{ color: token.colorTextHeading }}
        >
          {title}
        </div>
      </div>

      {/* Rendered Body */}
      <div className="acf-nt-preview-section" data-testid="nt-preview-rendered-body">
        <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 6 }}>
          {text('previewBodyLabel')}
        </Text>

        {format === 'text' || viewMode === 'raw' ? (
          <pre
            className="acf-nt-preview-raw"
            style={{
              background: token.colorFillQuaternary,
              border: `1px solid ${token.colorBorderSecondary}`,
              borderRadius: token.borderRadiusSM,
              color: token.colorText,
            }}
          >
            {body}
          </pre>
        ) : format === 'markdown' ? (
          <div className="acf-nt-preview-md-wrap">
            <SafeMarkdownBody content={body} />
          </div>
        ) : (
          <iframe
            title={text('previewBodyLabel')}
            sandbox=""
            srcDoc={htmlSrcDoc}
            className="acf-nt-preview-html-iframe"
            style={{
              border: `1px solid ${token.colorBorderSecondary}`,
              borderRadius: token.borderRadiusSM,
              background: token.colorBgContainer,
            }}
          />
        )}
      </div>
    </div>
  );
}
