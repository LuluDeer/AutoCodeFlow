/**
 * R259（executor-node token 刷新取消切片）集成用例：
 * `gatherArtifacts` + **真实 auth.ts**（只把 `/token` 的 axios post 挂起）。
 *
 * 验证的不是 mock 出来的契约，而是两层真实组合后的行为：
 *   - `/token` 请求挂起（最长约 60s）期间 abort ⇒ gather 立即以
 *     ArtifactGatherAbortedError 结束，不等待、不发任何 PUT；
 *   - 底层共享 refreshInFlight **不被取消**：随后释放 /token，其它调用者
 *     （getCurrentToken）仍能拿到同一个 token，且全程只发一次 POST。
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

jest.mock('axios');
jest.mock('../admin-http-agent', () => {
  const realAxios = require('axios');
  const automocked = realAxios.default ?? realAxios;
  return {
    sharedAxios: { post: automocked.post, get: automocked.get, request: automocked.request },
    MIN_ATTEMPTS: 3,
    RETRY_BACKOFF_MS: 500,
    DEFAULT_TIMEOUT_MS: 20_000,
    httpStatusOf: (error: unknown) =>
      (error as { response?: { status?: number } } | undefined)?.response?.status,
    isTransientServerError: (error: unknown) => {
      const s = (error as { response?: { status?: number } } | undefined)?.response
        ?.status;
      return typeof s === 'number' && s >= 500 && s <= 599;
    },
  };
});
jest.mock('../config', () => ({
  config: {
    token: '',
    adminApiUrl: 'http://admin-public:3105/api',
    adminApiUrlInternal: '',
    adminApiUrlExternal: '',
    executorAddress: 'localhost:3002',
    executorAddressPublic: '',
    appName: 'test-executor',
    executorTokenHash: '',
  },
}));
jest.mock('../device-identity', () => ({
  getDeviceFingerprint: () => 'a'.repeat(64),
  DEVICE_IDENTITY_DIR_NAME: '.device-identity',
  resolveInstanceKind: () => 'node',
}));

import { artifactsDirFor } from '../artifacts';

function writeArt(dir: string, name: string, data: Buffer): string {
  const a = artifactsDirFor(dir);
  fs.mkdirSync(a, { recursive: true });
  const p = path.join(a, name);
  fs.writeFileSync(p, data);
  return p;
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout');
    await new Promise((r) => setImmediate(r));
  }
}

/** 每个用例独立模块注册表，隔离 auth.ts 的 dynamicToken/refreshInFlight 状态。 */
async function freshModules() {
  jest.resetModules();
  const axiosDefault = ((await import('axios')) as any).default;
  const artifactsModule = await import('../artifacts');
  const { getCurrentToken } = await import('../middleware/auth');
  return {
    post: axiosDefault.post as jest.Mock,
    gather: artifactsModule.gatherArtifacts,
    getCurrentToken,
    AbortError: artifactsModule.ArtifactGatherAbortedError,
  };
}

describe('R259 artifacts × token refresh 取消等待（真实 auth）', () => {
  let tmp: string;
  let fetchMock: jest.Mock;
  const origFetch = global.fetch;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-node-token-abort-'));
    fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
  });

  afterEach(() => {
    (global as any).fetch = origFetch;
    jest.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('/token 挂起时 abort → gather 立即 ArtifactGatherAbortedError（不等 60s）、不 PUT；底层刷新完成后其它调用者拿到 token', async () => {
    writeArt(tmp, 'a.png', Buffer.from('1'));
    const { post, gather, getCurrentToken, AbortError } = await freshModules();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    post.mockImplementation(async () => {
      await held;
      return { status: 201, data: { code: 201, message: 'ok', data: { token: 'late-token' } } };
    });

    const controller = new AbortController();
    const promise = gather('exec-1', tmp, 'http://admin:3105', null, controller.signal);
    // 等 /token 真的进入在飞状态（gather 已走到 getCurrentToken 的等待层）。
    await waitFor(() => post.mock.calls.length === 1);

    const startedAt = Date.now();
    controller.abort();

    // 1s 兜底：没有等待层 race 时这里会拿到 'timeout'（Jest 默认 5s 也会红）。
    let timer!: NodeJS.Timeout;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), 1000);
    });
    const outcome = await Promise.race([
      promise.then(
        () => 'resolved' as const,
        (err: unknown) => err,
      ),
      timeout,
    ]);
    clearTimeout(timer);
    expect(outcome).toBeInstanceOf(AbortError);
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(fetchMock).not.toHaveBeenCalled();

    // 共享刷新没有被单个调用方取消：另一个调用者加入同一 in-flight，
    // 不额外发 POST；释放后能拿到同一个 token。
    const other = getCurrentToken();
    await new Promise((r) => setImmediate(r));
    expect(post).toHaveBeenCalledTimes(1);
    release();
    await expect(other).resolves.toBe('late-token');
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('token 正常返回且 signal 未 abort → gather 照常带 token 上传（成功路径不变）', async () => {
    writeArt(tmp, 'a.png', Buffer.from('1'));
    const { post, gather } = await freshModules();
    post.mockResolvedValue({
      status: 201,
      data: { code: 201, message: 'ok', data: { token: 'normal-token' } },
    });
    fetchMock.mockResolvedValue({ ok: true, status: 201 });
    const controller = new AbortController();

    const manifest = await gather(
      'exec-2',
      tmp,
      'http://admin:3105',
      null,
      controller.signal,
    );

    expect(manifest.map((m) => m.name)).toEqual(['a.png']);
    expect(post).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const headers = (fetchMock.mock.calls[0][1] as { headers: Record<string, string> })
      .headers;
    expect(headers.Authorization).toBe('Bearer normal-token');
  });
});
