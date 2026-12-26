/**
 * 代码补丁 Diff 预览器：支持 Unified / Split 双视图切换、增删统计徽标（+N / -M）、
 * 旧/新行号槽位与一键复制补丁原文。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Empty, Segmented, Space, Tag, Tooltip, Typography, theme } from 'antd';
import { CheckOutlined, CopyOutlined, FileTextOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { FONT_STACKS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { message } from '../../utils/toast';
import {
  parseUnifiedDiff,
  type DiffFileSection,
  type DiffLine,
  type DiffSplitCell,
} from './diff-parser.util';
import { useRichPreviewI18n } from './rich-preview-i18n';

const { Text } = Typography;

export type DiffViewMode = 'unified' | 'split';

export interface DiffCodePreviewProps {
  /** Unified diff / patch 文本 */
  content: string;
  /** 初始视图模式（默认 'unified'） */
  defaultViewMode?: DiffViewMode;
  /** 紧凑模式：内嵌于 Markdown 代码块时使用更小的外距与头栏 */
  compact?: boolean;
  /** 内容区最大高度 */
  maxHeight?: number | string;
  /** 当补丁未携带 diff --git 文件头时的展示名 */
  fileName?: string;
}

type TokenSet = ReturnType<typeof theme.useToken>['token'];

function unifiedRowStyle(type: DiffLine['type'], token: TokenSet): React.CSSProperties {
  if (type === 'add') {
    return { background: token.colorSuccessBg, color: token.colorText };
  }
  if (type === 'del') {
    return { background: token.colorErrorBg, color: token.colorText };
  }
  if (type === 'hunk') {
    return { background: token.colorInfoBg, color: token.colorInfoText };
  }
  if (type === 'meta') {
    return { background: token.colorFillQuaternary, color: token.colorTextSecondary };
  }
  return { background: 'transparent', color: token.colorText };
}

function splitCellBg(kind: DiffSplitCell['kind'], token: TokenSet): string {
  if (kind === 'add') return token.colorSuccessBg;
  if (kind === 'del') return token.colorErrorBg;
  if (kind === 'empty') return token.colorFillQuaternary;
  return 'transparent';
}

function DiffFileUnified({
  section,
  token,
}: {
  section: DiffFileSection;
  token: TokenSet;
}) {
  return (
    <table
      style={{
        width: '100%',
        borderCollapse: 'collapse',
        fontFamily: FONT_STACKS.mono,
        fontSize: 12,
        lineHeight: 1.55,
      }}
    >
      <tbody>
        {section.lines.map((line, idx) => {
          const rowStyle = unifiedRowStyle(line.type, token);
          const signColor =
            line.type === 'add'
              ? token.colorSuccessText
              : line.type === 'del'
                ? token.colorErrorText
                : token.colorTextQuaternary;
          if (line.type === 'hunk' || line.type === 'meta') {
            return (
              <tr key={idx} style={rowStyle} data-diff-line={line.type}>
                <td
                  colSpan={2}
                  style={{
                    width: 84,
                    padding: '1px 8px',
                    textAlign: 'right',
                    userSelect: 'none',
                    borderRight: `1px solid ${token.colorBorderSecondary}`,
                    color: token.colorTextQuaternary,
                  }}
                >
                  {line.type === 'hunk' ? '@@' : ''}
                </td>
                <td
                  colSpan={2}
                  style={{
                    padding: '2px 10px',
                    whiteSpace: 'pre',
                    fontWeight: line.type === 'hunk' ? 500 : 400,
                  }}
                >
                  {line.content}
                </td>
              </tr>
            );
          }

          return (
            <tr key={idx} style={rowStyle} data-diff-line={line.type}>
              <td
                style={{
                  width: 42,
                  minWidth: 42,
                  padding: '0 6px',
                  textAlign: 'right',
                  userSelect: 'none',
                  color: token.colorTextQuaternary,
                  borderRight: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                {line.oldLine ?? ''}
              </td>
              <td
                style={{
                  width: 42,
                  minWidth: 42,
                  padding: '0 6px',
                  textAlign: 'right',
                  userSelect: 'none',
                  color: token.colorTextQuaternary,
                  borderRight: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                {line.newLine ?? ''}
              </td>
              <td
                style={{
                  width: 18,
                  minWidth: 18,
                  padding: '0 4px',
                  textAlign: 'center',
                  userSelect: 'none',
                  fontWeight: 600,
                  color: signColor,
                }}
              >
                {line.prefix}
              </td>
              <td
                style={{
                  padding: '0 10px 0 2px',
                  whiteSpace: 'pre',
                }}
              >
                {line.content}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function DiffFileSplit({
  section,
  token,
  originalLabel,
  modifiedLabel,
}: {
  section: DiffFileSection;
  token: TokenSet;
  originalLabel: string;
  modifiedLabel: string;
}) {
  return (
    <table
      style={{
        width: '100%',
        borderCollapse: 'collapse',
        tableLayout: 'fixed',
        fontFamily: FONT_STACKS.mono,
        fontSize: 12,
        lineHeight: 1.55,
      }}
    >
      <colgroup>
        <col style={{ width: 46 }} />
        <col style={{ width: 'calc(50% - 46px)' }} />
        <col style={{ width: 46 }} />
        <col style={{ width: 'calc(50% - 46px)' }} />
      </colgroup>
      <thead>
        <tr
          style={{
            background: token.colorFillQuaternary,
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
            color: token.colorTextSecondary,
            fontSize: 11,
          }}
        >
          <th colSpan={2} style={{ padding: '3px 10px', textAlign: 'left', fontWeight: 500 }}>
            {originalLabel}
          </th>
          <th
            colSpan={2}
            style={{
              padding: '3px 10px',
              textAlign: 'left',
              fontWeight: 500,
              borderLeft: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            {modifiedLabel}
          </th>
        </tr>
      </thead>
      <tbody>
        {section.splitRows.map((row, idx) => {
          if (row.type === 'hunk' || row.type === 'meta') {
            return (
              <tr
                key={idx}
                style={
                  row.type === 'hunk'
                    ? { background: token.colorInfoBg, color: token.colorInfoText }
                    : { background: token.colorFillQuaternary, color: token.colorTextSecondary }
                }
                data-diff-line={row.type}
              >
                <td
                  colSpan={4}
                  style={{
                    padding: '2px 10px',
                    whiteSpace: 'pre',
                    overflowX: 'auto',
                  }}
                >
                  {row.metaText}
                </td>
              </tr>
            );
          }

          const left = row.left;
          const right = row.right;
          return (
            <tr key={idx} data-diff-line="split-pair">
              <td
                style={{
                  padding: '0 6px',
                  textAlign: 'right',
                  userSelect: 'none',
                  color: token.colorTextQuaternary,
                  background: left ? splitCellBg(left.kind, token) : 'transparent',
                  borderRight: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                {left?.lineNumber ?? ''}
              </td>
              <td
                data-diff-side="left"
                data-diff-kind={left?.kind ?? 'empty'}
                style={{
                  padding: '0 8px',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-all',
                  background: left ? splitCellBg(left.kind, token) : 'transparent',
                  color: left?.kind === 'del' ? token.colorText : token.colorText,
                  borderRight: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                {left?.kind === 'del' ? (
                  <span style={{ color: token.colorErrorText, marginRight: 4, userSelect: 'none' }}>-</span>
                ) : null}
                {left?.content ?? ''}
              </td>
              <td
                style={{
                  padding: '0 6px',
                  textAlign: 'right',
                  userSelect: 'none',
                  color: token.colorTextQuaternary,
                  background: right ? splitCellBg(right.kind, token) : 'transparent',
                  borderRight: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                {right?.lineNumber ?? ''}
              </td>
              <td
                data-diff-side="right"
                data-diff-kind={right?.kind ?? 'empty'}
                style={{
                  padding: '0 8px',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-all',
                  background: right ? splitCellBg(right.kind, token) : 'transparent',
                  color: token.colorText,
                }}
              >
                {right?.kind === 'add' ? (
                  <span style={{ color: token.colorSuccessText, marginRight: 4, userSelect: 'none' }}>+</span>
                ) : null}
                {right?.content ?? ''}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export default function DiffCodePreview({
  content,
  defaultViewMode = 'unified',
  compact = false,
  maxHeight = 460,
  fileName,
}: DiffCodePreviewProps) {
  const { t } = useTranslation();
  const { rt } = useRichPreviewI18n();
  const { token } = theme.useToken();
  const [viewMode, setViewMode] = useState<DiffViewMode>(defaultViewMode);
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const parsed = useMemo(() => parseUnifiedDiff(content, fileName ?? ''), [content, fileName]);

  const handleCopy = async () => {
    const ok = await copyText(content);
    if (ok) {
      setCopied(true);
      message.success(rt('richPreview.copied'));
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } else {
      message.error(t('common.copyFailed'));
    }
  };

  if (parsed.files.length === 0) {
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={rt('richPreview.diffEmpty')}
      />
    );
  }

  return (
    <div
      data-testid="diff-code-preview"
      data-view-mode={viewMode}
      style={{
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: 8,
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
          padding: compact ? '4px 10px' : '6px 12px',
          background: token.colorFillQuaternary,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Space size={6} wrap>
          <Text
            type="secondary"
            style={{
              fontFamily: FONT_STACKS.mono,
              fontSize: 11,
              fontWeight: 600,
              textTransform: 'uppercase',
            }}
          >
            diff
          </Text>
          {parsed.files.length > 1 ? (
            <Tag style={{ marginInlineEnd: 0 }}>
              {rt('richPreview.diffFiles', { count: parsed.files.length })}
            </Tag>
          ) : null}
          <Tag
            color="success"
            data-testid="diff-stat-additions"
            style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono }}
          >
            +{parsed.totalAdditions}
          </Tag>
          <Tag
            color="error"
            data-testid="diff-stat-deletions"
            style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono }}
          >
            -{parsed.totalDeletions}
          </Tag>
        </Space>

        <Space size={6}>
          <Segmented
            size="small"
            value={viewMode}
            onChange={(val) => setViewMode(val as DiffViewMode)}
            options={[
              { label: rt('richPreview.diffUnified'), value: 'unified' },
              { label: rt('richPreview.diffSplit'), value: 'split' },
            ]}
          />
          <Tooltip title={rt('richPreview.diffCopy')}>
            <Button
              size="small"
              type="text"
              data-testid="diff-copy-btn"
              icon={copied ? <CheckOutlined style={{ color: token.colorSuccess }} /> : <CopyOutlined />}
              onClick={() => void handleCopy()}
            >
              {copied ? rt('richPreview.copied') : rt('richPreview.copy')}
            </Button>
          </Tooltip>
        </Space>
      </div>

      <div
        style={{
          maxHeight,
          overflow: 'auto',
        }}
      >
        {parsed.files.map((section, idx) => (
          <div
            key={section.id}
            style={{
              borderTop: idx > 0 ? `1px solid ${token.colorBorderSecondary}` : undefined,
            }}
          >
            {(parsed.files.length > 1 || section.displayPath) && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '4px 12px',
                  background: token.colorFillAlter,
                  borderBottom: `1px solid ${token.colorBorderSecondary}`,
                  fontFamily: FONT_STACKS.mono,
                  fontSize: 12,
                }}
              >
                <Space size={6} style={{ minWidth: 0 }}>
                  <FileTextOutlined style={{ color: token.colorTextSecondary }} />
                  <Text
                    style={{
                      fontFamily: FONT_STACKS.mono,
                      fontSize: 12,
                      wordBreak: 'break-all',
                    }}
                  >
                    {section.displayPath}
                  </Text>
                </Space>
                <Space size={4}>
                  <Text style={{ fontFamily: FONT_STACKS.mono, fontSize: 11, color: token.colorSuccessText }}>
                    +{section.additions}
                  </Text>
                  <Text style={{ fontFamily: FONT_STACKS.mono, fontSize: 11, color: token.colorErrorText }}>
                    -{section.deletions}
                  </Text>
                </Space>
              </div>
            )}

            <div style={{ overflowX: 'auto' }}>
              {viewMode === 'unified' ? (
                <DiffFileUnified section={section} token={token} />
              ) : (
                <DiffFileSplit
                  section={section}
                  token={token}
                  originalLabel={rt('richPreview.diffOriginal')}
                  modifiedLabel={rt('richPreview.diffModified')}
                />
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
