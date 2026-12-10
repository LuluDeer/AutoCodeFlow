/**
 * 产物预览截断口径回归（P3）：后端 `size` 是磁盘**字节数**，`content` 是解码后的
 * JS 字符串。旧实现用 `size > content.length` 比较，把 UTF-16 码元数当字节数——
 * 中文 2 字（6 字节 / length=2）、emoji 1 个（4 字节 / length=2）都会被误报
 * 「预览内容已被截断」。本文件钉住：完整中文/emoji 不误报、真正截断仍报。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { isPreviewTruncated } from '../components/artifact-preview/previewHelpers';
import ArtifactPreviewModal from '../components/ArtifactPreviewModal';
import { artifactsApi, type ArtifactRow } from '../api/artifacts';
import '../i18n';

vi.mock('../api/artifacts', () => ({
  artifactsApi: {
    previewArtifact: vi.fn(),
    downloadArtifact: vi.fn(),
  },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const ROW: ArtifactRow = {
  id: 'row-1',
  executionId: 'exec-1234567890abcdef',
  taskId: 't-1',
  applicationId: 'app-1',
  name: 'report.txt',
  size: 0,
  sha256: 'a'.repeat(64),
  createdAt: '2026-11-15T10:00:00.000Z',
};

function mockPreview(preview: {
  content: string | null;
  size: number;
  truncated: boolean;
  kind?: 'text' | 'image' | 'binary';
}) {
  vi.mocked(artifactsApi.previewArtifact).mockResolvedValue({
    name: ROW.name,
    mimeType: 'text/plain; charset=utf-8',
    kind: 'text',
    ...preview,
  } as never);
}

beforeEach(() => {
  vi.mocked(artifactsApi.previewArtifact).mockReset();
  vi.mocked(artifactsApi.downloadArtifact).mockReset();
});

afterEach(cleanup);

describe('isPreviewTruncated 按 UTF-8 字节数比较', () => {
  it('中文完整文本（6 字节 / length=2）不误报截断', () => {
    expect(isPreviewTruncated({ truncated: false, size: 6, content: '中文' })).toBe(false);
  });

  it('emoji 完整文本（4 字节 / length=2 代理对）不误报截断', () => {
    expect(isPreviewTruncated({ truncated: false, size: 4, content: '😀' })).toBe(false);
  });

  it('真正截断仍报：size 100 远大于已返回的 6 字节', () => {
    expect(isPreviewTruncated({ truncated: false, size: 100, content: '中文' })).toBe(true);
  });

  it('后端 truncated 字段优先（即使字节数恰好相等）', () => {
    expect(isPreviewTruncated({ truncated: true, size: 6, content: '中文' })).toBe(true);
  });

  it('content 缺席时按 size 判（非文本预览的既有语义）', () => {
    expect(isPreviewTruncated({ truncated: false, size: 1, content: null })).toBe(true);
    expect(isPreviewTruncated({ truncated: false, size: 0, content: null })).toBe(false);
  });
});

describe('ArtifactPreviewModal 截断提示', () => {
  it('中文完整文本不显示「已截断」提示', async () => {
    // 反证口径（修复前必红）：size=6 > content.length=2 ⇒ 旧实现误报截断。
    mockPreview({ content: '中文', size: 6, truncated: false });
    render(<ArtifactPreviewModal row={ROW} onClose={() => {}} />);

    expect(await screen.findByText('中文')).toBeTruthy();
    expect(screen.queryByText('预览内容已被截断')).toBeNull();
  });

  it('emoji 完整文本不显示「已截断」提示', async () => {
    // 反证口径（修复前必红）：size=4 > content.length=2（代理对）⇒ 旧实现误报。
    mockPreview({ content: '😀', size: 4, truncated: false });
    render(<ArtifactPreviewModal row={ROW} onClose={() => {}} />);

    expect(await screen.findByText('😀')).toBeTruthy();
    expect(screen.queryByText('预览内容已被截断')).toBeNull();
  });

  it('真正截断仍显示「已截断」提示', async () => {
    mockPreview({ content: '中文', size: 100, truncated: false });
    render(<ArtifactPreviewModal row={ROW} onClose={() => {}} />);

    expect(await screen.findByText('预览内容已被截断')).toBeTruthy();
  });

  it('后端 truncated=true 时即使 content 字节数等于 size 也提示', async () => {
    mockPreview({ content: '中文', size: 6, truncated: true });
    render(<ArtifactPreviewModal row={ROW} onClose={() => {}} />);

    expect(await screen.findByText('预览内容已被截断')).toBeTruthy();
  });
});
