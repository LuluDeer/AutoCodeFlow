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
