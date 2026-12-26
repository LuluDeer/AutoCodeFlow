import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Not } from "typeorm";
import type { Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AuditService } from "../../audit/audit.service";
import { Memory } from "../entities/memory.entity";
import { MemoryIngestExclusion } from "./entities/memory-ingest-exclusion.entity";
import { MemoryOrigin } from "./entities/memory-origin.entity";
import { isSessionIngestExcluded } from "./memory-ingest-gate";
import { MemoryProvenanceErrors } from "./memory-provenance.errors";
import {
  normalizeOrigins,
  originKey,
  wouldForget,
} from "./memory-provenance.util";

/** recordOrigin 的入参（来源会话 + 可选消息序号 + 来源类型/来源实体）。 */
export interface RecordOriginInput {
  sessionId: string;
  messageSeq?: number | null;
  sourceType: string;
  sourceId?: string | null;
}

/** 一条 origin 的对外视图（与 memory_origins 列一一对应）。 */
export interface MemoryOriginView {
  id: string;
  memoryId: string;
  sessionId: string;
  messageSeq: number | null;
  sourceType: string;
  sourceId: string | null;
  createdAt: Date;
}

export interface ForgetBySessionOptions {
  /** 只预览不写库（缺省 false）。 */
  dryRun?: boolean;
  /** 遗忘原因（≤500 字）。 */
  reason?: string | null;
}

/** forgetBySession 的返回契约。 */
export interface ForgetBySessionResult {
  dryRun: boolean;
  /** 命中的 origin 行数（规范化去重后）。 */
  matchedOrigins: number;
  /** 命中的 memoryId 清单（升序去重）。 */
  memoryIds: string[];
  /** 本次实际从非归档转为 archived 的记忆条数（重复调用 0）。 */
  forgotten: number;
  /** 该 sessionId 是否已被列入摄入排除（操作后状态）。 */
  excluded: boolean;
}

export interface MemoryIngestExclusionView {
  id: string;
  sessionId: string;
  reason: string | null;
  createdBy: string | null;
  createdAt: Date;
}

const SOURCE_TYPE_MAX = 32;
const SOURCE_ID_MAX = 128;
const REASON_MAX = 500;
const CREATED_BY_MAX = 128;

/**
 * Wave 21（w21-memory-provenance）· 记忆来源血缘与按源遗忘服务。
 *
 * - `recordOrigin`：在既有 memory 行之外，逐条记录「这条记忆从哪来」的
 *   origin 账本（同五元组幂等，重复调用只留一条）；
 * - `listOrigins`：按 memoryId 读全部 origin，供「从哪来」溯源；
 * - `forgetBySession`：按来源会话预览（dryRun）或执行遗忘 —— 把命中
 *   memoryId 对应的 memory 行从现有 `active` 态置为现有 `archived` 态
 *   （MemoryGovernanceStatus 的归档态，召回谓词已排除），并在
 *   `memory_ingest_exclusions` 写入唯一 sessionId 的排除记录；
 * - `isExcluded`：摄入前调用，返回该 sessionId 是否已被排除；
 * - `listExclusions`：GET /memory-provenance/exclusions 的读面。
 *
 * dryRun 分支只读不写：不调 memories.update，也不写 exclusions / 审计。
 */
@Injectable()
export class MemoryProvenanceService {
  private readonly logger = new Logger(MemoryProvenanceService.name);

  constructor(
    @InjectRepository(MemoryOrigin)
    private readonly origins: Repository<MemoryOrigin>,
    @InjectRepository(MemoryIngestExclusion)
    private readonly exclusions: Repository<MemoryIngestExclusion>,
    @InjectRepository(Memory)
    private readonly memories: Repository<Memory>,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /**
   * 记一条 memory origin。同一 (memoryId, sessionId, messageSeq, sourceType,
   * sourceId) 已存在时直接返回既有行（幂等，不重复插）。
   */
  async recordOrigin(
    memoryId: string,
    input: RecordOriginInput,
  ): Promise<MemoryOriginView> {
    const mid = this.requireText(memoryId, "memoryId");
    const sessionId = this.requireText(input?.sessionId, "sessionId");
    const sourceType = this.requireText(input?.sourceType, "sourceType");
    if (sourceType.length > SOURCE_TYPE_MAX) {
      throw MemoryProvenanceErrors.invalidInput(
        `sourceType 最长 ${SOURCE_TYPE_MAX} 个字符`,
      );
    }
    const messageSeq = this.normalizeMessageSeq(input?.messageSeq);
    const sourceId = this.normalizeOptionalText(
      input?.sourceId,
      "sourceId",
      SOURCE_ID_MAX,
    );
    const candidate = {
      memoryId: mid,
      sessionId,
      messageSeq,
      sourceType,
      sourceId,
    };
    const rows = await this.origins.find({ where: { memoryId: mid } });
    const key = originKey(candidate);
    const existing = rows.find((row) => originKey(row) === key);
    if (existing) return this.toOriginView(existing);
    const saved = await this.origins.save(this.origins.create(candidate));
    await this.writeAudit({
      action: "memory_provenance.origin_recorded",
      resource: "memory",
      resourceId: mid,
      detail: { sessionId, messageSeq, sourceType, sourceId },
    });
    return this.toOriginView(saved);
  }

  /** 按 memoryId 列全部 origin（规范化排序：memoryId→sessionId→messageSeq→…）。 */
  async listOrigins(
    memoryId: string,
    viewer?: AuthUser | null,
  ): Promise<MemoryOriginView[]> {
    void viewer;
    const mid = this.requireText(memoryId, "memoryId");
    const rows = await this.origins.find({ where: { memoryId: mid } });
    return normalizeOrigins(rows).map((row) => this.toOriginView(row));
  }

  /**
   * 按来源会话预览 / 执行遗忘。
   *
   * dryRun=true：只返回命中数 + 可删 memory 清单，绝不 update / delete / insert。
   * 非 dry：把命中 memory 的 status 置 archived（WHERE 带 `status <> 'archived'`
   * 状态条件，只对真正发生状态变化的行计数），写唯一 sessionId 的
   * memory_ingest_exclusions；同一 sessionId 再次调用不再写、forgotten=0。
   */
  async forgetBySession(
    sessionId: string,
    options: ForgetBySessionOptions = {},
    viewer?: AuthUser | null,
  ): Promise<ForgetBySessionResult> {
    const sid = this.requireText(sessionId, "sessionId");
    const dryRun = options?.dryRun === true;
    const reason = this.normalizeReason(options?.reason);
    const rows = await this.origins.find({ where: { sessionId: sid } });
    const normalized = normalizeOrigins(rows);
    const memoryIds = Array.from(wouldForget(normalized, sid)).sort();
    const matchedOrigins = normalized.length;
    const alreadyExcluded = await this.isExcluded(sid);

    if (dryRun) {
      return {
        dryRun: true,
        matchedOrigins,
        memoryIds,
        forgotten: 0,
        excluded: alreadyExcluded,
      };
    }
    if (alreadyExcluded) {
      return {
        dryRun: false,
        matchedOrigins,
        memoryIds,
        forgotten: 0,
        excluded: true,
      };
    }

    let forgotten = 0;
    if (memoryIds.length > 0) {
      const result = await this.memories.update(
        { id: In(memoryIds), status: Not("archived") },
        { status: "archived" },
      );
      forgotten = result?.affected ?? 0;
    }
    await this.exclusions.save(
      this.exclusions.create({
        sessionId: sid,
        reason,
        createdBy: this.actorOf(viewer),
      }),
    );
    await this.writeAudit({
      action: "memory_provenance.forget_by_session",
      resource: "memory_provenance",
      resourceId: sid,
      detail: { memoryIds, matchedOrigins, forgotten, reason },
    });
    return {
      dryRun: false,
      matchedOrigins,
      memoryIds,
      forgotten,
      excluded: true,
    };
  }

  /**
   * 摄入前调用：该 sessionId 是否已列入 memory_ingest_exclusions。
   *
   * 实现与摄入侧闸门共用 `isSessionIngestExcluded`（provenance/memory-ingest-gate.ts）：
   * 管理面读到的排除状态与摄入面拦不拦是同一份谓词。会话 id 非 uuid 时直接 false
   * （列是 uuid，畸形串只会换来 PG 22P02）。
   */
  async isExcluded(sessionId: string): Promise<boolean> {
    return isSessionIngestExcluded(
      this.exclusions.manager,
      sessionId,
      this.logger,
    );
  }

  /** 全部摄入排除记录（createdAt 倒序）。 */
  async listExclusions(
    viewer?: AuthUser | null,
  ): Promise<MemoryIngestExclusionView[]> {
    void viewer;
    const rows = await this.exclusions.find({
      order: { createdAt: "DESC" },
    });
    return rows.map((row) => this.toExclusionView(row));
  }

  // ── 内部 ──────────────────────────────────────────────────────────

  private requireText(value: unknown, label: string): string {
    const text = typeof value === "string" ? value.trim() : "";
    if (!text) {
      throw MemoryProvenanceErrors.invalidInput(`${label} 不能为空`);
    }
    return text;
  }

  private normalizeMessageSeq(value: unknown): number | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
      throw MemoryProvenanceErrors.invalidInput(
        "messageSeq 必须是非负整数或空",
      );
    }
    return value;
  }

  private normalizeOptionalText(
    value: unknown,
    label: string,
    max: number,
  ): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== "string") {
      throw MemoryProvenanceErrors.invalidInput(`${label} 必须是字符串`);
    }
    const text = value.trim();
    if (!text) return null;
    if (text.length > max) {
      throw MemoryProvenanceErrors.invalidInput(`${label} 最长 ${max} 个字符`);
    }
    return text;
  }

  private normalizeReason(value: unknown): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== "string") {
      throw MemoryProvenanceErrors.invalidInput("reason 必须是字符串");
    }
    const text = value.trim();
    if (!text) return null;
    if (text.length > REASON_MAX) {
      throw MemoryProvenanceErrors.invalidInput(
        `reason 最长 ${REASON_MAX} 个字符`,
      );
    }
    return text;
  }

  private actorOf(viewer: AuthUser | null | undefined): string | null {
    if (!viewer) return null;
    const username =
      typeof viewer.username === "string" ? viewer.username.trim() : "";
    const actor = username
      ? `user:${username}`
      : viewer.id !== undefined && viewer.id !== null
        ? `user:${viewer.id}`
        : "";
    return actor ? actor.slice(0, CREATED_BY_MAX) : null;
  }

  private toOriginView(row: MemoryOrigin): MemoryOriginView {
    return {
      id: row.id,
      memoryId: row.memoryId,
      sessionId: row.sessionId,
      messageSeq: row.messageSeq ?? null,
      sourceType: row.sourceType,
      sourceId: row.sourceId ?? null,
      createdAt: row.createdAt,
    };
  }

  private toExclusionView(
    row: MemoryIngestExclusion,
  ): MemoryIngestExclusionView {
    return {
      id: row.id,
      sessionId: row.sessionId,
      reason: row.reason ?? null,
      createdBy: row.createdBy ?? null,
      createdAt: row.createdAt,
    };
  }

  private async writeAudit(payload: {
    action: string;
    resource: string;
    resourceId?: string;
    detail?: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err: unknown) {
      this.logger.warn(
        `memory provenance audit write failed (fail-open): action=${payload.action} err=${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
