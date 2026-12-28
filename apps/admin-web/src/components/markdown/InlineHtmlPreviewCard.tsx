/**
 * 内联 HTML / SVG 沙箱预览卡片：
 *  - 默认展示源码（零额外 iframe 开销，流式输出友好）；
 *  - 切换至 Preview 时按需懒挂载既有 SandboxedHtmlPreview（强制 sandbox="allow-scripts"
 *    且绝不附加 allow-same-origin）；
 *  - 提供紧凑/高屏高度切换与全屏弹窗放大预览。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Modal, Segmented, Space, Tooltip, theme } from 'antd';
import {
  CheckOutlined,
  CodeOutlined,
  ColumnHeightOutlined,
  CopyOutlined,
  DownOutlined,
  EyeOutlined,
  FullscreenOutlined,
  MenuUnfoldOutlined,
  UpOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { copyText } from '../../utils/clipboard';
import { message } from '../../utils/toast';
import SandboxedHtmlPreview from '../rich-preview/SandboxedHtmlPreview';
import { useRichPreviewI18n } from '../rich-preview/rich-preview-i18n';
import {
  countCodeLines,
  shouldOfferFold,
  type InlineHtmlPreviewKind,
} from './code-block-helpers';
import CodeTextPanel from './CodeTextPanel';
import { useMarkdownI18n } from './markdown-i18n';
import './markdown-code.css';

type InlineMode = 'code' | 'preview';

const COMPACT_PREVIEW_HEIGHT = 280;
const TALL_PREVIEW_HEIGHT = 520;
const FULLSCREEN_PREVIEW_HEIGHT = 620;

export interface InlineHtmlPreviewCardProps {
  lang: string;
  text: string;
  kind: InlineHtmlPreviewKind;
}

export default function InlineHtmlPreviewCard({
  lang,
  text,
  kind,
}: InlineHtmlPreviewCardProps) {
  const { t } = useTranslation();
  const { rt } = useRichPreviewI18n();
  const { mt } = useMarkdownI18n();
  const { token } = theme.useToken();

  const lineCount = useMemo(() => countCodeLines(text), [text]);
  const foldable = shouldOfferFold(lineCount);

  const [mode, setMode] = useState<InlineMode>('code');
  const [wrapped, setWrapped] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [tallPreview, setTallPreview] = useState(false);
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const isFolded = foldable && !expanded;
  const previewHeight = tallPreview ? TALL_PREVIEW_HEIGHT : COMPACT_PREVIEW_HEIGHT;
  const displayLang = lang || kind;
  const kindLabel = kind.toUpperCase();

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
      className="acf-md-card"
      data-testid="markdown-code-block"
      data-lang={displayLang}
      data-preview-kind={kind}
      data-view-mode={mode}
      data-folded={isFolded ? 'true' : 'false'}
      data-wrapped={wrapped ? 'true' : 'false'}
    >
      <div className="acf-md-toolbar">
        <div className="acf-md-toolbar-group">
          <span className="acf-md-lang">{displayLang}</span>
          {foldable && (
            <span className="acf-md-badge" data-testid="markdown-code-line-count">
              {mt('markdown.code.lines', { count: lineCount })}
            </span>
          )}
          <Segmented
            size="small"
            data-testid="markdown-html-mode-toggle"
            value={mode}
            onChange={(val) => setMode(val as InlineMode)}
            options={[
              {
                value: 'code',
                label: (
                  <Space size={4}>
                    <CodeOutlined />
                    <span>{mt('markdown.html.code')}</span>
                  </Space>
                ),
              },
              {
                value: 'preview',
                label: (
                  <Space size={4}>
                    <EyeOutlined />
                    <span>{mt('markdown.html.preview')}</span>
                  </Space>
                ),
              },
            ]}
          />
        </div>

        <div className="acf-md-toolbar-group">
          {mode === 'code' ? (
            <>
              <Tooltip
                title={wrapped ? mt('markdown.code.wrapOnTip') : mt('markdown.code.wrapOffTip')}
              >
                <Button
                  size="small"
                  type={wrapped ? 'default' : 'text'}
                  aria-pressed={wrapped}
                  data-testid="markdown-code-wrap-btn"
                  style={{ height: 22, paddingInline: 6, fontSize: 12 }}
                  icon={<MenuUnfoldOutlined />}
                  onClick={() => setWrapped((v) => !v)}
                >
                  {mt('markdown.code.wrap')}
                </Button>
              </Tooltip>
              {foldable && (
                <Button
                  size="small"
                  type="text"
                  data-testid="markdown-code-fold-btn"
                  style={{ height: 22, paddingInline: 6, fontSize: 12 }}
                  icon={expanded ? <UpOutlined /> : <DownOutlined />}
                  onClick={() => setExpanded((v) => !v)}
                >
                  {expanded ? mt('markdown.code.collapse') : mt('markdown.code.expandAll')}
                </Button>
              )}
            </>
          ) : (
            <>
              <Tooltip title={mt('markdown.html.heightTip')}>
                <Button
                  size="small"
                  type={tallPreview ? 'default' : 'text'}
                  data-testid="markdown-html-height-btn"
                  style={{ height: 22, paddingInline: 6, fontSize: 12 }}
                  icon={<ColumnHeightOutlined />}
                  onClick={() => setTallPreview((v) => !v)}
                >
                  {tallPreview
                    ? mt('markdown.html.tallHeight')
                    : mt('markdown.html.compactHeight')}
                </Button>
              </Tooltip>
              <Tooltip title={mt('markdown.html.expandFullscreen')}>
                <Button
                  size="small"
                  type="text"
                  data-testid="markdown-html-expand-btn"
                  style={{ height: 22, paddingInline: 6, fontSize: 12 }}
                  icon={<FullscreenOutlined />}
                  onClick={() => setFullscreenOpen(true)}
                />
              </Tooltip>
            </>
          )}

          <Tooltip title={rt('richPreview.copyCode')}>
            <Button
              size="small"
              type="text"
              data-testid="markdown-code-copy-btn"
              style={{ height: 22, paddingInline: 6, fontSize: 12 }}
              icon={
                copied ? (
                  <CheckOutlined style={{ color: token.colorSuccess }} />
                ) : (
                  <CopyOutlined />
                )
              }
              onClick={() => void handleCopy()}
            >
              {copied ? rt('richPreview.copied') : rt('richPreview.copy')}
            </Button>
          </Tooltip>
        </div>
      </div>

      {mode === 'preview' ? (
        <div className="acf-md-preview-wrap" data-testid="markdown-html-preview-pane">
          <SandboxedHtmlPreview
            content={text}
            isSvg={kind === 'svg'}
            defaultMode="preview"
            height={previewHeight}
            title={mt('markdown.html.fullscreenTitle', { kind: kindLabel })}
          />
        </div>
      ) : (
        <CodeTextPanel
          text={text}
          lineCount={lineCount}
          wrapped={wrapped}
          folded={isFolded}
          onExpand={() => setExpanded(true)}
        />
      )}

      <Modal
        open={fullscreenOpen}
        onCancel={() => setFullscreenOpen(false)}
        footer={null}
        width="min(1100px, 92vw)"
        destroyOnHidden
        title={mt('markdown.html.fullscreenTitle', { kind: kindLabel })}
      >
        {fullscreenOpen && (
          <SandboxedHtmlPreview
            content={text}
            isSvg={kind === 'svg'}
            defaultMode="preview"
            height={FULLSCREEN_PREVIEW_HEIGHT}
            title={mt('markdown.html.fullscreenTitle', { kind: kindLabel })}
          />
        )}
      </Modal>
    </div>
  );
}
