/**
 * 运行时按需下载器内核（P1「桌面安装包瘦身」路径 B/C 的公共底座 · 切片 T2）。
 *
 * ## 为什么有它
 *
 * 首装体积的实测结论（docs/plan/desktop-package-slimming.md §2）是：Electron 内核
 * 本身 ~127 MB 是硬地板，**唯一量级项是随包分发的运行时**（playwright 209 MB 源 /
 * dmg 侧 98 MB；uv 26.6 MB 源 / dmg 侧 14 MB）。要让首装回到 ~131 MB，运行时必须
 * 从「随包分发」改成「首次用到时下载」。本模块只承担**下载内核**：给定 URL + 期望
 * sha256，把文件安全地落到 userData。它**不含**任何调用点、触发时机、UI 文案、
 * 重试策略与镜像开关——那些是切片 T3（接线）与 §6 D-2（触发时机拍板）的事。
 *
 * ## 三条硬约束（对应任务书 §5 验收判据 2/3）
 *
 * 1. **sha256 必填，缺失即配置错误**。清单里没有 sha256（或格式不对）时返回
 *    `reason: 'config'` 且**不做任何网络请求**。这里刻意不存在「跳过校验」的分支：
 *    按需下载的文件会直接进 worker 的 PLAYWRIGHT_BROWSERS_PATH / 执行器的 UV_BIN，
 *    一个被中间人替换的二进制等于把「可信网关 / 不可信执行」的隔离性交出去；
 *    而「清单写错了就静默跳过校验」正是历史上 desktop-v1.5.1 残包事故的同型手法
 *    （开关关掉 + WARN + exit 0）。
 * 2. **校验失败绝不覆盖既有可用版本**。目标文件要么是「校验通过的旧版本」要么是
 *    「本次校验通过的新文件」，两者之外不写。实现上：先写同目录临时文件，校验通过
 *    才 `fs.rename`（同分区 rename 原子，进程崩溃也不会留下半个可用文件）；
 *    校验失败只删临时名，目标路径全程不被触碰。
 * 3. **失败不留残留目录**。临时文件删完，若目标目录是本次新建且已空则一并删除，
 *    避免 `<userData>/runtime/playwright/<rev>/` 里挂着一堆空壳目录，让 T3 的
 *    「能力是否可用」判定与用户排障都变模糊。
 *
 * ## 落点
 *
 * `<userData>/runtime/<runtime>/<revision>/<fileName>`。
 * 选 userData 而非安装目录的理由与 uv-paths.ts 的 userData 候选一致：安装目录在
 * Windows 上不可写（Program Files），且升级/重装会整目录替换（下载来的运行时每次
 * 升级都要重下）。revision 单独一层是为了让「按 bundle 内 browsers.json 派生的
 * revision」天然隔离——跨版本升级时旧目录留着不影响新版本，也不会被误判为可用。
 *
 * ## 取消 / 超时
 *
 * `signal` 与 `timeoutMs`（总时长上限）都映射到同一个 AbortController：fetch
 * 中断、流读取抛 AbortError、临时文件被删、返回 `cancelled` / `timeout`。
 * 两者之外没有「卡住不返回」的路径——reader.read() 挂在 signal 上。
 *
 * 纯 Node 模块（**不 import electron**），因此能在 `npm run test:main` 的裸 Node
 * 进程里被自检（同 path-domain.ts / uv-paths.ts 的组织理由）。
 */

import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import { mkdir, open, rename, stat, unlink } from 'node:fs/promises';
import * as path from 'node:path';

/** 单次下载的总时长上限（含建连与传输）。 */
export const RUNTIME_DOWNLOAD_DEFAULT_TIMEOUT_MS = 10 * 60_000;

/**
 * 失败分类。调用方（T3）据此决定 UI 文案与是否重试：`config` 是**不可重试**的
 * 配置错误；`network` / `timeout` 可退避重试；`cancelled` 是用户/系统主动
 * 取消；`integrity` 说明源不可信（重试大概率无用）；`disk` 是本地写失败。
 */
export type RuntimeDownloadFailure =
  | 'config'
  | 'network'
  | 'timeout'
  | 'cancelled'
  | 'integrity'
  | 'disk';

export interface RuntimeManifestFile {
  /** 目标文件名（单段，不含路径分隔符）。 */
  readonly name: string;
  /** 下载地址（仅 http/https）。 */
  readonly url: string;
  /** 期望的 sha256（64 位十六进制，大小写不敏感，内部归一为小写）。 */
  readonly sha256: string;
  /** 可选：期望字节数。给了就一并校验（比 sha256 更早失败、错误信息更具体）。 */
  readonly sizeBytes?: number;
}

export interface RuntimeManifest {
  /** 运行时节名（单段，如 playwright / uv）。 */
  readonly runtime: string;
  /** revision（单段，如 chromium_headless_shell-1255）。 */
  readonly revision: string;
  readonly files: readonly RuntimeManifestFile[];
}

export type RuntimeManifestParse =
  | { ok: true; manifest: RuntimeManifest }
  | { ok: false; reason: 'config'; message: string };

export type RuntimeDownloadResult =
  | {
      ok: true;
      /** 落盘绝对路径。 */
      path: string;
      bytes: number;
      /** 归一化后的期望 sha256（小写）。 */
      sha256: string;
      /** true = 目标文件已存在且校验通过，本次没有下载（幂等复用）。 */
      reused: boolean;
    }
  | { ok: false; reason: RuntimeDownloadFailure; message: string };

export interface RuntimeDownloadRequest {
  /** Electron app.getPath('userData')。 */
  userDataDir: string;
  /** 已解析（或至少结构正确）的清单；sha256 在下载前**再校验一次**。 */
  manifest: RuntimeManifest;
  /** 要下载的清单条目名。 */
  fileName: string;
  /** fetch 实现（注入以便自检；生产用全局 fetch）。 */
  fetchImpl?: typeof fetch;
  /** 总时长上限，默认 RUNTIME_DOWNLOAD_DEFAULT_TIMEOUT_MS；<= 0 表示不限。 */
  timeoutMs?: number;
  /** 取消信号（用户取消 / 窗口关闭 / 上层超时）。 */
  signal?: AbortSignal;
  /** 进度回调（已收字节，总字节；总字节未知时为 null）。 */
  onProgress?: (received: number, total: number | null) => void;
}

const SHA256_RE = /^[0-9a-f]{64}$/i;

/** 归一化并校验 sha256；非法返回 null（调用方一律按 config 错误处理）。 */
export function normalizeSha256(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return SHA256_RE.test(trimmed) ? trimmed : null;
}

/**
 * 单段路径名校验：非空、不含分隔符 / NUL、不是 . 或 ..。
 *
 * 清单是**外部数据**（由构建期产物或下载服务给出），revision / fileName 直接拼进
 * userData 路径里——不校验就等于把 ../ 穿越写进安装机任意可写位置。
 */
function isSafeSegment(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const v = value.trim();
  if (!v || v === '.' || v === '..') return false;
  if (v.includes('\0')) return false;
  if (v.includes('/') || v.includes('\\')) return false;
  return true;
}

/** 归一化 http(s) 地址；非 http(s) 返回 null（file: / data: 等一律拒绝）。 */
function normalizeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * 解析并校验清单。任何不满足契约的地方都返回 reason='config'，**不抛**。
 *
 * 与「缺 sha256」相关的判定是硬失败而非降级：见文件头注第 1 条。
 */
export function parseRuntimeManifest(raw: unknown): RuntimeManifestParse {
  const fail = (message: string): RuntimeManifestParse => ({ ok: false, reason: 'config', message });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return fail('运行时清单不是对象');
  }
  const rec = raw as Record<string, unknown>;
  if (!isSafeSegment(rec.runtime)) return fail('运行时清单缺 runtime（或含路径分隔符）');
  if (!isSafeSegment(rec.revision)) return fail('运行时清单缺 revision（或含路径分隔符）');
  if (!Array.isArray(rec.files) || rec.files.length === 0) {
    return fail('运行时清单缺 files（不能为空数组）');
  }

  const files: RuntimeManifestFile[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < rec.files.length; index += 1) {
    const item = rec.files[index];
    const where = '运行时清单 files[' + String(index) + ']';
    if (!item || typeof item !== 'object' || Array.isArray(item)) return fail(where + ' 不是对象');
    const file = item as Record<string, unknown>;
    if (!isSafeSegment(file.name)) return fail(where + ' 的 name 非法（须为单段文件名）');
    const name = file.name as string;
    if (seen.has(name)) return fail(where + ' 的 name 重复：' + name);
    seen.add(name);
    const url = normalizeHttpUrl(file.url);
    if (!url) return fail(where + '（' + name + '）的 url 非法：只允许 http/https');
    const sha256 = normalizeSha256(file.sha256);
    if (!sha256) {
      // 关键分支：缺失 / 格式错误的 sha256 = 配置错误 = 拒绝下载。
      // 绝不在此处「降级为不校验」——被替换的二进制会直接进 worker 的
      // PLAYWRIGHT_BROWSERS_PATH，等于放弃完整性防线。
      return fail(
        where + '（' + name + '）缺 sha256 或格式非法 —— 配置错误，拒绝下载（不做跳过校验的降级）',
      );
    }
    let sizeBytes: number | undefined;
    if (file.sizeBytes !== undefined) {
      const n = Number(file.sizeBytes);
      if (!Number.isInteger(n) || n <= 0) return fail(where + '（' + name + '）的 sizeBytes 非法：须为正整数');
      sizeBytes = n;
    }
    files.push(sizeBytes === undefined ? { name, url, sha256 } : { name, url, sha256, sizeBytes });
  }

  return {
    ok: true,
    manifest: { runtime: rec.runtime, revision: rec.revision, files },
  };
}

/**
 * 解析落点目录：'<userDataDir>/runtime/<runtime>/<revision>'。
 *
 * 段非法时抛错（调用方 downloadRuntimeFile 转成 reason='config'）——这是编程/
 * 配置错误，不是运行时故障。
 */
export function runtimeTargetDir(userDataDir: string, runtime: string, revision: string): string {
  if (typeof userDataDir !== 'string' || !userDataDir.trim()) {
    throw new Error('userDataDir 为空，无法定位运行时目录');
  }
  if (!isSafeSegment(runtime)) throw new Error('运行时名非法：' + String(runtime));
  if (!isSafeSegment(revision)) throw new Error('revision 非法：' + String(revision));
  return path.join(userDataDir, 'runtime', runtime, revision);
}

interface FileFingerprint {
  bytes: number;
  sha256: string | null;
}

/** 读文件算 sha256（流式，避免把几百 MB 的浏览器包整个读进内存）。 */
export async function fingerprintFile(filePath: string): Promise<FileFingerprint | null> {
  let size: number;
  try {
    const st = await stat(filePath);
    if (!st.isFile()) return null;
    size = st.size;
  } catch {
    return null;
  }
  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.once('error', reject);
    stream.once('end', () => resolve());
  });
  return { bytes: size, sha256: hash.digest('hex') };
}

/**
 * 校验既有文件。ok=true 表示「已在盘上且内容正确」；bytes 供错误信息用，
 * 0 表示文件不存在（或不是普通文件）。
 */
export async function verifyRuntimeFile(
  filePath: string,
  expectedSha256: string,
): Promise<{ ok: boolean; bytes: number }> {
  const expected = normalizeSha256(expectedSha256);
  if (!expected) return { ok: false, bytes: 0 };
  const fp = await fingerprintFile(filePath);
  if (!fp) return { ok: false, bytes: 0 };
  return { ok: fp.sha256 === expected, bytes: fp.bytes };
}

function errText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function errorCode(err: unknown): string | null {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : null;
}

function isMissing(err: unknown): boolean {
  const code = errorCode(err);
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** 只在目录存在且为空时删除它，其它情况静默（目录非空不是失败面）。 */
async function removeDirIfEmpty(dir: string): Promise<void> {
  try {
    await fs.promises.rmdir(dir);
  } catch {
    /* 目录非空 / 不存在 / 平台不支持：都不是本函数的失败面 */
  }
}

/**
 * 下载单个运行时文件到 '<userData>/runtime/<runtime>/<revision>/<fileName>'。
 *
 * 流程（顺序即契约，见文件头注三条硬约束）：
 *   ① 既有文件已校验通过 → 直接返回 reused=true（幂等，不重下）；
 *   ② 建目标目录 → 写同目录临时文件（流式，边写边算 sha256）；
 *   ③ 校验字节数（清单给了 sizeBytes 时）与 sha256；
 *   ④ 通过才 fs.rename 原子落盘；
 *   ⑤ 任何失败：删临时文件（+ 本次新建且已空的目标目录），既有可用版本原封不动。
 */
export async function downloadRuntimeFile(
  req: RuntimeDownloadRequest,
): Promise<RuntimeDownloadResult> {
  const { userDataDir, manifest, fileName } = req;

  // ① 目录与条目定位（配置错误一律 fail-closed，且发生在任何网络请求之前）。
  let dir: string;
  try {
    dir = runtimeTargetDir(userDataDir, manifest?.runtime, manifest?.revision);
  } catch (err) {
    return { ok: false, reason: 'config', message: errText(err) };
  }
  const entry =
    manifest && Array.isArray(manifest.files)
      ? manifest.files.find((f) => !!f && f.name === fileName)
      : undefined;
  if (!entry) {
    return { ok: false, reason: 'config', message: '运行时清单里没有 ' + String(fileName) };
  }
  if (!isSafeSegment(entry.name)) {
    return { ok: false, reason: 'config', message: '清单文件名非法：' + String(entry.name) };
  }
  // 即便调用方跳过了 parseRuntimeManifest（手工拼的对象），这里仍然强制校验。
  const expected = normalizeSha256(entry.sha256);
  if (!expected) {
    return {
      ok: false,
      reason: 'config',
      message: entry.name + ' 缺 sha256 或格式非法 —— 配置错误，拒绝下载（不做跳过校验的降级）',
    };
  }
  const url = normalizeHttpUrl(entry.url);
  if (!url) {
    return { ok: false, reason: 'config', message: entry.name + ' 的 url 非法：只允许 http/https' };
  }
  if (req.signal?.aborted) {
    return { ok: false, reason: 'cancelled', message: '下载已被取消' };
  }

  const target = path.join(dir, entry.name);
  const expectedSize =
    typeof entry.sizeBytes === 'number' && Number.isInteger(entry.sizeBytes) && entry.sizeBytes > 0
      ? entry.sizeBytes
      : undefined;

  // ② 既有可用版本优先：幂等复用，绝不因为「想更新」而先删掉能用的那份。
  const existing = await verifyRuntimeFile(target, expected);
  if (existing.ok) {
    return { ok: true, path: target, bytes: existing.bytes, sha256: expected, reused: true };
  }

  const timeoutMs =
    typeof req.timeoutMs === 'number' && Number.isFinite(req.timeoutMs)
      ? req.timeoutMs
      : RUNTIME_DOWNLOAD_DEFAULT_TIMEOUT_MS;
  const fetchImpl = req.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  const suffix = randomBytes(6).toString('hex');
  const tmp = path.join(dir, '.' + entry.name + '.' + String(process.pid) + '.' + suffix + '.part');
  let createdDir = false;
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  let timedOut = false;
  let received = 0;

  const controller = new AbortController();
  const onCallerAbort = (): void => controller.abort();
  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : undefined;
  if (timer && typeof timer.unref === 'function') timer.unref();
  req.signal?.addEventListener('abort', onCallerAbort);

  try {
    try {
      await mkdir(dir, { recursive: true });
      createdDir = true;
    } catch (err) {
      return { ok: false, reason: 'disk', message: '创建运行时目录失败：' + errText(err) };
    }

    const res = await fetchImpl(url, { signal: controller.signal, redirect: 'follow' });
    if (!res.ok) {
      return { ok: false, reason: 'network', message: '下载失败：HTTP ' + String(res.status) };
    }
    if (!res.body) {
      return { ok: false, reason: 'network', message: '下载失败：响应没有 body' };
    }
    const headerLen = Number(res.headers.get('content-length'));
    const total = expectedSize ?? (Number.isFinite(headerLen) && headerLen > 0 ? headerLen : null);

    const hash = createHash('sha256');
    handle = await open(tmp, 'w');
    const reader = res.body.getReader();
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        const value = chunk.value;
        if (!value || value.byteLength === 0) continue;
        await handle.write(value);
        hash.update(value);
        received += value.byteLength;
        req.onProgress?.(received, total);
      }
    } finally {
      // 中断时不要泄漏 reader（undici 的 body 未读完会让连接挂着）。
      try {
        await reader.cancel();
      } catch {
        /* 已结束 / 已中断 */
      }
    }

    await handle.sync();
    await handle.close();
    handle = undefined;

    if (expectedSize !== undefined && received !== expectedSize) {
      return {
        ok: false,
        reason: 'integrity',
        message: '字节数不符：期望 ' + String(expectedSize) + '，实际 ' + String(received),
      };
    }
    const actual = hash.digest('hex');
    if (actual !== expected) {
      return {
        ok: false,
        reason: 'integrity',
        message: 'sha256 校验失败：期望 ' + expected + '，实际 ' + actual,
      };
    }

    // ③ 校验通过才落盘。同分区 rename 原子：崩溃也不会留下「半份可用文件」。
    try {
      await rename(tmp, target);
    } catch (err) {
      // 目标可能被并发写好了（Windows 上 rename 覆盖已存在文件会失败）：只要此刻
      // 目标内容正确就按「复用」成功返回，绝不把未校验的东西塞进去。
      const again = await verifyRuntimeFile(target, expected);
      if (again.ok) {
        return { ok: true, path: target, bytes: again.bytes, sha256: expected, reused: true };
      }
      return { ok: false, reason: 'disk', message: '落盘失败：' + errText(err) };
    }

    return { ok: true, path: target, bytes: received, sha256: expected, reused: false };
  } catch (err) {
    if (timedOut) {
      return {
        ok: false,
        reason: 'timeout',
        message: '下载超时（' + String(timeoutMs) + 'ms，已收 ' + String(received) + ' 字节）',
      };
    }
    if (controller.signal.aborted || req.signal?.aborted) {
      return { ok: false, reason: 'cancelled', message: '下载已被取消' };
    }
    // 网络层错误码与本地写错误码分开归类，否则 UI 只能给一句「失败了」。
    const code = errorCode(err);
    const diskCodes = new Set(['ENOSPC', 'EACCES', 'EPERM', 'EROFS', 'EDQUOT', 'EMFILE', 'ENFILE', 'EIO']);
    const reason: RuntimeDownloadFailure = code && diskCodes.has(code) ? 'disk' : 'network';
    return { ok: false, reason, message: '下载失败：' + errText(err) };
  } finally {
    if (timer) clearTimeout(timer);
    req.signal?.removeEventListener('abort', onCallerAbort);
    if (handle) {
      try {
        await handle.close();
      } catch {
        /* 已关闭 */
      }
    }
    // 残留清理：临时文件必删；本次新建且已空的目标目录也删掉（不留空壳）。
    try {
      await unlink(tmp);
    } catch (err) {
      if (!isMissing(err)) {
        /* 清理失败不改写主结果：真正的失败原因已经返回 */
      }
    }
    if (createdDir) await removeDirIfEmpty(dir);
  }
}
