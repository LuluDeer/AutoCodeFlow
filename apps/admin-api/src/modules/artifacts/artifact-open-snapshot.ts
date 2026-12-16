import { Logger } from "@nestjs/common";
import * as crypto from "crypto";
import * as fs from "fs";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";

/**
 * P2-2（本轮）：`openArtifact` 的**单次 open(fd) 快照**。
 *
 * ## 旧行为（TOCTOU）
 * `existsSync(full)` → `statSync(full).size` → `hashFile(full)`（按路径
 * `createReadStream`）→ `createResponseReadStream(full)`（再按路径 open 一次），
 * 四次都按**路径**访问。路径在任意两次之间被 rename 覆盖（本模块的发布方式
 * 就是 tmp + rename，重传同名产物即触发）时，`fileSize` / `sha256` / 实际下发
 * 的字节流可能来自**三个不同版本**：Content-Length 与 X-SHA256 描述的是旧文件，
 * 客户端收到的却是新文件——完整性校验失败，且失败原因完全不可见。
 *
 * ## 现在
 * 只 `fs.promises.open(full, "r")` 一次，之后 size / sha256 / 流**全部**从
 * 同一个 fd 读：
 *   - `handle.stat()`（fstat）取 inode 元数据；
 *   - `handle.read(..., position)`（pread）流式算 sha256，不改 fd 的读写位置；
 *   - `handle.createReadStream({ start: 0 })` 让响应流也复用该 fd。
 * 路径在 open 之后怎么变都影响不到这次下载——这正是 rename 原子发布下的
 * 「下载到的是某一个完整版本」语义。
 *
 * ## 所有权与 fd 泄漏
 * `createReadStream` 成功即把 fd 的所有权交给流（`autoClose` 默认 true：end /
 * error / destroy 时关闭），所以成功路径**不能**再 close。反之，在流建立之前
 * 的任何失败（stat/read 抛错、非普通文件）都必须在 catch 里显式 close，
 * 否则每次失败泄漏一个 fd。
 */

export interface ArtifactOpenSnapshot {
  /** 从**已打开**的 fd 读的响应流（调用方负责消费/销毁）。 */
  stream: fs.ReadStream;
  /** 与 sha256/流同一次读取的字节数（不是另一次 stat 的结果）。 */
  fileSize: number;
  sha256: string;
}

/** 流式哈希的分块大小（与 executor 侧 1 MiB 量级一致，64 KiB 足够摊薄 syscall）。 */
const HASH_CHUNK_BYTES = 64 * 1024;

/**
 * 「对调用方不可见」类错误 → 统一按「产物不存在」处理（404 而非 500）。
 *
 * 旧实现用 `existsSync` 预检：Node 对 EACCES/EPERM/ELOOP 一律返回 false，
 * 于是这些情况此前都是 404。改成直接 `open` 后必须保持同一对外语义（同时
 * 避免把「文件存在但不可读」泄漏成 500/可探测面）。
 */
function isMissingPathError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return (
    code === "ENOENT" ||
    code === "ENOTDIR" ||
    code === "EACCES" ||
    code === "EPERM" ||
    code === "ELOOP"
  );
}

/**
 * 用**同一个句柄**流式算 sha256：pread 显式传 position，不移动 fd 的当前位置，
 * 后续 `createReadStream({ start: 0 })` 必然从文件头开始。
 *
 * 返回 `bytes`（实际读到的字节数）而不是调用方另取一次 `stat().size`：size 与
 * hash 必须来自同一次读取，否则又回到「两个版本各说各话」的老问题。
 */
async function hashHandle(
  handle: fs.promises.FileHandle,
): Promise<{ sha256: string; bytes: number }> {
  const hash = crypto.createHash("sha256");
  const chunk = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
  let bytes = 0;
  for (;;) {
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, bytes);
    if (bytesRead === 0) break;
    hash.update(chunk.subarray(0, bytesRead));
    bytes += bytesRead;
  }
  return { sha256: hash.digest("hex"), bytes };
}

/**
 * 打开产物并返回「同一 fd 的 size/hash/流」快照。
 *
 * 失败语义：
 *  - 路径不存在（ENOENT/ENOTDIR）→ `ARTIFACT_NOT_FOUND`（404，与旧 existsSync 分支一致）；
 *  - 非普通文件（目录/FIFO/设备）→ `ARTIFACT_NOT_FOUND`（旧实现会在 hashFile
 *    阶段以 EISDIR 抛 500，这里给出诚实的 404，且句柄被关闭）；
 *  - 其它错误（EACCES、EIO…）→ 原样上抛（与旧 statSync/hashFile 一致）。
 */
export async function openArtifactSnapshot(
  full: string,
  logger: Pick<Logger, "warn">,
): Promise<ArtifactOpenSnapshot> {
  let handle: fs.promises.FileHandle;
  try {
    handle = await fs.promises.open(full, "r");
  } catch (err) {
    if (isMissingPathError(err)) {
      throw new AppError(ErrorCode.ARTIFACT_NOT_FOUND);
    }
    throw err;
  }

  let stream: fs.ReadStream | null = null;
  try {
    const st = await handle.stat();
    if (!st.isFile()) {
      throw new AppError(ErrorCode.ARTIFACT_NOT_FOUND);
    }

    const { sha256, bytes } = await hashHandle(handle);

    // 从这里开始 fd 归流所有（autoClose），成功路径不得再 close。
    const readStream = handle.createReadStream({ start: 0 });
    stream = readStream;
    // ARCH-008 / P1-2：响应下载流必须自带 error 监听（否则 ENOENT/EPIPE 会
    // 以 uncaughtException 冒到进程级，代价是整个实例 graceful shutdown）。
    // 语义与 common/utils/response-stream.util.ts 的 createResponseReadStream
    // 逐字一致：warn（带路径与错误）+ destroy（释放 fd），把进程级事故降级为
    // 单次下载失败。
    readStream.on("error", (err: Error) => {
      logger.warn(
        `Response stream failed for "${full}": ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      readStream.destroy();
    });

    return { stream: readStream, fileSize: bytes, sha256 };
  } catch (err) {
    // 流已建立 → 销毁即关闭 fd；否则显式 close，绝不泄漏。
    if (stream) stream.destroy();
    else await handle.close().catch((): undefined => undefined);
    throw err;
  }
}
