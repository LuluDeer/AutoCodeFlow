import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { AuditService, type AuditLogPayload } from "../audit/audit.service";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  STORAGE_BUCKET_IDS,
  STORAGE_CLEANUP_DEFAULT_OLDER_THAN_HOURS,
  STORAGE_CLEANUP_MAX_OLDER_THAN_HOURS,
  STORAGE_CLEANUP_MIN_OLDER_THAN_HOURS,
  STORAGE_SCAN_MAX_DEPTH,
  STORAGE_SCAN_MAX_FILES,
  type RuntimeOpsActorContext,
  type StorageBucketFootprint,
  type StorageBucketId,
  type StorageCleanupBucketResult,
  type StorageCleanupOptions,
  type StorageCleanupResult,
  type StorageFootprintSnapshot,
} from "./runtime-ops.types";

export interface StorageBucketSpec {
  id: StorageBucketId;
  label: string;
  description: string;
  dirPath: string;
}

export interface StorageHygieneServiceOptions {
  /** 允许的根基准目录列表（单测注入用；默认 os.tmpdir() 与 <cwd>/uploads）。 */
  allowedRoots?: readonly string[];
  /** 受控存储桶路径覆盖（单测注入用）。 */
  bucketPaths?: Partial<Record<StorageBucketId, string>>;
  maxDepth?: number;
  maxFilesPerBucket?: number;
  clock?: () => Date;
}

/** 绝不允许作为允许根目录或待清理目录的敏感路径段。 */
const FORBIDDEN_PATH_SEGMENTS: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  "migrations",
  "pgdata",
  "postgres",
  "postgresql",
  "mysql",
  "redis-data",
  "src",
  "dist",
  ".env",
]);

/** 绝不允许直接指向的系统根目录。 */
const FORBIDDEN_EXACT_DIRS: ReadonlySet<string> = new Set([
  "/",
  "/etc",
  "/usr",
  "/bin",
  "/sbin",
  "/var",
  "/opt",
  "/root",
  "/home",
  "/Users",
  "/System",
  "/Library",
  "/private",
  "/private/etc",
  "/private/var",
]);

/** 判断 `candidate` 是否严格位于 `root` 之内（排除与 root 相等本身）。 */
export function isStrictlyInsideDir(candidate: string, root: string): boolean {
  const normalizedRoot = path.resolve(root);
  const normalizedCandidate = path.resolve(candidate);
  if (normalizedCandidate === normalizedRoot) return false;
  const prefix = normalizedRoot.endsWith(path.sep)
    ? normalizedRoot
    : normalizedRoot + path.sep;
  return normalizedCandidate.startsWith(prefix);
}

/**
 * 将路径解析为 canonical 绝对路径：
 * - 路径已存在时直接使用 `fs.realpath`；
 * - 路径尚未创建时向上找到最近存在的祖先目录做 `fs.realpath`，再拼回剩余相对段。
 */
async function resolveCanonicalPath(rawPath: string): Promise<string> {
  const abs = path.resolve(rawPath);
  try {
    return await fs.realpath(abs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw err;
    }
  }

  const tailSegments: string[] = [];
  let cursor = abs;
  while (true) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      // 到达文件系统根
      return abs;
    }
    tailSegments.unshift(path.basename(cursor));
    cursor = parent;
    try {
      const realAncestor = await fs.realpath(cursor);
      return path.join(realAncestor, ...tailSegments);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
        throw err;
      }
    }
  }
}

function containsForbiddenSegment(canonicalPath: string): boolean {
  const segments = canonicalPath
    .split(path.sep)
    .map((s) => s.toLowerCase())
    .filter(Boolean);
  return segments.some((seg) => FORBIDDEN_PATH_SEGMENTS.has(seg));
}

function isForbiddenExactDir(canonicalPath: string): boolean {
  const normalized = path.resolve(canonicalPath);
  if (FORBIDDEN_EXACT_DIRS.has(normalized)) return true;
  const cwd = path.resolve(process.cwd());
  const home = path.resolve(os.homedir());
  return normalized === cwd || normalized === home;
}

function isValidBucketId(id: unknown): id is StorageBucketId {
  return (
    typeof id === "string" &&
    (STORAGE_BUCKET_IDS as readonly string[]).includes(id)
  );
}

/**
 * 安全存储占用扫描与确认门控清理服务。
 *
 * 安全不变量：
 * 1. **固定桶白名单**：调用方只能传受控 bucket ID，绝不接受任意文件路径；
 * 2. **Canonical `realpath` 根目录约束**：目标目录必须严格位于允许基准目录（如 `os.tmpdir()`、
 *    `<cwd>/uploads`）子路径之下，且排除源码/配置/数据库卷目录；
 * 3. **跳过全部符号链接**：所有遍历与删除均走 `lstat`，遇到 symlink 一律跳过，不跟随也不删除；
 * 4. **有界扫描**：最大深度 4、单桶最多扫描 5,000 个文件；
 * 5. **安全清理默认演练**：`dryRun` 默认 `true`，`olderThanHours` 最小 1 小时，`dryRun=false`
 *    必须显式 `confirm=true`，并完整写入审计日志。
 */
@Injectable()
export class StorageHygieneService {
  private readonly logger = new Logger(StorageHygieneService.name);
  private readonly maxDepth: number;
  private readonly maxFilesPerBucket: number;
  private readonly clock: () => Date;

  constructor(
    @Optional() private readonly configService?: ConfigService | null,
    @Optional() private readonly audit?: AuditService | null,
    @Optional() private readonly options?: StorageHygieneServiceOptions,
  ) {
    this.maxDepth = options?.maxDepth ?? STORAGE_SCAN_MAX_DEPTH;
    this.maxFilesPerBucket =
      options?.maxFilesPerBucket ?? STORAGE_SCAN_MAX_FILES;
    this.clock = options?.clock ?? (() => new Date());
  }

  /**
   * 扫描所有受控临时/缓存目录，返回分桶字节数、文件数与有界截断状态。
   */
  async getFootprint(): Promise<StorageFootprintSnapshot> {
    const specs = this.resolveBucketSpecs();
    const allowedRoots = await this.resolveCanonicalAllowedRoots();
    const buckets: StorageBucketFootprint[] = [];

    for (const spec of specs) {
      buckets.push(await this.scanBucket(spec, allowedRoots));
    }

    const totalBytes = buckets.reduce((sum, b) => sum + b.totalBytes, 0);
    const totalFiles = buckets.reduce((sum, b) => sum + b.fileCount, 0);

    return {
      scannedAt: this.clock().toISOString(),
      limits: {
        maxDepth: this.maxDepth,
        maxFilesPerBucket: this.maxFilesPerBucket,
      },
      totalBytes,
      totalFiles,
      buckets,
    };
  }

  /**
   * 对指定受控存储桶执行选择性清理（默认 `dryRun=true` 演练预览）。
   * 当 `dryRun=false` 时强制校验 `confirm=true`，并记录完整审计日志。
   */
  async cleanup(
    input: StorageCleanupOptions = {},
    actor?: RuntimeOpsActorContext,
  ): Promise<StorageCleanupResult> {
    const dryRun = input.dryRun !== false;
    if (!dryRun && input.confirm !== true) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "执行真实清理（dryRun=false）必须显式传入 confirm=true 确认",
      });
    }

    const olderThanHours =
      input.olderThanHours ?? STORAGE_CLEANUP_DEFAULT_OLDER_THAN_HOURS;
    if (
      !Number.isInteger(olderThanHours) ||
      olderThanHours < STORAGE_CLEANUP_MIN_OLDER_THAN_HOURS ||
      olderThanHours > STORAGE_CLEANUP_MAX_OLDER_THAN_HOURS
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `olderThanHours 必须为 ${STORAGE_CLEANUP_MIN_OLDER_THAN_HOURS} 至 ${STORAGE_CLEANUP_MAX_OLDER_THAN_HOURS} 之间的整数`,
      });
    }

    const requestedBuckets: StorageBucketId[] =
      input.buckets && input.buckets.length > 0
        ? this.validateRequestedBuckets(input.buckets)
        : [...STORAGE_BUCKET_IDS];

    const now = this.clock();
    const cutoffMs = now.getTime() - olderThanHours * 60 * 60 * 1000;
    const cutoffIso = new Date(cutoffMs).toISOString();

    const specMap = new Map(
      this.resolveBucketSpecs().map((spec) => [spec.id, spec]),
    );
    const allowedRoots = await this.resolveCanonicalAllowedRoots();
    const results: StorageCleanupBucketResult[] = [];

    for (const id of requestedBuckets) {
      const spec = specMap.get(id);
      if (!spec) continue;
      results.push(
        await this.cleanupBucket(spec, allowedRoots, cutoffMs, dryRun),
      );
    }

    const totalCandidateFiles = results.reduce(
      (sum, r) => sum + r.candidateFiles,
      0,
    );
    const totalCandidateBytes = results.reduce(
      (sum, r) => sum + r.candidateBytes,
      0,
    );
    const totalDeletedFiles = results.reduce(
      (sum, r) => sum + r.deletedFiles,
      0,
    );
    const totalReclaimedBytes = results.reduce(
      (sum, r) => sum + r.reclaimedBytes,
      0,
    );

    const summary: StorageCleanupResult = {
      executedAt: now.toISOString(),
      dryRun,
      olderThanHours,
      cutoffIso,
      requestedBuckets,
      totalCandidateFiles,
      totalCandidateBytes,
      totalDeletedFiles,
      totalReclaimedBytes,
      buckets: results,
    };

    await this.safeAudit({
      userId: actor?.userId,
      username: actor?.username,
      ip: actor?.ip,
      action: "runtime_ops.storage.cleanup",
      resource: "runtime_ops_storage",
      resourceId: requestedBuckets.join(","),
      detail: {
        dryRun,
        olderThanHours,
        cutoffIso,
        requestedBuckets,
        totalCandidateFiles,
        totalCandidateBytes,
        totalDeletedFiles,
        totalReclaimedBytes,
        bucketBreakdown: results.map((b) => ({
          id: b.id,
          contained: b.contained,
          candidateFiles: b.candidateFiles,
          deletedFiles: b.deletedFiles,
          reclaimedBytes: b.reclaimedBytes,
          skippedSymlinks: b.skippedSymlinks,
          errorCount: b.errors.length,
        })),
      },
    });

    return summary;
  }

  private validateRequestedBuckets(
    buckets: readonly StorageBucketId[],
  ): StorageBucketId[] {
    const deduped: StorageBucketId[] = [];
    const seen = new Set<StorageBucketId>();
    for (const item of buckets) {
      if (!isValidBucketId(item)) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: `未知存储桶标识：${String(item)}`,
        });
      }
      if (!seen.has(item)) {
        seen.add(item);
        deduped.push(item);
      }
    }
    return deduped;
  }

  private readConfigString(key: string): string | undefined {
    const val = this.configService?.get<string>(key);
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
    return undefined;
  }

  private resolveBucketSpecs(): StorageBucketSpec[] {
    const overrides = this.options?.bucketPaths;
    const uploadsRoot = path.join(process.cwd(), "uploads");

    const spillDir =
      overrides?.["agent-spill"] ??
      this.readConfigString("AGENT_SPILL_DIR") ??
      path.join(os.tmpdir(), "acf-agent-spill");

    const aiMediaDir =
      overrides?.["ai-media-cache"] ??
      this.readConfigString("RUNTIME_OPS_AI_MEDIA_CACHE_DIR") ??
      path.join(uploadsRoot, "ai-media");

    const packageUploadTmpDir =
      overrides?.["package-upload-tmp"] ??
      this.readConfigString("RUNTIME_OPS_UPLOAD_TMP_DIR") ??
      path.join(uploadsRoot, "executor-packages", "upload-tmp");

    const runtimeTempDir =
      overrides?.["runtime-temp"] ??
      this.readConfigString("RUNTIME_OPS_TEMP_DIR") ??
      path.join(os.tmpdir(), "acf-runtime-temp");

    return [
      {
        id: "agent-spill",
        label: "Agent 大输出溢写缓存",
        description: "超长工具输出落盘的临时溢写文件（可按保留小时数安全清理）",
        dirPath: spillDir,
      },
      {
        id: "ai-media-cache",
        label: "AI 媒体临时目录",
        description: "音视频分析与媒体处理的上传缓存文件",
        dirPath: aiMediaDir,
      },
      {
        id: "package-upload-tmp",
        label: "执行器包上传暂存区",
        description: "执行器安装包分片与上传中断残留的临时文件",
        dirPath: packageUploadTmpDir,
      },
      {
        id: "runtime-temp",
        label: "控制面临时工作缓存",
        description: "控制面运行时生成的临时导出与工作缓存目录",
        dirPath: runtimeTempDir,
      },
    ];
  }

  private async resolveCanonicalAllowedRoots(): Promise<string[]> {
    const rawRoots: string[] = [];
    if (this.options?.allowedRoots) {
      rawRoots.push(...this.options.allowedRoots);
    } else {
      rawRoots.push(os.tmpdir(), path.join(process.cwd(), "uploads"));
      const extraRaw = this.readConfigString(
        "RUNTIME_OPS_ALLOWED_STORAGE_ROOTS",
      );
      if (extraRaw) {
        for (const item of extraRaw.split(",")) {
          const trimmed = item.trim();
          if (trimmed && path.isAbsolute(trimmed)) {
            rawRoots.push(trimmed);
          }
        }
      }
    }

    const canonicalRoots: string[] = [];
    const seen = new Set<string>();
    for (const raw of rawRoots) {
      if (!raw || !path.isAbsolute(raw)) continue;
      try {
        const canonical = await resolveCanonicalPath(raw);
        if (isForbiddenExactDir(canonical)) continue;
        if (containsForbiddenSegment(canonical)) continue;
        if (!seen.has(canonical)) {
          seen.add(canonical);
          canonicalRoots.push(canonical);
        }
      } catch {
        // 无法解析的基准目录直接忽略（fail-closed）
      }
    }
    return canonicalRoots;
  }

  /**
   * 校验单个存储桶目录是否严格落在允许的 canonical 根目录内，且目录本身不是符号链接。
   */
  private async checkBucketContainment(
    dirPath: string,
    allowedRoots: readonly string[],
  ): Promise<{
    exists: boolean;
    contained: boolean;
    canonicalDir: string | null;
    error: string | null;
  }> {
    if (!dirPath || !path.isAbsolute(dirPath)) {
      return {
        exists: false,
        contained: false,
        canonicalDir: null,
        error: "目录路径必须是绝对路径",
      };
    }

    let exists = false;
    try {
      const lstat = await fs.lstat(dirPath);
      if (lstat.isSymbolicLink()) {
        return {
          exists: true,
          contained: false,
          canonicalDir: null,
          error: "目标目录为符号链接，已拒绝访问",
        };
      }
      if (!lstat.isDirectory()) {
        return {
          exists: true,
          contained: false,
          canonicalDir: null,
          error: "目标路径不是有效目录",
        };
      }
      exists = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
        exists = false;
      } else {
        return {
          exists: false,
          contained: false,
          canonicalDir: null,
          error: `无法读取目录状态：${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    let canonicalDir: string;
    try {
      canonicalDir = exists
        ? await fs.realpath(dirPath)
        : await resolveCanonicalPath(dirPath);
    } catch (err) {
      return {
        exists,
        contained: false,
        canonicalDir: null,
        error: `无法解析 canonical 路径：${err instanceof Error ? err.message : String(err)}`,
      };
    }

    if (
      isForbiddenExactDir(canonicalDir) ||
      containsForbiddenSegment(canonicalDir)
    ) {
      return {
        exists,
        contained: false,
        canonicalDir: null,
        error: "目标目录命中禁止访问的系统或代码目录保护规则",
      };
    }

    const insideAllowed = allowedRoots.some((root) =>
      isStrictlyInsideDir(canonicalDir, root),
    );
    if (!insideAllowed) {
      return {
        exists,
        contained: false,
        canonicalDir: null,
        error: "目标目录超出允许的受控临时/缓存根目录边界",
      };
    }

    return {
      exists,
      contained: true,
      canonicalDir,
      error: null,
    };
  }

  private async scanBucket(
    spec: StorageBucketSpec,
    allowedRoots: readonly string[],
  ): Promise<StorageBucketFootprint> {
    const check = await this.checkBucketContainment(spec.dirPath, allowedRoots);
    const base: StorageBucketFootprint = {
      id: spec.id,
      label: spec.label,
      description: spec.description,
      displayPath: check.canonicalDir ?? path.resolve(spec.dirPath),
      exists: check.exists,
      contained: check.contained,
      fileCount: 0,
      dirCount: 0,
      totalBytes: 0,
      oldestFileAt: null,
      newestFileAt: null,
      truncated: false,
      skippedSymlinks: 0,
      error: check.error,
    };

    if (!check.contained || !check.exists || !check.canonicalDir) {
      return base;
    }

    const rootDir = check.canonicalDir;
    let oldestMs: number | null = null;
    let newestMs: number | null = null;

    const walk = async (dir: string, depth: number): Promise<void> => {
      if (base.fileCount >= this.maxFilesPerBucket) {
        base.truncated = true;
        return;
      }

      let entries: string[];
      try {
        entries = await fs.readdir(dir);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
          base.error =
            base.error ??
            `读取目录失败：${err instanceof Error ? err.message : String(err)}`;
        }
        return;
      }

      for (const name of entries) {
        if (base.fileCount >= this.maxFilesPerBucket) {
          base.truncated = true;
          return;
        }
        const entryPath = path.join(dir, name);
        let stat: Awaited<ReturnType<typeof fs.lstat>>;
        try {
          stat = await fs.lstat(entryPath);
        } catch {
          continue;
        }

        if (stat.isSymbolicLink()) {
          base.skippedSymlinks += 1;
          continue;
        }

        if (stat.isDirectory()) {
          let realSub: string;
          try {
            realSub = await fs.realpath(entryPath);
          } catch {
            continue;
          }
          if (!isStrictlyInsideDir(realSub, rootDir)) {
            base.skippedSymlinks += 1;
            continue;
          }
          base.dirCount += 1;
          if (depth + 1 > this.maxDepth) {
            base.truncated = true;
            continue;
          }
          await walk(realSub, depth + 1);
          continue;
        }

        if (stat.isFile()) {
          base.fileCount += 1;
          base.totalBytes += stat.size;
          if (oldestMs === null || stat.mtimeMs < oldestMs) {
            oldestMs = stat.mtimeMs;
          }
          if (newestMs === null || stat.mtimeMs > newestMs) {
            newestMs = stat.mtimeMs;
          }
        }
      }
    };

    await walk(rootDir, 0);
    base.oldestFileAt =
      oldestMs !== null ? new Date(oldestMs).toISOString() : null;
    base.newestFileAt =
      newestMs !== null ? new Date(newestMs).toISOString() : null;
    return base;
  }

  private async cleanupBucket(
    spec: StorageBucketSpec,
    allowedRoots: readonly string[],
    cutoffMs: number,
    dryRun: boolean,
  ): Promise<StorageCleanupBucketResult> {
    const check = await this.checkBucketContainment(spec.dirPath, allowedRoots);
    const result: StorageCleanupBucketResult = {
      id: spec.id,
      label: spec.label,
      dryRun,
      exists: check.exists,
      contained: check.contained,
      candidateFiles: 0,
      candidateBytes: 0,
      deletedFiles: 0,
      reclaimedBytes: 0,
      removedEmptyDirs: 0,
      skippedSymlinks: 0,
      skippedRecentFiles: 0,
      truncated: false,
      errors: check.error ? [check.error] : [],
    };

    if (!check.contained || !check.exists || !check.canonicalDir) {
      return result;
    }

    const rootDir = check.canonicalDir;
    let scannedFiles = 0;
    const visitedSubDirs: Array<{ dir: string; depth: number }> = [];

    const walk = async (dir: string, depth: number): Promise<void> => {
      if (scannedFiles >= this.maxFilesPerBucket) {
        result.truncated = true;
        return;
      }

      let entries: string[];
      try {
        entries = await fs.readdir(dir);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
          result.errors.push(
            `读取目录失败：${err instanceof Error ? err.message : String(err)}`,
          );
        }
        return;
      }

      for (const name of entries) {
        if (scannedFiles >= this.maxFilesPerBucket) {
          result.truncated = true;
          return;
        }
        const entryPath = path.join(dir, name);
        let stat: Awaited<ReturnType<typeof fs.lstat>>;
        try {
          stat = await fs.lstat(entryPath);
        } catch {
          continue;
        }

        if (stat.isSymbolicLink()) {
          result.skippedSymlinks += 1;
          continue;
        }

        if (stat.isDirectory()) {
          let realSub: string;
          try {
            realSub = await fs.realpath(entryPath);
          } catch {
            continue;
          }
          if (!isStrictlyInsideDir(realSub, rootDir)) {
            result.skippedSymlinks += 1;
            continue;
          }
          if (depth + 1 > this.maxDepth) {
            result.truncated = true;
            continue;
          }
          visitedSubDirs.push({ dir: realSub, depth: depth + 1 });
          await walk(realSub, depth + 1);
          continue;
        }

        if (!stat.isFile()) continue;

        scannedFiles += 1;
        if (stat.mtimeMs > cutoffMs) {
          result.skippedRecentFiles += 1;
          continue;
        }

        result.candidateFiles += 1;
        result.candidateBytes += stat.size;

        if (!dryRun) {
          try {
            const parentReal = await fs.realpath(path.dirname(entryPath));
            const parentContained =
              parentReal === rootDir ||
              isStrictlyInsideDir(parentReal, rootDir);
            if (!parentContained) {
              result.skippedSymlinks += 1;
              continue;
            }
            const freshStat = await fs.lstat(entryPath);
            if (freshStat.isSymbolicLink() || !freshStat.isFile()) {
              result.skippedSymlinks += 1;
              continue;
            }
            await fs.unlink(entryPath);
            result.deletedFiles += 1;
            result.reclaimedBytes += freshStat.size;
          } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
              result.errors.push(
                `删除文件失败（${name}）：${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }
        }
      }
    };

    await walk(rootDir, 0);

    // 真实清理后，自底向上移除变空的子目录（绝不删除桶根目录本身）
    if (!dryRun && visitedSubDirs.length > 0) {
      visitedSubDirs.sort((a, b) => b.depth - a.depth);
      for (const item of visitedSubDirs) {
        if (!isStrictlyInsideDir(item.dir, rootDir)) continue;
        try {
          const remaining = await fs.readdir(item.dir);
          if (remaining.length === 0) {
            await fs.rmdir(item.dir);
            result.removedEmptyDirs += 1;
          }
        } catch {
          // 非空或并发已删除则安全忽略
        }
      }
    }

    return result;
  }

  private async safeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err) {
      this.logger.warn(
        `写入存储清理审计失败（action=${payload.action}）：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
