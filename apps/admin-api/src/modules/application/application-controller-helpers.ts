import * as fs from "fs";
import * as path from "path";
import { createHash } from "crypto";
import type { Logger } from "@nestjs/common";
import { readManifestFromZip } from "../../common/utils/zip-manifest.util";
import { firstLineOf } from "../../common/utils/execution-summary.util";

/**
 * Same-volume staging dir for the /applications/upload multer diskStorage.
 * Keeping it inside `uploads/` (the final landing dir is `uploads/packages`)
 * makes the final move an atomic rename on one filesystem instead of buffering
 * up to 200 MB in the Node heap. Mirrors executor-package's PACKAGE_UPLOAD_TMP_DIR.
 */
export const APP_UPLOAD_STAGING_DIR = path.join(
  process.cwd(),
  "uploads",
  ".app-upload-tmp",
);

/**
 * 应用包体积上限：`/applications/upload` 与「候选包 → 应用」同一口径
 * （multer FileInterceptor 的 limits 与转换路径的 stat.size 闸共用此值）。
 */
export const APP_PACKAGE_MAX_BYTES = 200 * 1024 * 1024;

/** ZIP 魔数（`PK\x03\x04`）——内容闸，与扩展名闸并列。 */
export const APP_ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

/**
 * 候选包 manifest.runtime 只认这些运行时（其余回落 python）。
 * 白名单而非透传：runtime 会进部署启动命令的分支选择，透传任意字符串等于
 * 把「用哪种解释器起进程」交给包内文本决定。
 */
export const CANDIDATE_RUNTIMES = new Set(["node", "python", "shell"]);

/** Read the first `count` bytes of the staged file without loading it all. */
export async function readHeadBytes(
  filePath: string,
  count: number,
): Promise<Buffer> {
  const handle = await fs.promises.open(filePath, "r");
  try {
    const buf = Buffer.alloc(count);
    const { bytesRead } = await handle.read(buf, 0, count, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * R5a: streaming SHA-256 of the staged package（内容寻址键）。与
 * readHeadBytes 同款句柄分块读——最大 200 MB 的包逐 1 MB 喂给哈希，
 * 从不整段进 Node 堆。
 */
export async function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  const handle = await fs.promises.open(filePath, "r");
  try {
    const chunk = Buffer.alloc(1024 * 1024);
    for (;;) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      hash.update(chunk.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}

/**
 * R5a: 把用户提供的原始文件名收敛成单个安全路径段：剥目录分量（两种分隔符
 * 都剥——旧版浏览器会上报完整 Windows 路径），只保留 [A-Za-z0-9._-]
 * （与旧扁平命名对表单 name 的清洗同一字符类），拆掉 `..` 连写，去掉前导
 * 点（express.static 默认 ignore dotfiles，点文件名会 404），超长截断且保住
 * 已通过上游校验的 `.zip` 后缀。产物直接进 URL 与磁盘路径。
 */
export function sanitizePackageFilename(originalname: string): string {
  const base = path.basename(originalname.replace(/\\/g, "/"));
  let cleaned = base.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/\.\.+/g, ".");
  cleaned = cleaned.replace(/^\.+/, "");
  if (!cleaned.toLowerCase().endsWith(".zip")) {
    cleaned = `${cleaned || "package"}.zip`;
  }
  if (cleaned.length > 120) cleaned = `${cleaned.slice(0, 116)}.zip`;
  return cleaned;
}

/**
 * P1-11 / R5a：从 zip 中读 manifest 并抽出回填字段（`/applications/upload`
 * 与「候选包 → 应用」共用同一份解析口径）。
 *
 * 容错语义：找不到 / 损坏 / 非法 JSON / 复杂 YAML 一律只 warn 并返回空对象
 * ——manifest 是增强不是闸门。`label` 只进日志，调用方须先经 `firstLineOf`
 * 归一（用户可控文本不得原样插值进日志）。
 */
export function readManifestFields(
  zipPath: string,
  label: string,
  logger: Logger,
): {
  manifest?: Record<string, unknown>;
  entrypoint?: string;
  runtime?: string;
} {
  try {
    const manifestText = readManifestFromZip(zipPath);
    if (!manifestText) return {};
    const parsed: unknown = JSON.parse(manifestText);
    if (!parsed || typeof parsed !== "object") return {};
    const manifest = parsed as Record<string, unknown>;
    const entrypoint =
      typeof manifest.entrypoint === "string" && manifest.entrypoint
        ? manifest.entrypoint
        : undefined;
    const runtime =
      typeof manifest.runtime === "string" && manifest.runtime
        ? manifest.runtime
        : undefined;
    logger.log(
      `Parsed manifest from ${label}: runtime=${firstLineOf(runtime ?? "-")} entrypoint=${firstLineOf(entrypoint ?? "-")}`,
    );
    return { manifest, entrypoint, runtime };
  } catch (err: unknown) {
    logger.warn(
      `zip manifest 解析失败（忽略，继续）: ${err instanceof Error ? err.message : String(err)}`,
    );
    return {};
  }
}

/**
 * P7d：候选包名 → 目标应用名。`sop-<slug>` 去前导 `sop-`，只留
 * `[A-Za-z0-9._-]`（与 `sanitizePackageFilename` 同一字符类，避免把
 * 包名里的路径/控制字符带进应用名），空则 `candidate-app`，并按
 * `applications.name` 的 100 字符上限截断。
 */
export function deriveApplicationName(
  packageName: string | null | undefined,
): string {
  const raw = typeof packageName === "string" ? packageName.trim() : "";
  const withoutPrefix = raw.toLowerCase().startsWith("sop-")
    ? raw.slice(4)
    : raw;
  const cleaned = withoutPrefix.replace(/[^A-Za-z0-9._-]/g, "");
  return (cleaned || "candidate-app").slice(0, 100);
}
