/**
 * JSON 结构化预览器：
 *  - 可折叠语法高亮树（支持一键全部展开/收起）；
 *  - 当根结构为对象数组（或 JSONL）时自动开放「表格」页签，直连 CsvTablePreview；
 *  - 当 JSON 因截断无法解析时自动降级到源码视图并给出温和提示。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Segmented, Space, Typography, theme } from 'antd';
import {
  CaretDownOutlined,
  CaretRightOutlined,
  CheckOutlined,
  CopyOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { FONT_STACKS } from '../../theme/tokens';
import { copyText } from '../../utils/clipboard';
import { message } from '../../utils/toast';
import CsvTablePreview from './CsvTablePreview';
import { isJsonObjectArray, parseJsonTable } from './csv-table.util';
import { useRichPreviewI18n } from './rich-preview-i18n';

const { Text } = Typography;

type JsonViewMode = 'tree' | 'table' | 'source';

export interface JsonTreePreviewProps {
  content: string;
  fileName?: string;
  sourceTruncated?: boolean;
  maxHeight?: number;
  onDownloadFull?: () => void | Promise<void>;
}

type TokenSet = ReturnType<typeof theme.useToken>['token'];

const DEFAULT_EXPAND_DEPTH = 2;

function JsonNode({
  name,
  value,
  depth,
  expandSignal,
  token,
}: {
  name?: string;
  value: unknown;
  depth: number;
  expandSignal: { mode: 'default' | 'all' | 'none'; version: number };
  token: TokenSet;
}) {
  const isArray = Array.isArray(value);
  const isObject = typeof value === 'object' && value !== null && !isArray;
  const isExpandable = isArray || isObject;

  const [open, setOpen] = useState(depth < DEFAULT_EXPAND_DEPTH);

  useEffect(() => {
    if (expandSignal.mode === 'all') setOpen(true);
    else if (expandSignal.mode === 'none') setOpen(depth === 0);
  }, [expandSignal, depth]);

  const indent = depth * 16;
  const keyLabel =
    name !== undefined ? (
      <span style={{ color: token.colorPrimary, marginRight: 4 }}>
        &quot;{name}&quot;:
      </span>
    ) : null;

  if (!isExpandable) {
    let rendered: React.ReactNode;
    if (value === null) {
      rendered = <span style={{ color: token.colorTextQuaternary }}>null</span>;
    } else if (typeof value === 'string') {
      rendered = (
        <span style={{ color: token.colorSuccessText, wordBreak: 'break-word' }}>
          {JSON.stringify(value)}
        </span>
      );
    } else if (typeof value === 'number') {
      rendered = <span style={{ color: token.colorWarningText }}>{String(value)}</span>;
    } else if (typeof value === 'boolean') {
      rendered = <span style={{ color: token.colorInfoText }}>{String(value)}</span>;
    } else {
      rendered = <span>{String(value)}</span>;
    }
    return (
      <div style={{ paddingLeft: indent + 16, lineHeight: 1.6 }}>
        {keyLabel}
        {rendered}
      </div>
    );
  }

  const entries: Array<[string, unknown]> = isArray
    ? value.map((item, idx) => [String(idx), item])
    : Object.entries(value as Record<string, unknown>);

  const openBracket = isArray ? '[' : '{';
  const closeBracket = isArray ? ']' : '}';

  if (entries.length === 0) {
    return (
      <div style={{ paddingLeft: indent + 16, lineHeight: 1.6 }}>
        {keyLabel}
        <span style={{ color: token.colorTextSecondary }}>
          {openBracket}
          {closeBracket}
        </span>
      </div>
    );
  }

  return (
    <div>
      <div
        role="button"
        tabIndex={0}
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setOpen((prev) => !prev);
          }
        }}
        style={{
          paddingLeft: indent,
          lineHeight: 1.6,
          cursor: 'pointer',
          userSelect: 'none',
          display: 'flex',
          alignItems: 'center',
          gap: 4,
        }}
      >
        <span style={{ width: 12, display: 'inline-flex', color: token.colorTextQuaternary }}>
          {open ? <CaretDownOutlined /> : <CaretRightOutlined />}
        </span>
        <span>
          {keyLabel}
          <span style={{ color: token.colorTextSecondary }}>{openBracket}</span>
          {!open && (
            <span style={{ color: token.colorTextQuaternary, fontSize: 11, marginInline: 4 }}>
              {isArray ? `${entries.length} items` : `${entries.length} keys`}
            </span>
          )}
          {!open && <span style={{ color: token.colorTextSecondary }}>{closeBracket}</span>}
        </span>
      </div>
      {open && (
        <div>
          {entries.map(([k, v]) => (
            <JsonNode
              key={k}
              name={isArray ? undefined : k}
              value={v}
              depth={depth + 1}
              expandSignal={expandSignal}
              token={token}
            />
          ))}
          <div style={{ paddingLeft: indent + 16, lineHeight: 1.6, color: token.colorTextSecondary }}>
            {closeBracket}
          </div>
        </div>
      )}
    </div>
  );
}

export default function JsonTreePreview({
  content,
  fileName,
  sourceTruncated = false,
  maxHeight = 460,
  onDownloadFull,
}: JsonTreePreviewProps) {
  const { t } = useTranslation();
  const { rt } = useRichPreviewI18n();
  const { token } = theme.useToken();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  const [expandSignal, setExpandSignal] = useState<{
    mode: 'default' | 'all' | 'none';
    version: number;
  }>({ mode: 'default', version: 0 });

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const parsedState = useMemo(() => {
    const trimmed = content.replace(/^\uFEFF/, '').trim();
    if (!trimmed) {
      return { ok: false as const, value: null, pretty: content, tabular: false };
    }
    try {
      const value: unknown = JSON.parse(trimmed);
      const pretty = JSON.stringify(value, null, 2);
      return {
        ok: true as const,
        value,
        pretty,
        tabular: isJsonObjectArray(value),
      };
    } catch {
      // 兼容 JSONL / NDJSON 对象数组
      const ndjson = parseJsonTable(trimmed);
      if (ndjson && ndjson.rows.length > 0) {
        return {
          ok: false as const,
          value: null,
          pretty: content,
          tabular: true,
        };
      }
      return { ok: false as const, value: null, pretty: content, tabular: false };
    }
  }, [content]);

  const [mode, setMode] = useState<JsonViewMode>(() => {
    if (!parsedState.ok && parsedState.tabular) return 'table';
    return parsedState.ok ? 'tree' : 'source';
  });

  useEffect(() => {
    if (!parsedState.ok && parsedState.tabular) {
      setMode('table');
    } else if (!parsedState.ok) {
      setMode('source');
    } else {
      setMode('tree');
    }
  }, [parsedState.ok, parsedState.tabular, content]);

  const handleCopy = async () => {
    const ok = await copyText(parsedState.pretty);
    if (ok) {
      setCopied(true);
      message.success(rt('richPreview.copied'));
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } else {
      message.error(t('common.copyFailed'));
    }
  };

  const options = useMemo(() => {
    const list: Array<{ label: string; value: JsonViewMode }> = [];
    if (parsedState.ok) {
      list.push({ label: rt('richPreview.jsonTree'), value: 'tree' });
    }
    if (parsedState.tabular) {
      list.push({ label: rt('richPreview.jsonTable'), value: 'table' });
    }
    list.push({ label: rt('richPreview.jsonSource'), value: 'source' });
    return list;
  }, [parsedState.ok, parsedState.tabular, rt]);

  return (
    <div data-testid="json-tree-preview" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {!parsedState.ok && !parsedState.tabular && (
        <Alert
          type="info"
          showIcon
          title={rt('richPreview.jsonInvalidFallback')}
        />
      )}

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 8,
        }}
      >
        <Space size={8} wrap>
          {options.length > 1 ? (
            <Segmented
              size="small"
              value={mode}
              onChange={(val) => setMode(val as JsonViewMode)}
              options={options}
            />
          ) : (
            <Text type="secondary" style={{ fontFamily: FONT_STACKS.mono, fontSize: 12 }}>
              JSON
            </Text>
          )}
          {mode === 'tree' && parsedState.ok && (
            <Space size={4}>
              <Button
                size="small"
                type="text"
                onClick={() => setExpandSignal((s) => ({ mode: 'all', version: s.version + 1 }))}
              >
                {rt('richPreview.jsonExpandAll')}
              </Button>
              <Button
                size="small"
                type="text"
                onClick={() => setExpandSignal((s) => ({ mode: 'none', version: s.version + 1 }))}
              >
                {rt('richPreview.jsonCollapseAll')}
              </Button>
            </Space>
          )}
        </Space>

        <Button
          size="small"
          type="text"
          icon={copied ? <CheckOutlined style={{ color: token.colorSuccess }} /> : <CopyOutlined />}
          onClick={() => void handleCopy()}
        >
          {copied ? rt('richPreview.copied') : rt('richPreview.copy')}
        </Button>
      </div>

      {mode === 'table' && parsedState.tabular ? (
        <CsvTablePreview
          content={content}
          format="json"
          fileName={fileName}
          sourceTruncated={sourceTruncated}
          scrollY={Math.max(240, maxHeight - 90)}
          onDownloadFull={onDownloadFull}
        />
      ) : mode === 'tree' && parsedState.ok ? (
        <div
          data-testid="json-tree-body"
          style={{
            maxHeight,
            overflow: 'auto',
            padding: 12,
            borderRadius: 8,
            border: `1px solid ${token.colorBorderSecondary}`,
            background: token.colorFillQuaternary,
            fontFamily: FONT_STACKS.mono,
            fontSize: 12,
          }}
        >
          <JsonNode
            value={parsedState.value}
            depth={0}
            expandSignal={expandSignal}
            token={token}
          />
        </div>
      ) : (
        <pre
          data-testid="json-source-body"
          style={{
            margin: 0,
            maxHeight,
            overflow: 'auto',
            padding: 12,
            borderRadius: 8,
            border: `1px solid ${token.colorBorderSecondary}`,
            background: token.colorFillQuaternary,
            fontFamily: FONT_STACKS.mono,
            fontSize: 12,
            lineHeight: 1.55,
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          }}
        >
          <code>{parsedState.pretty}</code>
        </pre>
      )}
    </div>
  );
}
