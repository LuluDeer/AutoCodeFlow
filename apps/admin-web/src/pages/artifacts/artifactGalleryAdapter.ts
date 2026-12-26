/**
 * 执行产物索引行（ArtifactRow）与 ArtifactGalleryGrid 之间的纯适配层：
 * - 数据映射：补齐任务名、应用名与来源类型；
 * - 富预览加载（onLoadPreview）：光栅图走 fetchBlob + AbortSignal 绑定 objectURL 回收，
 *   文本/结构化产物走有界 previewArtifact（默认 64 KiB），并在后端返回 image 且无文本时兜底拉取 blob；
 * - 下载（onDownload）：直接复用 artifactsApi.downloadArtifact（底层自带并发去重），
 *   由画廊统一承接 loading、成功提示与错误 toast，避免双弹窗。
 */
import { artifactsApi, type ArtifactRow } from '../../api/artifacts';
import type {
  ArtifactGalleryItem,
  ArtifactGalleryPreviewData,
} from '../../components/artifacts/ArtifactGalleryGrid';
import { artifactExtension } from '../../utils/artifactLibrary';

const RASTER_IMAGE_EXTS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'ico',
  'avif',
]);

function isRasterImageArtifact(item: ArtifactGalleryItem): boolean {
  const ext = artifactExtension(item.name);
  const mime = (item.mimeType ?? '').split(';')[0].trim().toLowerCase();
  if (ext === 'svg' || mime === 'image/svg+xml') return false;
  return RASTER_IMAGE_EXTS.has(ext) || mime.startsWith('image/') || item.kind === 'image';
}

function createSignalBoundObjectUrl(blob: Blob, signal: AbortSignal): string | null {
  if (signal.aborted || typeof URL.createObjectURL !== 'function') return null;
  const objectUrl = URL.createObjectURL(blob);
  const revoke = () => {
    if (typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(objectUrl);
    }
  };
  if (signal.aborted) {
    revoke();
    return null;
  }
  signal.addEventListener('abort', revoke, { once: true });
  return objectUrl;
}

export function mapArtifactRowToGalleryItem(
  row: ArtifactRow,
  taskMap: Record<string, string>,
  appMap: Record<string, string>,
): ArtifactGalleryItem {
  return {
    id: row.id,
    name: row.name,
    size: row.size,
    createdAt: row.createdAt,
    sourceType: 'execution',
    sourceLabel: taskMap[row.taskId] ?? row.taskId,
    sourceSubLabel: row.applicationId ? appMap[row.applicationId] ?? row.applicationId : null,
    executionId: row.executionId,
    taskId: row.taskId,
    applicationId: row.applicationId ?? null,
    sha256: row.sha256,
  };
}

export async function loadExecutionArtifactPreview(
  item: ArtifactGalleryItem,
  signal: AbortSignal,
): Promise<ArtifactGalleryPreviewData> {
  if (!item.executionId) {
    throw new Error('Missing execution context for artifact preview');
  }

  if (isRasterImageArtifact(item)) {
    const blob = await artifactsApi.fetchBlob(item.executionId, item.name, signal);
    const imageUrl = createSignalBoundObjectUrl(blob, signal);
    return {
      name: item.name,
      mimeType: blob.type || item.mimeType || 'image/*',
      kind: 'image',
      content: null,
      imageUrl,
      size: blob.size || item.size,
      truncated: false,
    };
  }

  const res = await artifactsApi.previewArtifact(
    item.executionId,
    item.name,
    undefined,
    signal,
  );
  let imageUrl: string | null = null;
  if (res.kind === 'image' && !res.content && !signal.aborted) {
    try {
      const blob = await artifactsApi.fetchBlob(item.executionId, item.name, signal);
      imageUrl = createSignalBoundObjectUrl(blob, signal);
    } catch {
      imageUrl = null;
    }
  }

  return {
    name: res.name,
    mimeType: res.mimeType,
    kind: res.kind,
    content: res.content,
    imageUrl,
    size: res.size,
    truncated: res.truncated,
  };
}

export async function downloadExecutionArtifact(item: ArtifactGalleryItem): Promise<void> {
  if (!item.executionId) {
    throw new Error('Missing execution context for artifact download');
  }
  await artifactsApi.downloadArtifact(item.executionId, item.name);
}
