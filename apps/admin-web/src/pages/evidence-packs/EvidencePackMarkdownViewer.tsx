import { useMemo, useState, type ReactNode } from 'react';
import { Button, Segmented, Space, Typography, theme } from 'antd';
import { CopyOutlined } from '@ant-design/icons';

import { FONT_STACKS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { message } from '../../utils/toast';
import type { EvidencePacksCopy } from './locales';

const { Text } = Typography;

type InlineToken =
  | { type: 'text'; value: string }
  | { type: 'code'; value: string }
  | { type: 'bold'; value: string }
  | { type: 'italic'; value: string };

type SummaryBlock =
  | { type: 'heading'; level: number; text: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'list'; items: string[] }
  | { type: 'code'; content: string }
  | { type: 'paragraph'; text: string };

const INLINE_RE = /(`[^`]+`|\*\*[^*]+\*\*|_[^_\n]+_|\*[^*\n]+\*)/g;

function parseInline(raw: string): InlineToken[] {
  const result: InlineToken[] = [];
  let cursor = 0;
  for (const match of raw.matchAll(INLINE_RE)) {
    const idx = match.index ?? 0;
    if (idx > cursor) {
      result.push({ type: 'text', value: raw.slice(cursor, idx) });
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      result.push({ type: 'code', value: token.slice(1, -1) });
    } else if (token.startsWith('**') && token.endsWith('**')) {
      result.push({ type: 'bold', value: token.slice(2, -2) });
    } else if (
      (token.startsWith('_') && token.endsWith('_')) ||
      (token.startsWith('*') && token.endsWith('*'))
    ) {
      result.push({ type: 'italic', value: token.slice(1, -1) });
    } else {
      result.push({ type: 'text', value: token });
    }
    cursor = idx + token.length;
  }
  if (cursor < raw.length) {
    result.push({ type: 'text', value: raw.slice(cursor) });
  }
  return result;
}

function renderInline(raw: string, keyPrefix: string, inlineCodeBg: string): ReactNode {
  return parseInline(raw).map((tok, i) => {
    const key = `${keyPrefix}-${i}`;
    switch (tok.type) {
      case 'code':
        return (
          <code
            key={key}
            style={{
              fontFamily: FONT_STACKS.mono,
              fontSize: 12,
              padding: '1px 5px',
              borderRadius: 4,
              background: inlineCodeBg,
              wordBreak: 'break-all',
            }}
          >
            {tok.value}
          </code>
        );
      case 'bold':
        return <strong key={key}>{tok.value}</strong>;
      case 'italic':
        return (
          <em key={key} style={{ opacity: 0.85 }}>
            {tok.value}
          </em>
        );
      default:
        return <span key={key}>{tok.value}</span>;
    }
  });
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  return /^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(trimmed);
}

/**
 * 纯 React 安全解析 `renderEvidencePackMarkdown` 输出的 GFM 子集（标题 / 表格 / 列表 / 代码块 / 行内样式），
 * 全程不使用 `dangerouslySetInnerHTML`，杜绝任何脚本注入风险。
 */
function parseSummaryMarkdown(source: string): SummaryBlock[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: SummaryBlock[] = [];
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

    const headingMatch = /^(#{1,4})\s+(.*)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length,
        text: headingMatch[2],
      });
      i += 1;
      continue;
    }

    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const headers = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().includes('|')) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'list', items });
      continue;
    }

    const paraLines: string[] = [trimmed];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^#{1,4}\s+/.test(lines[i].trim()) &&
      !/^[-*]\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith('```') &&
      !(
        lines[i].trim().includes('|') &&
        i + 1 < lines.length &&
        isTableSeparator(lines[i + 1])
      )
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join(' ') });
  }

  return blocks;
}

interface EvidencePackMarkdownViewerProps {
  source: string;
  copy: EvidencePacksCopy;
}

export default function EvidencePackMarkdownViewer({
  source,
  copy,
}: EvidencePackMarkdownViewerProps) {
  const { token } = theme.useToken();
  const [mode, setMode] = useState<'rendered' | 'raw'>('rendered');
  const blocks = useMemo(() => parseSummaryMarkdown(source || ''), [source]);

  const handleCopy = async () => {
    const ok = await copyText(source);
    if (ok) message.success(copy.toast.copiedMarkdown);
    else message.error(copy.toast.copyFailed);
  };

  if (!source.trim()) {
    return <Text type="secondary">{copy.drawer.emptySummary}</Text>;
  }

  return (
    <Space
      orientation="vertical"
      size="small"
      style={{ width: '100%' }}
      data-testid="evidence-pack-markdown-viewer"
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <Segmented<'rendered' | 'raw'>
          size="small"
          value={mode}
          onChange={(val) => setMode(val)}
          options={[
            { label: copy.drawer.viewRendered, value: 'rendered' },
            { label: copy.drawer.viewRaw, value: 'raw' },
          ]}
        />
        <Button size="small" icon={<CopyOutlined />} onClick={() => void handleCopy()}>
          {copy.actions.copyMarkdown}
        </Button>
      </div>

      {mode === 'raw' ? (
        <pre
          style={{
            margin: 0,
            padding: 12,
            borderRadius: token.borderRadius,
            background: token.colorFillQuaternary,
            border: `1px solid ${token.colorBorderSecondary}`,
            fontFamily: FONT_STACKS.mono,
            fontSize: 12,
            lineHeight: 1.6,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            maxHeight: 520,
            overflowY: 'auto',
          }}
        >
          {source}
        </pre>
      ) : (
        <div
          style={{
            padding: 16,
            borderRadius: token.borderRadius,
            border: `1px solid ${token.colorBorderSecondary}`,
            background: token.colorBgContainer,
            fontSize: 13,
            lineHeight: 1.65,
          }}
        >
          {blocks.map((block, idx) => {
            const key = `md-${idx}`;
            if (block.type === 'heading') {
              const sizes = [17, 15, 14, 13];
              const fontSize = sizes[Math.min(block.level - 1, 3)];
              return (
                <div
                  key={key}
                  style={{
                    fontSize,
                    fontWeight: 600,
                    marginTop: idx === 0 ? 0 : 16,
                    marginBottom: 8,
                    paddingBottom: block.level <= 2 ? 4 : 0,
                    borderBottom:
                      block.level <= 2
                        ? `1px solid ${token.colorBorderSecondary}`
                        : undefined,
                    color: token.colorTextHeading,
                  }}
                >
                  {renderInline(block.text, key, token.colorFillTertiary)}
                </div>
              );
            }

            if (block.type === 'table') {
              return (
                <div
                  key={key}
                  style={{
                    width: '100%',
                    overflowX: 'auto',
                    marginBottom: 12,
                  }}
                >
                  <table
                    style={{
                      width: '100%',
                      borderCollapse: 'collapse',
                      fontSize: 12,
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
                              borderRight: `1px solid ${token.colorBorderSecondary}`,
                              fontWeight: 600,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {renderInline(header, `${key}-h-${hIdx}`, token.colorFillTertiary)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {block.rows.map((row, rIdx) => (
                        <tr
                          key={`${key}-r-${rIdx}`}
                          style={{
                            borderBottom: `1px solid ${token.colorBorderSecondary}`,
                          }}
                        >
                          {block.headers.map((_, cIdx) => (
                            <td
                              key={`${key}-r-${rIdx}-c-${cIdx}`}
                              style={{
                                padding: '6px 10px',
                                borderRight: `1px solid ${token.colorBorderSecondary}`,
                                verticalAlign: 'top',
                                wordBreak: 'break-word',
                              }}
                            >
                              {renderInline(row[cIdx] ?? '', `${key}-r-${rIdx}-c-${cIdx}`, token.colorFillTertiary)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            }

            if (block.type === 'list') {
              return (
                <ul
                  key={key}
                  style={{ margin: '6px 0 10px', paddingLeft: 20 }}
                >
                  {block.items.map((item, itemIdx) => (
                    <li key={`${key}-li-${itemIdx}`} style={{ marginBottom: 4 }}>
                      {renderInline(item, `${key}-li-${itemIdx}`, token.colorFillTertiary)}
                    </li>
                  ))}
                </ul>
              );
            }

            if (block.type === 'code') {
              return (
                <pre
                  key={key}
                  style={{
                    margin: '8px 0',
                    padding: 10,
                    borderRadius: token.borderRadiusSM,
                    background: token.colorFillQuaternary,
                    border: `1px solid ${token.colorBorderSecondary}`,
                    fontFamily: FONT_STACKS.mono,
                    fontSize: 12,
                    overflowX: 'auto',
                  }}
                >
                  <code>{block.content}</code>
                </pre>
              );
            }

            return (
              <p key={key} style={{ margin: '6px 0' }}>
                {renderInline(block.text, key, token.colorFillTertiary)}
              </p>
            );
          })}
        </div>
      )}
    </Space>
  );
}
