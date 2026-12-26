/**
 * N10 workbench 大字段 blob 后端。
 *
 * 复用 task/log-storage 的 S3LogStorage：driver≠s3 时 fromConfig 返回 null，
 * 这里退回进程内内存替身，接口逐字一致，不新起外部系统。S3 侧的对象 key 由
 * S3LogStorage.objectKey 统一派生，逻辑 blobKey（part:<id>:<field>）只出现在
 * BlobRef 与本层对外契约里。
 */
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import { getEnvVar } from "../../config/env";
import { S3LogStorage } from "../task/log-storage/s3-log-storage";
import type { BlobRef } from "./part-model";

/** 无 S3 回落内存存储的默认总字节预算（64 MiB）。 */
export const WORKBENCH_BLOB_MEMORY_MAX_BYTES_DEFAULT = 64 * 1024 * 1024;
/** 可选 DI 令牌：用于测试或定制部署覆写内存 blob 字节预算。 */
export const WORKBENCH_BLOB_MEMORY_MAX_BYTES_TOKEN = Symbol(
  "WORKBENCH_BLOB_MEMORY_MAX_BYTES",
);

export interface WorkbenchBlobStoreLike {
  put(blobKey: string, content: string, mimeType?: string): Promise<BlobRef>;
  get(blobKey: string): Promise<string>;
  remove(blobKey: string): Promise<void>;
}

interface MemoryBlobEntry {
  content: string;
  byteLength: number;
  mimeType?: string;
}

function parsePositiveBytes(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
}

function resolveMaxMemoryBytes(
  config: ConfigService,
  override?: number,
): number {
  return (
    parsePositiveBytes(override) ??
    parsePositiveBytes(config?.get?.("workbench.blobMemoryMaxBytes")) ??
    parsePositiveBytes(config?.get?.("WORKBENCH_BLOB_MEMORY_MAX_BYTES")) ??
    parsePositiveBytes(getEnvVar("WORKBENCH_BLOB_MEMORY_MAX_BYTES")) ??
    WORKBENCH_BLOB_MEMORY_MAX_BYTES_DEFAULT
  );
}

@Injectable()
export class WorkbenchBlobStore implements WorkbenchBlobStoreLike {
  private readonly logger = new Logger(WorkbenchBlobStore.name);
  private readonly s3: S3LogStorage | null;
  readonly maxMemoryBytes: number;
  private memoryBytes = 0;
  private readonly memory = new Map<string, MemoryBlobEntry>();

  constructor(
    config: ConfigService,
    @Optional()
    @Inject(WORKBENCH_BLOB_MEMORY_MAX_BYTES_TOKEN)
    maxMemoryBytes?: number,
  ) {
    this.s3 = S3LogStorage.fromConfig(config as never);
    this.maxMemoryBytes = resolveMaxMemoryBytes(config, maxMemoryBytes);
  }

  /** 当前内存回落缓存占用的总 UTF-8 字节数（诊断口径）。 */
  get currentMemoryBytes(): number {
    return this.memoryBytes;
  }

  /** 当前内存回落缓存条数（诊断口径）。 */
  get currentMemoryCount(): number {
    return this.memory.size;
  }

  async put(
    blobKey: string,
    content: string,
    mimeType?: string,
  ): Promise<BlobRef> {
    const byteLength = Buffer.byteLength(content, "utf8");
    if (this.s3) {
      await this.s3.put(blobKey, content);
    } else {
      this.putMemory(blobKey, content, byteLength, mimeType);
    }
    return {
      blobKey,
      byteLength,
      ...(mimeType ? { mimeType } : {}),
    };
  }

  async get(blobKey: string): Promise<string> {
    if (this.s3) {
      return this.s3.get(this.s3.objectKey(blobKey));
    }
    const hit = this.memory.get(blobKey);
    if (!hit) {
      throw new Error(`工作台分片不存在：${blobKey}`);
    }
    // LRU 刷新：命中读取时把键移至队尾，保护热分片不被最先淘汰。
    this.memory.delete(blobKey);
    this.memory.set(blobKey, hit);
    return hit.content;
  }

  async remove(blobKey: string): Promise<void> {
    if (this.s3) {
      await this.s3.remove(this.s3.objectKey(blobKey));
      return;
    }
    const existing = this.memory.get(blobKey);
    if (existing) {
      this.memoryBytes = Math.max(0, this.memoryBytes - existing.byteLength);
      this.memory.delete(blobKey);
    }
  }

  private putMemory(
    blobKey: string,
    content: string,
    byteLength: number,
    mimeType?: string,
  ): void {
    const existing = this.memory.get(blobKey);
    if (existing) {
      this.memoryBytes = Math.max(0, this.memoryBytes - existing.byteLength);
      this.memory.delete(blobKey);
    }
    if (byteLength > this.maxMemoryBytes) {
      this.logger.warn(
        `工作台内存分片超出预算（${byteLength} > ${this.maxMemoryBytes} bytes），跳过本地缓存：${blobKey}`,
      );
      return;
    }
    while (
      this.memoryBytes + byteLength > this.maxMemoryBytes &&
      this.memory.size > 0
    ) {
      const oldestKey = this.memory.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.memory.get(oldestKey);
      this.memory.delete(oldestKey);
      if (oldest) {
        this.memoryBytes = Math.max(0, this.memoryBytes - oldest.byteLength);
      }
    }
    this.memory.set(blobKey, {
      content,
      byteLength,
      ...(mimeType ? { mimeType } : {}),
    });
    this.memoryBytes += byteLength;
  }
}
