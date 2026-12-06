/**
 * 下载路径文件名净化反证测试（owner-download-filename 切片）。
 *
 * 背景：admin-api 的 executor-package 上传把 file.originalname 原样落库，
 * 后端已在 QA10 中把该字段明确标为 user-controlled，并只在写
 * Content-Disposition 头时净化；但 objectURL 下载路径下浏览器**不读**该头，
 * 前端直接把该值写进 a.download 就会把路径分隔符 / C0 控制字符带到用户
 * 的保存文件名上（task-detail 导出路径已有 sanitizeExportFilename 先例）。
 *
 * 本文件对两条接收「后端返回文件名」的下载路径钉死：
 *   ① a.download 写入前经过净化（无 / \ 与 C0/C1 控制字符、无前导点）；
 *   ② objectURL 创建与 revoke 配对（资源不泄漏）；
 *   ③ 反证：正常文件名原样保留，净化不改变合法下载体验。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { client } from '../api/client';
import { artifactsApi } from '../api/artifacts';
import { executorPackagesApi } from '../api/executor-packages';

// 用动态字符码构造，避免测试夹具里的控制字符正则触发 no-control-regex / no-useless-escape lint。
const C0_RANGE = `${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}`;
const DANGEROUS_FILENAME_CHARS = new RegExp(`[/\\\\${String.fromCharCode(13)}${String.fromCharCode(10)}${C0_RANGE}]`);

vi.mock('../api/client', () => ({
  client: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
const mockedClient = vi.mocked(client, true);

describe('下载路径 a.download 文件名净化', () => {
  let origCreate: unknown;
  let origRevoke: unknown;
  let revokeSpy: ReturnType<typeof vi.fn>;
  let names: string[];
  let createElSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    origCreate = (URL as unknown as Record<string, unknown>).createObjectURL;
    origRevoke = (URL as unknown as Record<string, unknown>).revokeObjectURL;
    (URL as unknown as Record<string, unknown>).createObjectURL = vi.fn(() => 'blob:mock-download');
    revokeSpy = vi.fn();
    (URL as unknown as Record<string, unknown>).revokeObjectURL = revokeSpy;
    mockedClient.get.mockReset();
    mockedClient.get.mockResolvedValue(new Blob(['x'], { type: 'application/octet-stream' }) as never);

    names = [];
    const origCreateElement = document.createElement.bind(document);
    createElSpy = vi
      .spyOn(document, 'createElement')
      .mockImplementation(((tag: string) => {
        const el = origCreateElement(tag);
        if (tag === 'a') {
          // 在 click 时读走 download 属性（此时 api 层已赋值）
          (el as HTMLAnchorElement).click = () => {
            names.push((el as HTMLAnchorElement).download);
          };
        }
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

  it('产物名含 ../../ 与 CRLF 时被净化，且 blob URL 被释放', async () => {
    await artifactsApi.downloadArtifact('exec-1', '../../etc/passwd\r\nX-Evil: 1');

    expect(names).toHaveLength(1);
    const name = names[0]!;
    // 路径分隔符与 C0 控制字符必须消失
    expect(name).not.toMatch(DANGEROUS_FILENAME_CHARS);
    // 前导点不能保留（避免隐藏文件 / 特殊路径语义）
    expect(name).not.toMatch(/^\.+/);
    // 资源：create 出来的 blob URL 必须被 revoke
    expect(revokeSpy).toHaveBeenCalledWith('blob:mock-download');
  });

  it('user-controlled originalFilename 被净化后写入 a.download', async () => {
    await executorPackagesApi.download('pkg-1', '..\\..\\evil\r\n.exe');

    expect(names).toHaveLength(1);
    const name = names[0]!;
    expect(name).not.toMatch(DANGEROUS_FILENAME_CHARS);
    expect(name).not.toMatch(/^\.+/);
    expect(revokeSpy).toHaveBeenCalledWith('blob:mock-download');
  });

  it('反证：安全文件名保持原样（净化不改变合法下载文件名）', async () => {
    await artifactsApi.downloadArtifact('exec-1', 'report-2026.csv');
    await executorPackagesApi.download('pkg-1', 'executor-v1.0.0.zip');

    expect(names).toEqual(['report-2026.csv', 'executor-v1.0.0.zip']);
    expect(revokeSpy).toHaveBeenCalledTimes(2);
  });
});
