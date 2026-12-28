// ALLOW: Wave 44–58 功能与测试集中本文件（MermaidDiagramCard@L63 函数体 372 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 内置零依赖 Mermaid 图表渲染卡片：
 *  - 支持 flowchart/graph (TD/TB/LR/RL/BT, 子图, 节点形状, 边标签) 与 sequenceDiagram；
 *  - 自动跟随系统亮/暗主题色板；
 *  - 提供 Diagram | Source 切换、缩放 (- / 100% / + / Fit)、全屏弹窗、下载独立 SVG；
 *  - 流式输出半截或暂不支持语法时自动温和回退源码视图，语法补全后无缝切回图表。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Modal, Segmented, Space, Tooltip, theme } from 'antd';
import {
  CheckOutlined,
  CodeOutlined,
  CompressOutlined,
  CopyOutlined,
  DownOutlined,
  DownloadOutlined,
  FullscreenOutlined,
  InfoCircleOutlined,
  MenuUnfoldOutlined,
  PartitionOutlined,
  UpOutlined,
  ZoomInOutlined,
  ZoomOutOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { selectResolvedTheme, useThemeStore } from '../../theme/store';
import { copyText } from '../../utils/clipboard';
import { message } from '../../utils/toast';
import { useRichPreviewI18n } from '../rich-preview/rich-preview-i18n';
import {
  countCodeLines,
  sanitizeDownloadFilename,
  shouldOfferFold,
} from './code-block-helpers';
import CodeTextPanel from './CodeTextPanel';
import { useMarkdownI18n } from './markdown-i18n';
import { parseMermaid } from './mermaid-parser';
import {
  resolveMermaidPalette,
  serializeMermaidToSvg,
} from './mermaid-svg-serializer';
import MermaidSvgCanvas from './MermaidSvgCanvas';
import './markdown-code.css';

type DiagramViewChoice = 'auto' | 'diagram' | 'source';

const MIN_ZOOM = 0.4;
const MAX_ZOOM = 2.4;
const ZOOM_STEP = 0.2;

function clampZoom(v: number): number {
  return Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v)) * 100) / 100;
}

export interface MermaidDiagramCardProps {
  lang?: string;
  text: string;
}

export default function MermaidDiagramCard({
  lang = 'mermaid',
  text,
}: MermaidDiagramCardProps) {
  const { t } = useTranslation();
  const { rt } = useRichPreviewI18n();
  const { mt } = useMarkdownI18n();
  const { token } = theme.useToken();
  const isDark = useThemeStore(selectResolvedTheme) === 'dark';

  const parsed = useMemo(() => parseMermaid(text), [text]);
  const palette = useMemo(() => resolveMermaidPalette(isDark), [isDark]);
  const lineCount = useMemo(() => countCodeLines(text), [text]);
  const foldable = shouldOfferFold(lineCount);

  const [viewChoice, setViewChoice] = useState<DiagramViewChoice>('auto');
  const [zoom, setZoom] = useState(1);
  const [modalZoom, setModalZoom] = useState(1);
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const [wrapped, setWrapped] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const modalStageRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const effectiveMode: 'diagram' | 'source' =
    parsed.ok && viewChoice !== 'source' ? 'diagram' : 'source';
  const isFolded = foldable && !expanded;

  const handleFit = useCallback(
    (target: 'inline' | 'modal') => {
      if (!parsed.ok) return;
      const host = target === 'modal' ? modalStageRef.current : stageRef.current;
      const available = Math.max(240, (host?.clientWidth ?? 640) - 36);
      const fitScale = clampZoom(Math.min(1.25, available / parsed.diagram.width));
      if (target === 'modal') setModalZoom(fitScale);
      else setZoom(fitScale);
    },
    [parsed],
  );

  const handleDownloadSvg = useCallback(() => {
    if (!parsed.ok) return;
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      message.error(mt('markdown.mermaid.downloadFailed'));
      return;
    }
    try {
      const svgMarkup = serializeMermaidToSvg(parsed.diagram, palette);
      const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = sanitizeDownloadFilename(`diagram-${parsed.diagram.kind}`, 'svg');
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      message.success(mt('markdown.mermaid.downloadedSvg'));
    } catch {
      message.error(mt('markdown.mermaid.downloadFailed'));
    }
  }, [parsed, palette, mt]);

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

  const fallbackMessage = useMemo(() => {
    if (parsed.ok) return null;
    if (parsed.reason === 'streaming' || parsed.reason === 'empty') {
      return mt('markdown.mermaid.streamingHint');
    }
    if (parsed.reason === 'unsupported' && parsed.detectedType) {
      return mt('markdown.mermaid.unsupportedHint', { type: parsed.detectedType });
    }
    return mt('markdown.mermaid.fallbackHint');
  }, [parsed, mt]);

  const diagramKindBadge = parsed.ok
    ? parsed.diagram.kind === 'flowchart'
      ? mt('markdown.mermaid.kind.flowchart')
      : mt('markdown.mermaid.kind.sequence')
    : null;

  return (
    <div
      className="acf-md-card"
      data-testid="markdown-mermaid-card"
      data-lang={lang || 'mermaid'}
      data-view-mode={effectiveMode}
      data-parse-status={parsed.ok ? 'ok' : parsed.reason}
    >
      <div className="acf-md-toolbar">
        <div className="acf-md-toolbar-group">
          <span className="acf-md-lang">{lang || 'mermaid'}</span>
          {diagramKindBadge && (
            <span className="acf-md-badge" data-testid="mermaid-kind-badge">
              {diagramKindBadge}
            </span>
          )}
          <Segmented
            size="small"
            data-testid="mermaid-mode-toggle"
            value={effectiveMode}
            onChange={(val) => setViewChoice(val as 'diagram' | 'source')}
            options={[
              {
                value: 'diagram',
                disabled: !parsed.ok,
                label: (
                  <Space size={4}>
                    <PartitionOutlined />
                    <span>{mt('markdown.mermaid.diagram')}</span>
                  </Space>
                ),
              },
              {
                value: 'source',
                label: (
                  <Space size={4}>
                    <CodeOutlined />
                    <span>{mt('markdown.mermaid.source')}</span>
                  </Space>
                ),
              },
            ]}
          />
        </div>

        <div className="acf-md-toolbar-group">
          {effectiveMode === 'diagram' && parsed.ok ? (
            <>
              <Tooltip title={mt('markdown.mermaid.zoomOut')}>
                <Button
                  size="small"
                  type="text"
                  data-testid="mermaid-zoom-out-btn"
                  disabled={zoom <= MIN_ZOOM}
                  style={{ height: 22, paddingInline: 5, fontSize: 12 }}
                  icon={<ZoomOutOutlined />}
                  onClick={() => setZoom((z) => clampZoom(z - ZOOM_STEP))}
                />
              </Tooltip>
              <Tooltip title={mt('markdown.mermaid.zoomReset')}>
                <Button
                  size="small"
                  type="text"
                  data-testid="mermaid-zoom-reset-btn"
                  className="acf-md-zoom-readout"
                  style={{ height: 22, paddingInline: 4 }}
                  onClick={() => setZoom(1)}
                >
                  {Math.round(zoom * 100)}%
                </Button>
              </Tooltip>
              <Tooltip title={mt('markdown.mermaid.zoomIn')}>
                <Button
                  size="small"
                  type="text"
                  data-testid="mermaid-zoom-in-btn"
                  disabled={zoom >= MAX_ZOOM}
                  style={{ height: 22, paddingInline: 5, fontSize: 12 }}
                  icon={<ZoomInOutlined />}
                  onClick={() => setZoom((z) => clampZoom(z + ZOOM_STEP))}
                />
              </Tooltip>
              <Tooltip title={mt('markdown.mermaid.fitTip')}>
                <Button
                  size="small"
                  type="text"
                  data-testid="mermaid-fit-btn"
                  style={{ height: 22, paddingInline: 6, fontSize: 12 }}
                  icon={<CompressOutlined />}
                  onClick={() => handleFit('inline')}
                >
                  {mt('markdown.mermaid.fit')}
                </Button>
              </Tooltip>
              <Tooltip title={mt('markdown.mermaid.downloadSvg')}>
                <Button
                  size="small"
                  type="text"
                  data-testid="mermaid-download-btn"
                  style={{ height: 22, paddingInline: 5, fontSize: 12 }}
                  icon={<DownloadOutlined />}
                  onClick={handleDownloadSvg}
                />
              </Tooltip>
              <Tooltip title={mt('markdown.mermaid.fullscreen')}>
                <Button
                  size="small"
                  type="text"
                  data-testid="mermaid-fullscreen-btn"
                  style={{ height: 22, paddingInline: 5, fontSize: 12 }}
                  icon={<FullscreenOutlined />}
                  onClick={() => {
                    setModalZoom(1);
                    setFullscreenOpen(true);
                  }}
                />
              </Tooltip>
            </>
          ) : (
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

      {effectiveMode === 'diagram' && parsed.ok ? (
        <div
          ref={stageRef}
          className="acf-md-diagram-stage"
          data-testid="mermaid-diagram-stage"
        >
          <div className="acf-md-diagram-canvas">
            <MermaidSvgCanvas diagram={parsed.diagram} palette={palette} zoom={zoom} />
          </div>
        </div>
      ) : (
        <>
          {fallbackMessage && (
            <div className="acf-md-diagram-hint" data-testid="mermaid-fallback-hint">
              <InfoCircleOutlined />
              <span>{fallbackMessage}</span>
            </div>
          )}
          <CodeTextPanel
            text={text}
            lineCount={lineCount}
            wrapped={wrapped}
            folded={isFolded}
            onExpand={() => setExpanded(true)}
          />
        </>
      )}

      <Modal
        open={fullscreenOpen && parsed.ok}
        onCancel={() => setFullscreenOpen(false)}
        footer={null}
        width="min(1120px, 94vw)"
        destroyOnHidden
        title={
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingRight: 28,
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <span>{mt('markdown.mermaid.fullscreenTitle')}</span>
            <Space size={4}>
              <Button
                size="small"
                disabled={modalZoom <= MIN_ZOOM}
                icon={<ZoomOutOutlined />}
                onClick={() => setModalZoom((z) => clampZoom(z - ZOOM_STEP))}
              />
              <Button
                size="small"
                className="acf-md-zoom-readout"
                onClick={() => setModalZoom(1)}
              >
                {Math.round(modalZoom * 100)}%
              </Button>
              <Button
                size="small"
                disabled={modalZoom >= MAX_ZOOM}
                icon={<ZoomInOutlined />}
                onClick={() => setModalZoom((z) => clampZoom(z + ZOOM_STEP))}
              />
              <Button
                size="small"
                icon={<CompressOutlined />}
                onClick={() => handleFit('modal')}
              >
                {mt('markdown.mermaid.fit')}
              </Button>
              <Button
                size="small"
                icon={<DownloadOutlined />}
                onClick={handleDownloadSvg}
              >
                {mt('markdown.mermaid.downloadSvg')}
              </Button>
            </Space>
          </div>
        }
      >
        {parsed.ok && (
          <div
            ref={modalStageRef}
            className="acf-md-diagram-stage acf-md-diagram-stage--fullscreen"
            data-testid="mermaid-fullscreen-stage"
          >
            <div className="acf-md-diagram-canvas">
              <MermaidSvgCanvas
                diagram={parsed.diagram}
                palette={palette}
                zoom={modalZoom}
              />
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
