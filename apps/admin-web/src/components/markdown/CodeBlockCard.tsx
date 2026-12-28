/**
 * Markdown 统一代码块渲染入口：
 *  - diff / patch / udiff -> SideBySideDiffCard（红绿行号高亮 + Unified/Split + 补丁与纯代码复制）；
 *  - mermaid / mmd -> MermaidDiagramCard（离线 SVG 流程图/时序图 + 缩放/全屏/下载）；
 *  - html / svg（或 <!DOCTYPE / <svg 首部）-> InlineHtmlPreviewCard（懒挂载沙箱预览）；
 *  - 其他代码 -> 增强代码块（>18 行默认折叠 + 行数徽标 + 渐隐遮罩 + 软换行切换 + 一键复制）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Tooltip, theme } from 'antd';
import {
  CheckOutlined,
  CopyOutlined,
  DownOutlined,
  MenuUnfoldOutlined,
  UpOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { copyText } from '../../utils/clipboard';
import { message } from '../../utils/toast';
import { useRichPreviewI18n } from '../rich-preview/rich-preview-i18n';
import {
  countCodeLines,
  detectInlinePreviewKind,
  isDiffBlock,
  isMermaidBlock,
  shouldDefaultWrap,
  shouldOfferFold,
} from './code-block-helpers';
import CodeTextPanel from './CodeTextPanel';
import InlineChartCard, { isChartBlock } from './InlineChartCard';
import InlineHtmlPreviewCard from './InlineHtmlPreviewCard';
import { useMarkdownI18n } from './markdown-i18n';
import MermaidDiagramCard from './MermaidDiagramCard';
import SideBySideDiffCard from './SideBySideDiffCard';
import './markdown-code.css';

export interface CodeBlockCardProps {
  lang: string;
  text: string;
}

export default function CodeBlockCard({ lang, text }: CodeBlockCardProps) {
  const { t } = useTranslation();
  const { rt } = useRichPreviewI18n();
  const { mt } = useMarkdownI18n();
  const { token } = theme.useToken();

  const lineCount = useMemo(() => countCodeLines(text), [text]);
  const foldable = shouldOfferFold(lineCount);

  const [wrapOverride, setWrapOverride] = useState<{ lang: string; value: boolean } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  const wrapped =
    wrapOverride && wrapOverride.lang === lang ? wrapOverride.value : shouldDefaultWrap(lang);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  if (isDiffBlock(lang)) {
    return (
      <div style={{ margin: '8px 0' }}>
        <SideBySideDiffCard lang={lang} text={text} compact maxHeight={360} />
      </div>
    );
  }

  if (isMermaidBlock(lang)) {
    return <MermaidDiagramCard lang={lang} text={text} />;
  }

  if (isChartBlock(lang)) {
    return <InlineChartCard lang={lang} text={text} />;
  }

  const inlinePreviewKind = detectInlinePreviewKind(lang, text);
  if (inlinePreviewKind) {
    return <InlineHtmlPreviewCard lang={lang} text={text} kind={inlinePreviewKind} />;
  }

  const isFolded = foldable && !expanded;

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
      data-lang={lang || 'text'}
      data-folded={isFolded ? 'true' : 'false'}
      data-wrapped={wrapped ? 'true' : 'false'}
    >
      <div className="acf-md-toolbar">
        <div className="acf-md-toolbar-group">
          <span className="acf-md-lang">{lang || 'text'}</span>
          {foldable && (
            <span className="acf-md-badge" data-testid="markdown-code-line-count">
              {mt('markdown.code.lines', { count: lineCount })}
            </span>
          )}
        </div>

        <div className="acf-md-toolbar-group">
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
              onClick={() => setWrapOverride({ lang, value: !wrapped })}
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

      <CodeTextPanel
        text={text}
        lineCount={lineCount}
        wrapped={wrapped}
        folded={isFolded}
        onExpand={() => setExpanded(true)}
      />
    </div>
  );
}
