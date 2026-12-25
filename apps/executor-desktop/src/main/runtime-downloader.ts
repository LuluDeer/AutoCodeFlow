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
 * ## 重定向策略与残余威胁（R35 加固）
 *
 * 原先 `fetch(url, { redirect: 'follow' })` 只校验初始 URL 的 http(s) 语法，没有显式的
 * 协议 / 主机 / 地址 / 跳数策略：302 到回环、私网、link-local / 云 metadata 等
 * http(s) 目标会被 undici 自动跟随（file:/data: 由 undici 拒绝，自循环约 20 跳后
 * 才抛错，均非本模块的策略）。现在改为 `redirect: 'manual'` 自己逐跳跟随
 * （默认上限 RUNTIME_DOWNLOAD_DEFAULT_MAX_REDIRECTS=5）：
 *
 *   · 只跟随 301/302/303/307/308；每跳 Location 用 `new URL(loc, current)` 解析
 *     （支持相对地址），只允许 http:/https:，且拒绝内嵌凭据的 URL。
 *   · **同源**（scheme+host+port 与初始 URL 相同）允许——既有 127.0.0.1 自检 stub 的
 *     同源跳转不受影响。**跨域**必须是公网地址：拒绝 localhost / *.localhost 等本地
 *     主机名、回环（127/8、::1）、私网（10/8、172.16/12、192.168/16、fc00::/7）、
 *     link-local / 云 metadata（169.254/16 含 169.254.169.254、fe80::/10）、未指定、
 *     多播、文档/保留等地址。普通主机名用 node:dns/promises.lookup(all:true) 解析后
 *     **逐个**地址检查；解析失败、无结果、任一地址非公网 ⇒ 拒绝（fail-closed）。
 *   · 放宽默认边界只能由调用方显式注入 `redirectPolicy`：`allowedRedirectOrigins`
 *     （精确 origin 白名单）、`allowPrivateRedirects`（自托管镜像）、`resolveHost`
 *     （自检）。**默认绝不放宽**；这些开关也不会放行非 http(s) 协议。
 *   · 每跳 3xx 响应体立即 cancel()（不读完、不泄漏连接）；同一个 AbortController
 *     （总 timeout + 调用方 signal）覆盖所有跳与 DNS 等待。当前不发送任何自定义
 *     请求头（没有 Authorization/Cookie 可被跨域转发；将来加头必须仅限同源）。
 *   · **R36：禁止 https → http 降级**。`new URL(location, current)` 解析后若当前跳
 *     是 https 而目标是 http，一律 `config` 拒绝（message 含「重定向」，不带 Location
 *     原文/凭据）；相对与协议相对 Location 继承当前 https scheme，不会误报。http
 *     初始 → https 的升级允许，http 初始的同源 stub 路径保持。该拒绝不受
 *     allowedRedirectOrigins / allowPrivateRedirects 放宽。
 *   · 重定向策略拒绝统一 `reason: 'config'`（不可重试），message 一律含「重定向」。
 *   · 完整性语义不变：跳转后的最终响应仍走同一套流式 sha256 / sizeBytes 校验，
 *     通过才 rename；失败不碰既有可用文件、不留 .part。
 *
 * ### 残余威胁（本模块不解决，调用方/后续必须知道）
 *
 *   · **初始 URL SSRF**：初始 URL 来自 manifest（可信配置）。这里只校验 http/https
 *     语法，没有对初始 URL 做私网/DNS 检查——信任边界是 manifest 的签发方。
 *   · **DNS rebinding / DNS 结果与连接 TOCTOU**：公网检查是一次独立 lookup；真正
 *     建连时 fetch/undici 会再解析一次。攻击者控制的域名可以在两次解析之间把
 *     A/AAAA 从公网切到 127.0.0.1（或轮转返回混合地址）。要彻底封死需在连接层固定
 *     已校验 IP（自定义 dispatcher / lookup 钩子），本模块未做。
 *   · **重定向后 content-length**：Content-Length 只用于进度总量，不参与信任判定；
 *     最终以实际读到的字节数 + sha256 + 清单 sizeBytes 为准。
 *   · 同源跳转不再查地址：若初始 URL 本身指向私网（manifest 被信任为配置），同源
 *     跳转仍可用——与「初始 URL SSRF」是同一个信任前提。
 *
 * 纯 Node 模块（**不 import electron**），因此能在 `npm run test:main` 的裸 Node
 * 进程里被自检（同 path-domain.ts / uv-paths.ts 的组织理由）。
 */

import { createHash, randomBytes } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import * as fs from 'node:fs';
import { mkdir, open, rename, stat, unlink } from 'node:fs/promises';
import { BlockList, isIP } from 'node:net';
import * as path from 'node:path';
import {
  type ArchiveContentExpectation,
  normalizeArchiveRelativePath,
  normalizeArchiveSha256,
} from './runtime-archive';

/** 单次下载的总时长上限（含建连与传输）。 */
export const RUNTIME_DOWNLOAD_DEFAULT_TIMEOUT_MS = 10 * 60_000;

/** 单次下载最多跟随的重定向次数（每一跳都是一次真实 HTTP 请求）。 */
export const RUNTIME_DOWNLOAD_DEFAULT_MAX_REDIRECTS = 5;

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
  /**
   * 条目类型；缺省（或显式 `'file'`）= 普通文件，落 `<revision>/<name>`。
   *
   * `'archive'` 表示该条目是 zip 归档：下载校验通过后由
   * `runtime-archive.ts` 安全解压到 revision 目录（见 `target` / `contents`）。
   * 历史清单（只有 name/url/sha256/sizeBytes）语义完全不变。
   */
  readonly type?: RuntimeManifestFileType;
  /**
   * 仅 archive：解压落点，相对 revision 目录的安全相对路径；
   * 缺省或 `''` = 归档根直接落到 revision 目录本身（playwright 的 registry 布局）。
   */
  readonly target?: string;
  /**
   * 仅 archive：逐文件期望（路径相对**归档根**）。
   *
   * 提供了才具备「进程重启后按 sha256 直接复用、不重复下载」的能力；不提供只能整包
   * 重下（revision 目录在盘上仍有内容也不认）。强烈建议清单生成侧填写（见
   * runtime-provisioner.ts 的 archive 注释与桌面瘦身计划的 runtime-manifest 约定）。
   */
  readonly contents?: readonly RuntimeManifestArchiveContent[];
}

export type RuntimeManifestFileType = 'file' | 'archive';

/** archive 条目里一条「解压后必须对得上」的记录（与解压器的期望类型同一个类型）。 */
export type RuntimeManifestArchiveContent = ArchiveContentExpectation;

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

/**
 * 重定向策略（R35 加固）。默认：最多 5 跳；同源可跟随；跨域必须解析到公网地址。
 *
 * ⚠️ `allowedRedirectOrigins` / `allowPrivateRedirects` 会**显式**放宽默认安全边界，
 * 只应由自检或运维明确配置的自托管镜像使用；不要把用户输入直接传进来。
 */
export interface RuntimeDownloadRedirectPolicy {
  /** 最多跟随几次重定向（默认 RUNTIME_DOWNLOAD_DEFAULT_MAX_REDIRECTS=5）。0=禁止重定向。非法值回退默认。 */
  readonly maxRedirects?: number;
  /** 精确匹配的跨域 origin 白名单（如 https://mirror.example.com）。命中即放行（不再做 DNS/私网检查）。 */
  readonly allowedRedirectOrigins?: readonly string[];
  /** 显式允许跨域重定向到私网/回环/link-local 目标（自托管镜像）。默认 false；不会放行非 http(s) 协议。 */
  readonly allowPrivateRedirects?: boolean;
  /** 可注入 DNS 解析器（仅自检）。返回解析到的 IP 列表；默认 node:dns/promises.lookup(all:true)。 */
  readonly resolveHost?: (hostname: string) => Promise<readonly string[]>;
}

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
  /** 重定向策略（默认安全；仅自检/自托管镜像显式注入）。 */
  redirectPolicy?: RuntimeDownloadRedirectPolicy;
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

    // R57 C7：条目类型。缺省 = 'file'（历史清单一字不改地继续可用）。
    let type: RuntimeManifestFileType = 'file';
    if (file.type !== undefined) {
      if (file.type !== 'file' && file.type !== 'archive') {
        return fail(where + '（' + name + '）的 type 非法：只允许 file / archive');
      }
      type = file.type;
    }
    if (type === 'file') {
      if (file.target !== undefined || file.contents !== undefined) {
        return fail(where + '（' + name + '）是 file 条目，不支持 target / contents（那是 archive 独有的字段）');
      }
      files.push(sizeBytes === undefined ? { name, url, sha256 } : { name, url, sha256, sizeBytes });
      continue;
    }

    // archive：target / contents 与 sha256 一样，必须在**任何网络请求之前**校验完
    // （一个会逃出 revision 目录的 target 不该先花 96 MB 带宽才发现）。
    let target: string | undefined;
    if (file.target !== undefined) {
      const canonicalTarget = normalizeArchiveRelativePath(file.target);
      if (canonicalTarget === null) {
        return fail(
          where + '（' + name + '）的 target 非法：须为 revision 目录内的安全相对路径（禁止 ..、绝对路径、盘符、反斜杠逃逸）',
        );
      }
      target = canonicalTarget;
    }
    let contents: RuntimeManifestArchiveContent[] | undefined;
    if (file.contents !== undefined) {
      const rawContents = file.contents;
      if (!Array.isArray(rawContents) || rawContents.length === 0) {
        return fail(where + '（' + name + '）的 contents 必须是非空数组（不提供则每次进程启动都会整包重下）');
      }
      const seenPaths = new Set<string>();
      const parsedContents: RuntimeManifestArchiveContent[] = [];
      for (let contentIndex = 0; contentIndex < rawContents.length; contentIndex += 1) {
        const whereContent = where + '（' + name + '）的 contents[' + String(contentIndex) + ']';
        const rawContent: unknown = rawContents[contentIndex];
        if (!rawContent || typeof rawContent !== 'object' || Array.isArray(rawContent)) {
          return fail(whereContent + ' 不是对象');
        }
        const content = rawContent as Record<string, unknown>;
        const contentPath = normalizeArchiveRelativePath(content.path);
        if (contentPath === null || contentPath === '') {
          return fail(whereContent + ' 的 path 非法：须为非空的归档内相对路径');
        }
        if (seenPaths.has(contentPath)) return fail(whereContent + ' 的 path 重复：' + contentPath);
        seenPaths.add(contentPath);
        const contentSha = normalizeArchiveSha256(content.sha256);
        if (!contentSha) {
          return fail(whereContent + '（' + contentPath + '）缺 sha256 或格式非法');
        }
        let contentSize: number | undefined;
        if (content.sizeBytes !== undefined) {
          const n = Number(content.sizeBytes);
          if (!Number.isInteger(n) || n <= 0) {
            return fail(whereContent + '（' + contentPath + '）的 sizeBytes 非法：须为正整数');
          }
          contentSize = n;
        }
        parsedContents.push(
          contentSize === undefined
            ? { path: contentPath, sha256: contentSha }
            : { path: contentPath, sha256: contentSha, sizeBytes: contentSize },
        );
      }
      contents = parsedContents;
    }
    const archiveEntry: RuntimeManifestFile = {
      name,
      url,
      sha256,
      type: 'archive',
      ...(sizeBytes === undefined ? {} : { sizeBytes }),
      ...(target === undefined ? {} : { target }),
      ...(contents === undefined ? {} : { contents }),
    };
    files.push(archiveEntry);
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

/** 会被 fetch 自动跟随的状态码（我们用 redirect:'manual' 自己处理）。 */
function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/** 非公网 IPv4 段（IANA special-purpose registry 的保守子集）。 */
const NON_PUBLIC_IPV4_CIDRS: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8], // 未指定 / this network
  ['10.0.0.0', 8], // RFC1918
  ['100.64.0.0', 10], // CGNAT 共享地址
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local，含 169.254.169.254 云 metadata
  ['172.16.0.0', 12], // RFC1918
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.88.99.0', 24], // 6to4 relay（deprecated）
  ['192.168.0.0', 16], // RFC1918
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved，含 255.255.255.255 广播
];

const NON_PUBLIC_IPV6_CIDRS: ReadonlyArray<readonly [string, number]> = [
  ['::', 96], // 未指定 / loopback（::、::1）及 IPv4-compatible
  ['64:ff9b::', 96], // NAT64
  ['64:ff9b:1::', 48], // local-use NAT64
  ['100::', 64], // discard-only
  ['::ffff:0:0:0', 96], // IPv4-translated（可内嵌私网 IPv4；保守整段拒绝）
  ['2001::', 23], // IETF protocol assignments（含 Teredo / benchmarking / ORCHID）
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local（deprecated）
  ['ff00::', 8], // multicast
  ['3fff::', 20], // documentation（RFC 9637）
];

let nonPublicAddressList: BlockList | undefined;

function getNonPublicAddressList(): BlockList {
  if (!nonPublicAddressList) {
    const list = new BlockList();
    for (const [addr, prefix] of NON_PUBLIC_IPV4_CIDRS) list.addSubnet(addr, prefix, 'ipv4');
    for (const [addr, prefix] of NON_PUBLIC_IPV6_CIDRS) list.addSubnet(addr, prefix, 'ipv6');
    nonPublicAddressList = list;
  }
  return nonPublicAddressList;
}

/**
 * 公网地址判定（IPv4 / IPv6；IPv4-mapped IPv6 按内嵌 IPv4 处理，由 BlockList 完成）。
 * 无法解析的地址一律按非公网处理（fail-closed）。
 */
export function isPublicIpAddress(address: string): boolean {
  if (typeof address !== 'string') return false;
  const bare = address.includes('%') ? address.slice(0, address.indexOf('%')) : address;
  const family = isIP(bare);
  if (family === 0) return false;
  try {
    return !getNonPublicAddressList().check(bare, family === 4 ? 'ipv4' : 'ipv6');
  } catch {
    return false;
  }
}

interface NormalizedRedirectPolicy {
  readonly maxRedirects: number;
  readonly allowPrivateRedirects: boolean;
  readonly allowedOrigins: ReadonlySet<string>;
  readonly resolveHost: (hostname: string) => Promise<readonly string[]>;
}

async function defaultResolveHost(hostname: string): Promise<readonly string[]> {
  const rows = await dnsLookup(hostname, { all: true, verbatim: true });
  return rows.map((row) => row.address);
}

function normalizeRedirectPolicy(policy: RuntimeDownloadRedirectPolicy | undefined): NormalizedRedirectPolicy {
  const rawMax = policy?.maxRedirects;
  const maxRedirects =
    typeof rawMax === 'number' && Number.isInteger(rawMax) && rawMax >= 0
      ? rawMax
      : RUNTIME_DOWNLOAD_DEFAULT_MAX_REDIRECTS;
  const allowedOrigins = new Set<string>();
  for (const candidate of policy?.allowedRedirectOrigins ?? []) {
    if (typeof candidate !== 'string') continue;
    try {
      const parsed = new URL(candidate.trim());
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') allowedOrigins.add(parsed.origin);
    } catch {
      /* 非法白名单条目忽略：忽略不会放宽默认边界 */
    }
  }
  return {
    maxRedirects,
    allowPrivateRedirects: policy?.allowPrivateRedirects === true,
    allowedOrigins,
    resolveHost: policy?.resolveHost ?? defaultResolveHost,
  };
}

const LOCAL_HOSTNAME_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];

function isLocalOnlyHostname(hostname: string): boolean {
  const bare = hostname.toLowerCase().replace(/\.+$/, '');
  if (bare === 'localhost' || bare === 'localhost.localdomain') return true;
  return LOCAL_HOSTNAME_SUFFIXES.some((suffix) => bare.endsWith(suffix));
}

/** 让 DNS 等待也能被同一个 AbortSignal（总 timeout / 调用方取消）打断。 */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('aborted'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason ?? new Error('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

function nonPublicRedirectMessage(address: string): string {
  return (
    '重定向被拒绝：跨域目标地址 ' +
    address +
    ' 不是公网地址（回环/私网/link-local/metadata/未指定/多播/保留地址均拒绝）'
  );
}

type RedirectTargetCheck = { ok: true } | { ok: false; message: string };

/** 跨域重定向目标检查（同源不经过这里；白名单 / allowPrivateRedirects 是显式放宽）。 */
async function checkCrossOriginRedirectTarget(
  target: URL,
  policy: NormalizedRedirectPolicy,
  signal: AbortSignal,
): Promise<RedirectTargetCheck> {
  if (policy.allowedOrigins.has(target.origin) || policy.allowPrivateRedirects) return { ok: true };
  const bracketed = target.hostname;
  const bare = (bracketed.startsWith('[') && bracketed.endsWith(']') ? bracketed.slice(1, -1) : bracketed)
    .toLowerCase()
    .replace(/\.+$/, '');
  if (!bare) {
    return { ok: false, message: '重定向被拒绝：跨域目标主机名为空' };
  }
  if (isLocalOnlyHostname(bare)) {
    return { ok: false, message: '重定向被拒绝：跨域目标主机 ' + bare + ' 是本地/内网保留主机名' };
  }
  if (isIP(bare) !== 0) {
    if (!isPublicIpAddress(bare)) return { ok: false, message: nonPublicRedirectMessage(bare) };
    return { ok: true };
  }
  let addresses: readonly string[];
  try {
    addresses = await abortable(policy.resolveHost(bare), signal);
  } catch (err) {
    if (signal.aborted) throw err;
    return { ok: false, message: '重定向被拒绝：跨域目标主机 ' + bare + ' 的 DNS 解析失败：' + errText(err) };
  }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    return {
      ok: false,
      message: '重定向被拒绝：跨域目标主机 ' + bare + ' 的 DNS 解析没有返回地址（fail-closed）',
    };
  }
  for (const address of addresses) {
    if (typeof address !== 'string' || !isPublicIpAddress(address)) {
      return {
        ok: false,
        message:
          '重定向被拒绝：跨域目标主机 ' +
          bare +
          ' 解析到非公网地址 ' +
          String(address) +
          '（回环/私网/link-local/metadata/未指定/多播/保留地址均拒绝）',
      };
    }
  }
  return { ok: true };
}

type RuntimeFetchOutcome = { ok: true; response: Response } | { ok: false; message: string };

async function discardResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    /* 已关闭 / 已中断：没有连接可泄漏 */
  }
}

/**
 * 用 redirect:'manual' 逐跳跟随。返回最终（非重定向）响应，或策略拒绝的 message。
 * fetch/abort 抛出的异常原样上抛，由外层 catch 统一分类为 timeout / cancelled / network。
 */
async function fetchWithRedirectPolicy(
  fetchImpl: typeof fetch,
  initialUrl: string,
  signal: AbortSignal,
  policy: NormalizedRedirectPolicy,
): Promise<RuntimeFetchOutcome> {
  const initial = new URL(initialUrl);
  let current = initial;
  let redirects = 0;
  for (;;) {
    // 不传任何自定义头：跨域跳转时没有 Authorization/Cookie 等敏感头可被转发。
    // 若将来要加请求头，必须只对 initial.origin 携带，跨域一律不带。
    const response = await fetchImpl(current.toString(), { signal, redirect: 'manual' });
    if (!isRedirectStatus(response.status)) return { ok: true, response };
    const location = response.headers.get('location');
    await discardResponseBody(response);
    if (location === null || location.trim() === '') {
      return { ok: false, message: '重定向被拒绝：HTTP ' + String(response.status) + ' 响应缺少 Location' };
    }
    if (redirects >= policy.maxRedirects) {
      return {
        ok: false,
        message: '重定向被拒绝：超过最大重定向次数 ' + String(policy.maxRedirects) + ' 跳',
      };
    }
    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      return { ok: false, message: '重定向被拒绝：Location 不是合法 URL' };
    }
    if (next.protocol !== 'http:' && next.protocol !== 'https:') {
      return { ok: false, message: '重定向被拒绝：不支持的协议 ' + next.protocol + '（只允许 http/https）' };
    }
    if (next.username !== '' || next.password !== '') {
      return { ok: false, message: '重定向被拒绝：目标 URL 内嵌凭据' };
    }
    // R36 S2：https → http 降级一律拒绝（不受 allowedRedirectOrigins /
    // allowPrivateRedirects 放宽）。必须在 new URL(location, current) 之后判：
    // 相对 / 协议相对 Location 继承当前 https scheme，不会误报；http 初始 → https
    // 升级允许，http 初始的同源路径保持原语义。message 不带 Location 原文/凭据。
    if (current.protocol === 'https:' && next.protocol === 'http:') {
      return {
        ok: false,
        message: '重定向被拒绝：禁止从 https 降级到 http（目标主机 ' + next.hostname + '）',
      };
    }
    if (next.origin !== initial.origin) {
      const targetCheck = await checkCrossOriginRedirectTarget(next, policy, signal);
      if (!targetCheck.ok) return targetCheck;
    }
    redirects += 1;
    current = next;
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
  const redirectPolicy = normalizeRedirectPolicy(req.redirectPolicy);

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

    const fetched = await fetchWithRedirectPolicy(fetchImpl, url, controller.signal, redirectPolicy);
    if (!fetched.ok) {
      // 重定向策略拒绝：不可重试的源/配置问题（message 已含「重定向」）。
      return { ok: false, reason: 'config', message: fetched.message };
    }
    const res = fetched.response;
    if (!res.ok) {
      await discardResponseBody(res);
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
