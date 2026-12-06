/**
 * MEDIA-ERR-01 反证：媒体查看走 `responseType:'blob'`，错误体是 Blob——client 响应
 * 拦截器拿不到 JSON 的 errorCode/message，旧实现只剩泛化「查看失败」，无法区分
 * 404 / 403 / 网络故障，排障困难。
 *
 * 本文件钉住 blob 错误路径的证据链：
 *   ① blob 错误体（含 errorCode）→ viewMedia reject 出带 errorCode 的同形对象；
 *   ② 该对象经 getErrMsg 取到**本地化文案**（err.SOP_MEDIA_NOT_FOUND 字典已有）；
 *   ③ buildErrorCopyText 保留 `[errorCode]` 机器标识（排障 grep 用）；
 *   ④ 非 blob（网络错误）/ 非 JSON blob 原样抛出，不吞错、不伪造结构；
 *   ⑤ 未过拦截器的 axios 原始错误（err.response.data 为 Blob）同样能解析。
 *
 * 反证基线：去掉 viewMedia 里的 parseSopMediaApiError 分支 ⇒ ①②⑤ 必红。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import '../i18n';
import { client } from '../api/client';
import { sopsApi } from '../api/sops';
import { getErrMsg, buildErrorCopyText } from '../utils/error';

vi.mock('../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

const blobOf = (body: unknown): Blob =>
  new Blob([JSON.stringify(body)], { type: 'application/json' });

const ERROR_CODE = 'SOP_MEDIA_NOT_FOUND';
const RAW_MESSAGE = 'Media m-missing not found';

beforeEach(() => {
  vi.mocked(client.get).mockReset();
});

describe('MEDIA-ERR-01 — blob 错误体解析', () => {
  it('【核心】blob 错误体含 errorCode ⇒ reject 出带 errorCode 的对象；本地化文案 + [errorCode] 标记都在', async () => {
    vi.mocked(client.get).mockRejectedValueOnce(
      blobOf({ errorCode: ERROR_CODE, message: RAW_MESSAGE, params: { id: 'm-missing' } }),
    );

    let caught: unknown;
    try {
      await sopsApi.viewMedia('m-missing');
    } catch (err: unknown) {
      caught = err;
    }

    // ① errorCode 被正确解析（不是泛化「查看失败」，也不是 Blob 本身）
    expect(caught).toBeTruthy();
    expect(caught).toMatchObject({
      errorCode: ERROR_CODE,
      message: RAW_MESSAGE,
      params: { id: 'm-missing' },
    });

    // ② getErrMsg 走 err.<CODE> 字典 → 当前语言（zh）的本地化文案
    const localized = getErrMsg(caught);
    expect(localized).toContain('媒体 m-missing 不存在');

    // ③ 复制文本带机器标识（排障 grep 用），且服务端原文仍在
    const copied = buildErrorCopyText(
      localized,
      (caught as { message?: string }).message,
      ERROR_CODE,
    );
    expect(copied).toContain(`[${ERROR_CODE}] ${RAW_MESSAGE}`);
    expect(copied).toContain('媒体 m-missing 不存在');
  });

  it('【兼容】未过拦截器的 axios 原始错误（response.data 为 Blob + __status）同样解析出 errorCode', async () => {
    const rawErr = {
      response: { data: blobOf({ errorCode: ERROR_CODE, message: RAW_MESSAGE, params: { id: 'm-missing' } }) },
      __status: 404,
    };
    vi.mocked(client.get).mockRejectedValueOnce(rawErr);

    let caught: unknown;
    try {
      await sopsApi.viewMedia('m-missing');
    } catch (err: unknown) {
      caught = err;
    }

    expect(caught).toMatchObject({ errorCode: ERROR_CODE, __status: 404 });
    expect(getErrMsg(caught)).toContain('媒体 m-missing 不存在');
  });

  it('【不吞错】网络错误（无 Blob）原样抛出', async () => {
    const netErr = new Error('Network Error');
    vi.mocked(client.get).mockRejectedValueOnce(netErr);

    await expect(sopsApi.viewMedia('m-1')).rejects.toBe(netErr);
  });

  it('【不伪造】blob 不是 JSON（网关 HTML 错误页）时原样抛出', async () => {
    const htmlBlob = new Blob(['<html><body>502 Bad Gateway</body></html>'], {
      type: 'text/html',
    });
    vi.mocked(client.get).mockRejectedValueOnce(htmlBlob);

    await expect(sopsApi.viewMedia('m-1')).rejects.toBe(htmlBlob);
  });
});

/**
 * BLOB-LIFECYCLE 反证：viewMedia 的 objectURL 生命周期。
 *
 * 旧实现 `window.open(url, '_blank', 'noopener')` + `setTimeout(revoke, 60_000)`
 * 有两个可证伪的缺陷：
 *   ① noopener 让 window.open **恒返回 null**（MDN），弹窗被拦截时既无法检测、
 *      也不会立即释放 URL，用户点了没反应还要等 60s 才回收；
 *   ② 没有把失败交给调用方既有 showApiError 的本地化兜底。
 * 修复后应：拦截即同步 revoke + reject 哨兵（getErrMsg 回落既有 locale key）；
 * 打开成功则保留隔离（opener=null）并在 60s 后释放。
 *
 * 反证基线：恢复 window.open 的 noopener 特性串或删掉 `if (!opened)` 分支 ⇒
 * 下面两例必红。
 */
describe('viewMedia — 弹窗拦截兜底与 blob URL 释放', () => {
  const FALLBACK = '查看媒体失败（测试兜底文案）';
  const ORIGINAL_CREATE = URL.createObjectURL;
  const ORIGINAL_REVOKE = URL.revokeObjectURL;
  const ORIGINAL_OPEN = window.open;

  let revokeSpy: ReturnType<typeof vi.fn>;
  let openSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(client.get).mockReset();
    revokeSpy = vi.fn();
    openSpy = vi.fn();
    (URL as unknown as Record<string, unknown>).createObjectURL = vi.fn(() => 'blob:mock-media');
    (URL as unknown as Record<string, unknown>).revokeObjectURL = revokeSpy;
    window.open = openSpy as unknown as typeof window.open;
  });

  afterEach(() => {
    vi.useRealTimers();
    // 恢复浏览器/jsdom 原生 API，避免污染同文件其它用例。
    (URL as unknown as Record<string, unknown>).createObjectURL = ORIGINAL_CREATE;
    (URL as unknown as Record<string, unknown>).revokeObjectURL = ORIGINAL_REVOKE;
    window.open = ORIGINAL_OPEN;
  });

  it('【弹窗拦截】立即 revoke objectURL、不挂 60s 定时器，并抛可本地化兜底的哨兵', async () => {
    openSpy.mockReturnValue(null);
    vi.mocked(client.get).mockResolvedValueOnce(new Blob(['png'], { type: 'image/png' }));

    let caught: unknown;
    try {
      await sopsApi.viewMedia('m-blocked');
    } catch (err: unknown) {
      caught = err;
    }

    // ① 拦截被识别：不传 noopener 特性串（MDN：noopener 恒返回 null，无法检测）。
    expect(openSpy).toHaveBeenCalledExactlyOnceWith('blob:mock-media', '_blank');
    // ② 立即释放，且没有挂 60s 定时器（快进 61s 仍只有这一次）。
    expect(revokeSpy).toHaveBeenCalledExactlyOnceWith('blob:mock-media');
    vi.advanceTimersByTime(61_000);
    expect(revokeSpy).toHaveBeenCalledTimes(1);
    // ③ 哨兵无 message/errorCode ⇒ showApiError(err, fallback) 走 getErrMsg 的
    //    fallback 分支（页面两个调用方都传了 t('sops.mediaViewFailed')）。
    expect(caught).toMatchObject({ popupBlocked: true });
    expect(getErrMsg(caught, FALLBACK)).toBe(FALLBACK);
  });

  it('【打开成功】断开 opener 保留隔离，60s 后释放 blob URL', async () => {
    const fakeWin = { opener: window } as unknown as Window;
    openSpy.mockReturnValue(fakeWin);
    vi.mocked(client.get).mockResolvedValueOnce(new Blob(['png'], { type: 'image/png' }));

    await expect(sopsApi.viewMedia('m-ok')).resolves.toBeUndefined();

    // 不再依赖 noopener 特性串，手动置空 opener 达到同等隔离。
    expect(fakeWin.opener).toBeNull();
    // 60s 内不提前 revoke（慢加载媒体不会中途失效），到点才释放。
    expect(revokeSpy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(revokeSpy).toHaveBeenCalledExactlyOnceWith('blob:mock-media');
  });
});
