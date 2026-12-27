// ALLOW: Wave 44–58 功能与测试集中本文件（ArtifactRichViewer@L276 函数体 313 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 统一产物富文本预览入口：
 * 按文件名、MIME 与内容特征自动分发到专业预览器——
 * CSV/TSV 交互表、Unified/Split 代码 Diff、GFM Markdown、严格沙箱 HTML/SVG、
 * JSON 折叠高亮树（数组自动支持表格视图）、可缩放图片与纯文本源码切换。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Empty,
  Image,
  Segmented,
  Space,
  Tag,
  Typography,
  theme,
} from 'antd';
import {
  CheckOutlined,
  CodeOutlined,
  CopyOutlined,
  DownloadOutlined,
  EyeOutlined,
  FileUnknownOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { FONT_STACKS } from '../../theme/tokens';
import { formatArtifactSize } from '../../utils/artifactSize';
import { copyText } from '../../utils/clipboard';
import { message } from '../../utils/toast';
import MarkdownView from '../MarkdownView';
import CsvTablePreview from './CsvTablePreview';
import DiffCodePreview from './DiffCodePreview';
import JsonTreePreview from './JsonTreePreview';
import SandboxedHtmlPreview from './SandboxedHtmlPreview';
import {
  detectArtifactFormat,
  isRichPreviewTruncated,
  type ArtifactRichFormat,
} from './artifact-format.util';
import { useRichPreviewI18n, type RichPreviewKey } from './rich-preview-i18n';

const { Text } = Typography;

export interface ArtifactRichViewerProps {
  /** 产物文件名（用于格式探测与导出命名） */
  name?: string | null;
  /** 产物 MIME 类型 */
  mimeType?: string | null;
  /** 后端预览分类 */
  kind?: 'text' | 'image' | 'binary' | null;
  /** 文本预览正文 */
  content?: string | null;
  /** 图片产物的 Object URL / 安全图像地址 */
  imageUrl?: string | null;
  /** 产物原始字节数 */
  size?: number;
  /** 后端预览响应是否已截断 */
  truncated?: boolean;
  /** 显式覆盖自动嗅探的格式 */
  formatOverride?: ArtifactRichFormat;
  /** 内容区域最大高度（默认 480） */
  maxHeight?: number;
  /** 可选完整文件下载回调 */
  onDownload?: () => void | Promise<void>;
  /** 下载按钮 loading 态 */
  downloading?: boolean;
  /** 隐藏顶部格式/元信息工具栏 */
  hideHeader?: boolean;
}

const FORMAT_TAG_COLOR: Record<ArtifactRichFormat, string> = {
  csv: 'green',
  tsv: 'green',
  json: 'gold',
  markdown: 'blue',
  diff: 'purple',
  html: 'cyan',
  svg: 'cyan',
  image: 'geekblue',
  text: 'default',
  binary: 'default',
};

const FORMAT_I18N_KEY: Record<ArtifactRichFormat, RichPreviewKey> = {
  csv: 'richPreview.format.csv',
  tsv: 'richPreview.format.tsv',
  json: 'richPreview.format.json',
  markdown: 'richPreview.format.markdown',
  diff: 'richPreview.format.diff',
  html: 'richPreview.format.html',
  svg: 'richPreview.format.svg',
  image: 'richPreview.format.image',
  text: 'richPreview.format.text',
  binary: 'richPreview.format.binary',
};

/** 拥有独立外层「预览 / 源码」切换的格式（html/svg/json 内部已自带模式切换）。 */
const OUTER_RAW_TOGGLE_FORMATS = new Set<ArtifactRichFormat>([
  'csv',
  'tsv',
  'markdown',
  'diff',
]);

function PlainTextViewer({
  content,
  maxHeight,
}: {
  content: string;
  maxHeight: number;
}) {
  const { t } = useTranslation();
  const { rt } = useRichPreviewI18n();
  const { token } = theme.useToken();
  const [wrap, setWrap] = useState(true);
  const [showLineNumbers, setShowLineNumbers] = useState(true);
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const lines = useMemo(() => content.replace(/\r\n?/g, '\n').split('\n'), [content]);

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

  if (!content) {
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={rt('richPreview.emptyContent')}
      />
    );
  }

  return (
    <div
      data-testid="rich-preview-raw-text"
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
          gap: 8,
          padding: '4px 10px',
          background: token.colorFillQuaternary,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Space size={4}>
          <Button
            size="small"
            type={showLineNumbers ? 'default' : 'text'}
            onClick={() => setShowLineNumbers((v) => !v)}
          >
            {rt('richPreview.lineNumbers')}
          </Button>
          <Button
            size="small"
            type={wrap ? 'default' : 'text'}
            onClick={() => setWrap((v) => !v)}
          >
            {rt('richPreview.wrapLines')}
          </Button>
        </Space>

        <Button
          size="small"
          type="text"
          data-testid="raw-text-copy-btn"
          icon={copied ? <CheckOutlined style={{ color: token.colorSuccess }} /> : <CopyOutlined />}
          onClick={() => void handleCopy()}
        >
          {copied ? rt('richPreview.copied') : rt('richPreview.copy')}
        </Button>
      </div>

      <div style={{ maxHeight, overflow: 'auto', background: token.colorFillQuaternary }}>
        {showLineNumbers ? (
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
              {lines.map((line, idx) => (
                <tr key={idx}>
                  <td
                    style={{
                      width: 44,
                      minWidth: 44,
                      padding: '0 8px',
                      textAlign: 'right',
                      verticalAlign: 'top',
                      userSelect: 'none',
                      color: token.colorTextQuaternary,
                      borderRight: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    {idx + 1}
                  </td>
                  <td
                    style={{
                      padding: '0 12px',
                      whiteSpace: wrap ? 'pre-wrap' : 'pre',
                      wordBreak: wrap ? 'break-word' : 'normal',
                      color: token.colorText,
                    }}
                  >
                    {line || '\u00a0'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <pre
            style={{
              margin: 0,
              padding: 12,
              fontFamily: FONT_STACKS.mono,
              fontSize: 12,
              lineHeight: 1.55,
              whiteSpace: wrap ? 'pre-wrap' : 'pre',
              wordBreak: wrap ? 'break-word' : 'normal',
              color: token.colorText,
            }}
          >
            <code>{content}</code>
          </pre>
        )}
      </div>
    </div>
  );
}

export default function ArtifactRichViewer({
  name,
  mimeType,
  kind,
  content,
  imageUrl,
  size,
  truncated,
  formatOverride,
  maxHeight = 480,
  onDownload,
  downloading = false,
  hideHeader = false,
}: ArtifactRichViewerProps) {
  const { t } = useTranslation();
  const { rt } = useRichPreviewI18n();
  const { token } = theme.useToken();
  const [viewMode, setViewMode] = useState<'rich' | 'raw'>('rich');
  const [imageLoadFailed, setImageLoadFailed] = useState(false);

  const format = useMemo<ArtifactRichFormat>(() => {
    if (formatOverride) return formatOverride;
    return detectArtifactFormat({ name, mimeType, kind, content });
  }, [formatOverride, name, mimeType, kind, content]);

  const isTruncated = useMemo(
    () => isRichPreviewTruncated({ truncated, size, content }),
    [truncated, size, content],
  );

  // 切换不同产物时复位视图模式和图片失败状态
  useEffect(() => {
    setViewMode('rich');
    setImageLoadFailed(false);
  }, [name, imageUrl, format]);

  const textContent = content ?? '';
  const canToggleRaw =
    OUTER_RAW_TOGGLE_FORMATS.has(format) && content !== null && content !== undefined;

  const renderImage = () => {
    if (!imageUrl) {
      return (
        <Alert
          type="info"
          showIcon
          title={rt('richPreview.imageUnavailable')}
          description={
            typeof size === 'number' ? formatArtifactSize(size) : undefined
          }
          action={
            onDownload ? (
              <Button
                size="small"
                icon={<DownloadOutlined />}
                loading={downloading}
                onClick={() => void onDownload()}
              >
                {t('artifacts.download')}
              </Button>
            ) : undefined
          }
        />
      );
    }

    if (imageLoadFailed) {
      return (
        <Alert
          type="error"
          showIcon
          title={rt('richPreview.imageLoadFailed')}
          action={
            onDownload ? (
              <Button
                size="small"
                icon={<DownloadOutlined />}
                loading={downloading}
                onClick={() => void onDownload()}
              >
                {t('artifacts.download')}
              </Button>
            ) : undefined
          }
        />
      );
    }

    return (
      <div
        data-testid="rich-preview-image"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 16,
          minHeight: 180,
          maxHeight,
          overflow: 'auto',
          borderRadius: 8,
          border: `1px solid ${token.colorBorderSecondary}`,
          background: token.colorFillQuaternary,
        }}
      >
        <Image
          src={imageUrl}
          alt={name ?? rt('richPreview.format.image')}
          style={{ maxHeight: Math.max(140, maxHeight - 40), maxWidth: '100%', objectFit: 'contain' }}
          onError={() => setImageLoadFailed(true)}
        />
      </div>
    );
  };

  const renderContent = () => {
    if (format === 'binary') {
      return (
        <div
          data-testid="rich-preview-binary"
          style={{
            padding: 20,
            borderRadius: 8,
            border: `1px solid ${token.colorBorderSecondary}`,
            background: token.colorFillQuaternary,
            textAlign: 'center',
          }}
        >
          <Space orientation="vertical" size={10} align="center">
            <FileUnknownOutlined style={{ fontSize: 28, color: token.colorTextQuaternary }} />
            <Text>{rt('richPreview.binaryNotice')}</Text>
            {(mimeType || typeof size === 'number') && (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {[mimeType, typeof size === 'number' ? formatArtifactSize(size) : null]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            )}
            {onDownload ? (
              <Button
                type="primary"
                size="small"
                icon={<DownloadOutlined />}
                loading={downloading}
                onClick={() => void onDownload()}
              >
                {t('artifacts.download')}
              </Button>
            ) : null}
          </Space>
        </div>
      );
    }

    if (format === 'image') {
      return renderImage();
    }

    if (format === 'svg') {
      if (content !== null && content !== undefined && content.trim().length > 0) {
        return (
          <SandboxedHtmlPreview
            content={textContent}
            title={name ?? undefined}
            isSvg
            height={maxHeight}
          />
        );
      }
      return renderImage();
    }

    if (viewMode === 'raw' && canToggleRaw) {
      return <PlainTextViewer content={textContent} maxHeight={maxHeight} />;
    }

    switch (format) {
      case 'csv':
      case 'tsv':
        return (
          <CsvTablePreview
            content={textContent}
            format={format}
            fileName={name ?? undefined}
            sourceTruncated={isTruncated}
            scrollY={Math.max(240, maxHeight - 100)}
            onDownloadFull={onDownload}
          />
        );
      case 'diff':
        return (
          <DiffCodePreview
            content={textContent}
            fileName={name ?? undefined}
            maxHeight={maxHeight}
          />
        );
      case 'html':
        return (
          <SandboxedHtmlPreview
            content={textContent}
            title={name ?? undefined}
            height={maxHeight}
          />
        );
      case 'json':
        return (
          <JsonTreePreview
            content={textContent}
            fileName={name ?? undefined}
            sourceTruncated={isTruncated}
            maxHeight={maxHeight}
            onDownloadFull={onDownload}
          />
        );
      case 'markdown':
        return (
          <div
            data-testid="rich-preview-markdown"
            style={{
              maxHeight,
              overflow: 'auto',
              padding: '12px 16px',
              borderRadius: 8,
              border: `1px solid ${token.colorBorderSecondary}`,
              background: token.colorBgContainer,
            }}
          >
            <MarkdownView source={textContent} disableCollapse />
          </div>
        );
      default:
        return <PlainTextViewer content={textContent} maxHeight={maxHeight} />;
    }
  };

  // CSV/TSV 在组件内部已渲染针对性的表格截断提示，避免重复弹窗双提示
  const showOuterTruncationAlert =
    isTruncated && format !== 'csv' && format !== 'tsv' && format !== 'binary' && format !== 'image';

  return (
    <div
      data-testid="artifact-rich-viewer"
      data-artifact-format={format}
      style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
    >
      {!hideHeader && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <Space size={6} wrap>
            <Tag color={FORMAT_TAG_COLOR[format]} style={{ marginInlineEnd: 0 }}>
              {rt(FORMAT_I18N_KEY[format])}
            </Tag>
            {mimeType ? (
              <Text type="secondary" style={{ fontSize: 12, fontFamily: FONT_STACKS.mono }}>
                {mimeType}
              </Text>
            ) : null}
            {typeof size === 'number' ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                {formatArtifactSize(size)}
              </Text>
            ) : null}
          </Space>

          <Space size={6} wrap>
            {canToggleRaw ? (
              <Segmented
                size="small"
                value={viewMode}
                onChange={(val) => setViewMode(val as 'rich' | 'raw')}
                options={[
                  {
                    label: (
                      <Space size={4}>
                        <EyeOutlined />
                        <span>{rt('richPreview.viewRich')}</span>
                      </Space>
                    ),
                    value: 'rich',
                  },
                  {
                    label: (
                      <Space size={4}>
                        <CodeOutlined />
                        <span>{rt('richPreview.viewRaw')}</span>
                      </Space>
                    ),
                    value: 'raw',
                  },
                ]}
              />
            ) : null}
            {onDownload && format !== 'binary' ? (
              <Button
                size="small"
                icon={<DownloadOutlined />}
                loading={downloading}
                onClick={() => void onDownload()}
              >
                {t('artifacts.download')}
              </Button>
            ) : null}
          </Space>
        </div>
      )}

      {showOuterTruncationAlert && (
        <Alert
          type="warning"
          showIcon
          data-testid="rich-preview-truncated-alert"
          title={rt('richPreview.truncatedNotice')}
        />
      )}

      {renderContent()}
    </div>
  );
}
