/**
 * P1-3「产物库」纯函数回归：扩展名判定 / 预览分级 / 来源执行深链。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  artifactExtension,
  isPreviewableImage,
  isPreviewableText,
  previewKind,
  executionDeepLink,
} from '../utils/artifactLibrary';
import { client } from '../api/client';
import { artifactsApi } from '../api/artifacts';

vi.mock('../api/client', () => ({
  client: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

describe('artifactExtension', () => {
  it('取小写扩展名，无点返回空串', () => {
    expect(artifactExtension('report.CSV')).toBe('csv');
    expect(artifactExtension('screenshot.PNG')).toBe('png');
    expect(artifactExtension('README')).toBe('');
    expect(artifactExtension('archive.tar.gz')).toBe('gz');
    expect(artifactExtension('.gitignore')).toBe('');
  });
});

describe('previewKind 分级', () => {
  it('图片 → image', () => {
    expect(previewKind('a.png')).toBe('image');
    expect(previewKind('b.JPG')).toBe('image');
    expect(isPreviewableImage('c.webp')).toBe(true);
  });

  it('文本类 → text', () => {
    expect(previewKind('run.log')).toBe('text');
    expect(previewKind('data.json')).toBe('text');
    expect(isPreviewableText('notes.md')).toBe(true);
  });

  it('二进制/压缩包/未知后缀 → none', () => {
    expect(previewKind('model.zip')).toBe('none');
    expect(previewKind('build.exe')).toBe('none');
    expect(previewKind('noext')).toBe('none');
  });
});

describe('executionDeepLink', () => {
  it('拼任务 → 执行详情深链', () => {
    expect(
      executionDeepLink({ taskId: 't-1', executionId: 'exec-9' }),
    ).toBe('/tasks/t-1/executions/exec-9');
  });
});

// ─── 下载在途闸门：所有入口共享（页面按钮 / 预览 Modal / ArtifactsList）──────
describe('artifactsApi.downloadArtifact 并发去重', () => {
  let origCreate: unknown;
  let origRevoke: unknown;
  let createSpy: ReturnType<typeof vi.fn>;
  let revokeSpy: ReturnType<typeof vi.fn>;
  let createElSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.mocked(client.get).mockReset();
    origCreate = (URL as unknown as Record<string, unknown>).createObjectURL;
    origRevoke = (URL as unknown as Record<string, unknown>).revokeObjectURL;
    createSpy = vi.fn(() => 'blob:mock-download');
    revokeSpy = vi.fn();
    (URL as unknown as Record<string, unknown>).createObjectURL = createSpy;
    (URL as unknown as Record<string, unknown>).revokeObjectURL = revokeSpy;
    const origCreateElement = document.createElement.bind(document);
    createElSpy = vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      const el = origCreateElement(tag);
      if (tag === 'a') (el as HTMLAnchorElement).click = () => {};
      return el;
    }) as typeof document.createElement);
  });

  afterEach(() => {
    createElSpy.mockRestore();
    if (origCreate === undefined) delete (URL as unknown as Record<string, unknown>).createObjectURL;
    else (URL as unknown as Record<string, unknown>).createObjectURL = origCreate;
    if (origRevoke === undefined) delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
    else (URL as unknown as Record<string, unknown>).revokeObjectURL = origRevoke;
  });

  it('同一 execId+name 两次并发只发一次 GET、只落一次文件（共享 Promise）', async () => {
    // 反证口径（修复前必红）：旧 downloadArtifact 是裸 async，每次调用都立即
    // client.get；预览 Modal 与行内下载各点一次 = 两次 GET + 两次 a.click。
    let releaseBlob!: (blob: Blob) => void;
    vi.mocked(client.get).mockReturnValueOnce(
      new Promise<Blob>((resolve) => { releaseBlob = resolve; }) as never,
    );

    const first = artifactsApi.downloadArtifact('exec-1', 'report.csv');
    const second = artifactsApi.downloadArtifact('exec-1', 'report.csv');

    expect(second).toBe(first);
    expect(client.get).toHaveBeenCalledTimes(1);
    expect(client.get).toHaveBeenCalledWith(
      '/tasks/executions/exec-1/artifacts/report.csv',
      { responseType: 'blob' },
    );

    releaseBlob(new Blob(['x']));
    await Promise.all([first, second]);
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(revokeSpy).toHaveBeenCalledTimes(1);
  });

  it('反证：不同产物/不同执行不共享闸门，仍各自下载', async () => {
    vi.mocked(client.get)
      .mockResolvedValueOnce(new Blob(['a']) as never)
      .mockResolvedValueOnce(new Blob(['b']) as never);

    await Promise.all([
      artifactsApi.downloadArtifact('exec-1', 'a.csv'),
      artifactsApi.downloadArtifact('exec-1', 'b.csv'),
    ]);

    expect(client.get).toHaveBeenCalledTimes(2);
    expect(createSpy).toHaveBeenCalledTimes(2);
  });
});
