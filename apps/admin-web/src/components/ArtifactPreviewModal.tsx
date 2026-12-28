/**
 * 产物预览弹窗：文本走有界 JSON 预览端点（默认 64 KiB），图片在安全上限（5 MiB）内
 * 经 `fetchBlob` 生成受控 objectURL 渲染内联 `<img>` 并在切换/关闭/卸载时 revoke；
 * 超限图片与二进制只展示元数据 + 安全下载入口。支持 `←/→` 键盘切换与一键复制反馈。
 */
import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Modal, Space, Spin, Tooltip, Typography, theme } from 'antd';
import {
  CheckOutlined,
  CopyOutlined,
  DownloadOutlined,
  LeftOutlined,
  RightOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  artifactsApi,
  type ArtifactPreview,
  type ArtifactRow,
} from '../api/artifacts';
import { isEditableTarget } from '../hooks/useGlobalHotkeys';
import { copyText } from '../utils/clipboard';
import { getErrMsg, showApiError } from '../utils/error';
import { message } from '../utils/toast';
import { formatArtifactSize } from '../utils/artifactSize';
import { isPreviewTruncated, previewContent } from './artifact-preview/previewHelpers';

const { Text, Paragraph } = Typography;

/** 内联图片预览上限（5 MiB）：防止超大图片把整文件字节拖进浏览器内存。 */
const MAX_INLINE_IMAGE_BYTES = 5 * 1024 * 1024;
const COPY_FEEDBACK_MS = 1800;

interface ArtifactPreviewModalProps {
  row: ArtifactRow | null;
  onClose: () => void;
  onPrev?: () => void;
  onNext?: () => void;
}

type PreviewState =
  | { status: 'loading' }
  | { status: 'ready'; preview: ArtifactPreview }
  | { status: 'error'; message: string };

type ImageBlobState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; url: string }
  | { status: 'fallback' };

/** 有界内联图片预览 hook：仅对 ≤ 5 MiB 的图片产物拉取 blob，切换/关闭/卸载严格 revokeObjectURL。 */
function useArtifactImageBlob(
  row: ArtifactRow | null,
  previewKind: ArtifactPreview['kind'] | null,
  previewSize: number,
): ImageBlobState {
  const [imageState, setImageState] = useState<ImageBlobState>({ status: 'idle' });

  useEffect(() => {
    if (!row || previewKind !== 'image') {
      setImageState({ status: 'idle' });
      return;
    }
    if (previewSize > MAX_INLINE_IMAGE_BYTES || typeof artifactsApi.fetchBlob !== 'function') {
      setImageState({ status: 'fallback' });
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    const controller = new AbortController();
    setImageState({ status: 'loading' });

    artifactsApi
      .fetchBlob(row.executionId, row.name, controller.signal)
      .then((blob) => {
        if (cancelled || controller.signal.aborted) return;
        if (!(blob instanceof Blob)) {
          setImageState({ status: 'fallback' });
          return;
        }
        objectUrl = URL.createObjectURL(blob);
        setImageState({ status: 'ready', url: objectUrl });
      })
      .catch(() => {
        if (cancelled || controller.signal.aborted) return;
        setImageState({ status: 'fallback' });
      });

    return () => {
      cancelled = true;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [row, previewKind, previewSize]);

  return imageState;
}

/** 键盘 `← / →` 翻页 hook（仅在弹窗开启且焦点不在可编辑控件内时生效）。 */
function usePreviewArrowNav(active: boolean, onPrev?: () => void, onNext?: () => void): void {
  useEffect(() => {
    if (!active || (!onPrev && !onNext)) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) {
        return;
      }
      if (isEditableTarget(e.target)) return;
      if (e.key === 'ArrowLeft' && onPrev) {
        e.preventDefault();
        onPrev();
      } else if (e.key === 'ArrowRight' && onNext) {
        e.preventDefault();
        onNext();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, onPrev, onNext]);
}

function ArtifactImageView({
  imageState,
  preview,
  name,
  t,
  bg,
  border,
}: {
  imageState: ImageBlobState;
  preview: ArtifactPreview;
  name: string;
  t: ReturnType<typeof useTranslation>['t'];
  bg: string;
  border: string;
}) {
  if (imageState.status === 'loading') {
    return <div style={{ textAlign: 'center', padding: 40 }}><Spin /></div>;
  }
  if (imageState.status === 'ready') {
    return (
      <div
        style={{
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          padding: 12,
          background: bg,
          border: `1px solid ${border}`,
          borderRadius: 8,
        }}
      >
        <img
          src={imageState.url}
          alt={name}
          data-testid="artifact-preview-image"
          style={{ maxWidth: '100%', maxHeight: '50vh', objectFit: 'contain', borderRadius: 4, display: 'block' }}
        />
      </div>
    );
  }
  return (
    <Alert
      type="info"
      showIcon
      title={t('artifactLibrary.preview.unsupportedTitle')}
      description={`${t('artifactLibrary.preview.imageDesc')} ${formatArtifactSize(preview.size)}`}
    />
  );
}

export default function ArtifactPreviewModal({
  row,
  onClose,
  onPrev,
  onNext,
}: ArtifactPreviewModalProps) {
  const { t, i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const { token } = theme.useToken();
  const [state, setState] = useState<PreviewState>({ status: 'loading' });
  // 按行 id 跟踪下载中状态：关闭旧行再打开新行时不会残留上一行的 loading 态。
  const [downloadingRowId, setDownloadingRowId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<'content' | 'sha256' | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const [retryKey, setRetryKey] = useState(0);

  const clearCopyTimer = () => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  };

  useEffect(() => () => clearCopyTimer(), []);

  useEffect(() => {
    setCopiedKey(null);
    clearCopyTimer();
    if (!row) {
      abortRef.current?.abort();
      setRetryKey(0);
      return;
    }
    let cancelled = false;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setState({ status: 'loading' });

    artifactsApi
      .previewArtifact(row.executionId, row.name, undefined, controller.signal)
      .then((preview) => {
        if (cancelled) return;
        setState({ status: 'ready', preview });
      })
      .catch((err: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        setState({
          status: 'error',
          message: getErrMsg(err, t('artifactLibrary.preview.loadFailed')),
        });
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [row, t, retryKey]);

  const previewKind = state.status === 'ready' ? state.preview.kind : null;
  const previewSize = state.status === 'ready' ? state.preview.size : 0;
  const imageState = useArtifactImageBlob(row, previewKind, previewSize);
  usePreviewArrowNav(row != null, onPrev, onNext);

  const downloading = row != null && downloadingRowId === row.id;

  const handleDownload = async () => {
    if (!row || downloading) return;
    const targetId = row.id;
    setDownloadingRowId(targetId);
    try {
      await artifactsApi.downloadArtifact(row.executionId, row.name);
      message.success(t('artifactLibrary.preview.downloadOk'));
    } catch (err: unknown) {
      showApiError(err, t('artifacts.downloadFail'));
    } finally {
      setDownloadingRowId((curr) => (curr === targetId ? null : curr));
    }
  };

  const handleCopy = async (kind: 'content' | 'sha256', value: string) => {
    const ok = await copyText(value);
    if (!ok) {
      message.error(t('common.copyFailed'));
      return;
    }
    setCopiedKey(kind);
    clearCopyTimer();
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedKey((curr) => (curr === kind ? null : curr));
      copyTimerRef.current = null;
    }, COPY_FEEDBACK_MS);
  };

  const renderBody = () => {
    if (state.status === 'loading') {
      return <div style={{ textAlign: 'center', padding: 40 }}><Spin /></div>;
    }
    if (state.status === 'error') {
      const title = t('artifactLibrary.preview.loadFailed');
      return (
        <Alert
          type="error"
          showIcon
          title={title}
          description={state.message === title ? undefined : state.message}
          action={
            <Button size="small" onClick={() => setRetryKey((k) => k + 1)}>
              {t('stateError.retry')}
            </Button>
          }
        />
      );
    }

    const preview = state.preview;
    const textBody = preview.kind === 'text' ? previewContent(preview) : '';
    return (
      <div>
        {preview.kind === 'image' ? (
          <ArtifactImageView
            imageState={imageState}
            preview={preview}
            name={row?.name ?? ''}
            t={t}
            bg={token.colorFillTertiary}
            border={token.colorBorderSecondary}
          />
        ) : preview.kind === 'text' ? (
          <>
            {isPreviewTruncated(preview) && (
              <Alert
                type="warning"
                showIcon
                title={t('artifactLibrary.preview.truncatedTitle')}
                style={{ marginBottom: 8 }}
              />
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 6 }}>
              <Button
                size="small"
                type="text"
                data-testid="artifact-preview-copy-content"
                icon={copiedKey === 'content' ? <CheckOutlined aria-hidden /> : <CopyOutlined aria-hidden />}
                onClick={() => void handleCopy('content', textBody)}
              >
                {copiedKey === 'content'
                  ? (isEn ? 'Copied' : '已复制')
                  : (isEn ? 'Copy content' : '复制内容')}
              </Button>
            </div>
            <pre
              style={{
                maxHeight: '50vh',
                overflow: 'auto',
                margin: 0,
                padding: 12,
                background: token.colorFillTertiary,
                border: `1px solid ${token.colorBorderSecondary}`,
                borderRadius: 8,
                fontSize: 12,
                fontFamily: 'var(--font-mono)',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
              }}
            >
              {textBody}
            </pre>
          </>
        ) : (
          <Alert
            type="info"
            showIcon
            title={t('artifactLibrary.preview.unsupportedTitle')}
            description={`${t('artifactLibrary.preview.unsupportedDesc')} ${formatArtifactSize(preview.size)}`}
          />
        )}
        <Paragraph type="secondary" style={{ marginTop: 12, fontSize: 12, marginBottom: 0 }}>
          {t('artifactLibrary.preview.meta', {
            mimeType: preview.mimeType,
            size: formatArtifactSize(preview.size),
          })}
        </Paragraph>
      </div>
    );
  };

  const hasNav = Boolean(onPrev || onNext);
  const prevTip = isEn ? 'Previous (←)' : '上一个 (←)';
  const nextTip = isEn ? 'Next (→)' : '下一个 (→)';

  return (
    <Modal
      open={row != null}
      onCancel={onClose}
      title={row?.name ?? t('artifactLibrary.preview.title')}
      width={720}
      footer={[
        <Button
          key="download"
          icon={<DownloadOutlined />}
          loading={downloading}
          disabled={state.status === 'error'}
          onClick={() => void handleDownload()}
        >
          {t('artifacts.download')}
        </Button>,
      ]}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
        {row ? (
          <Text type="secondary" style={{ fontSize: 12, wordBreak: 'break-all' }}>{row.executionId}</Text>
        ) : (
          <span />
        )}
        {hasNav && (
          <Space size={4}>
            <Tooltip title={prevTip}>
              <Button size="small" data-testid="artifact-preview-prev" icon={<LeftOutlined aria-hidden />} aria-label={prevTip} disabled={!onPrev} onClick={onPrev} />
            </Tooltip>
            <Tooltip title={nextTip}>
              <Button size="small" data-testid="artifact-preview-next" icon={<RightOutlined aria-hidden />} aria-label={nextTip} disabled={!onNext} onClick={onNext} />
            </Tooltip>
          </Space>
        )}
      </div>
      {renderBody()}
      {row && state.status === 'ready' && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          <Paragraph type="secondary" style={{ fontSize: 12, margin: 0, wordBreak: 'break-all' }}>
            {t('artifactLibrary.preview.sha256')}: {row.sha256}
          </Paragraph>
          <Button
            size="small"
            type="text"
            data-testid="artifact-preview-copy-sha256"
            icon={copiedKey === 'sha256' ? <CheckOutlined aria-hidden /> : <CopyOutlined aria-hidden />}
            onClick={() => void handleCopy('sha256', row.sha256)}
          >
            {copiedKey === 'sha256'
              ? (isEn ? 'Copied' : '已复制')
              : (isEn ? 'Copy SHA-256' : '复制 SHA-256')}
          </Button>
        </div>
      )}
    </Modal>
  );
}
