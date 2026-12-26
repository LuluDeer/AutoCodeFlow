import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Cron } from "@nestjs/schedule";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../common/utils/cron-guard.util";
import { AuditService } from "../audit/audit.service";
import { Memory } from "../memory/entities/memory.entity";
import type {
  MemoryConsolidationOperation,
  MemoryConsolidationRevision,
  MemoryConsolidationTriggerMode,
} from "./memory-consolidation-revision.entity";
import {
  buildContentPreview,
  MEMORY_CONSOLIDATION_LOCK_KEY,
  MEMORY_CONSOLIDATION_LOCK_SQL,
  MemoryConsolidationRevisionService,
} from "./memory-consolidation-revision.service";

/** 记忆衰减 / 自动整合 / 归档的阈值配置（默认值对齐参考口径）。 */
export interface MemoryConsolidateConfig {
  /** 超过多少分钟未访问才参与衰减（lastAccessedAt 为空回退 updatedAt）。 */
  idleMinutes: number;
  /** 近重复合并的内容相似度阈值（0..1，>= 命中）。 */
  similarityMerge: number;
  /** 每次 decay 的活力乘数。 */
  decayFactor: number;
  /** 活力 <= 该值的 active 记忆直接归档。 */
  archiveVitality: number;
  /** active 记忆数超过该值才触发近重复合并。 */
  maxActiveAtoms: number;
  /** GC 低 confidence（本仓以 importance 为代理）阈值：< 才进入 GC。 */
  gcMinConfidence: number;
  /** GC 的 idle 天数阈值：>= 才进入 GC。 */
  gcIdleDays: number;
}

/** 默认值（必须与需求口径一字不差；env / ConfigService 可覆盖）。 */
export const DEFAULT_MEMORY_CONSOLIDATE_CONFIG: Readonly<MemoryConsolidateConfig> =
  Object.freeze({
    idleMinutes: 30,
    similarityMerge: 0.85,
    decayFactor: 0.92,
    archiveVitality: 0.15,
    maxActiveAtoms: 300,
    gcMinConfidence: 0.55,
    gcIdleDays: 30,
  });

/** 便于既有命名习惯的别名。 */
export const MEMORY_CONSOLIDATE_DEFAULTS = DEFAULT_MEMORY_CONSOLIDATE_CONFIG;

/** 七个可覆盖配置对应的环境变量名。 */
export const MEMORY_CONSOLIDATE_ENV_KEYS: Record<
  keyof MemoryConsolidateConfig,
  string
> = {
  idleMinutes: "MEMORY_CONSOLIDATE_IDLE_MINUTES",
  similarityMerge: "MEMORY_CONSOLIDATE_SIMILARITY_MERGE",
  decayFactor: "MEMORY_CONSOLIDATE_DECAY_FACTOR",
  archiveVitality: "MEMORY_CONSOLIDATE_ARCHIVE_VITALITY",
  maxActiveAtoms: "MEMORY_CONSOLIDATE_MAX_ACTIVE_ATOMS",
  gcMinConfidence: "MEMORY_CONSOLIDATE_GC_MIN_CONFIDENCE",
  gcIdleDays: "MEMORY_CONSOLIDATE_GC_IDLE_DAYS",
};

const CONFIG_KEYS = Object.keys(
  MEMORY_CONSOLIDATE_ENV_KEYS,
) as (keyof MemoryConsolidateConfig)[];

export type MemoryConsolidateCandidateKind =
  "decay" | "archive_low_vitality" | "near_duplicate_merge" | "gc_archive";

/** 每条候选动作（dryRun 只产出候选、不改库；真跑同样回显）。 */
export interface MemoryConsolidateCandidate {
  kind: MemoryConsolidateCandidateKind;
  memoryId?: string;
  keepId?: string;
  dropId?: string;
  similarity?: number;
  vitalityBefore?: number;
  vitalityAfter?: number;
  vitality?: number;
  confidence?: number;
  idleDays?: number;
}

export interface MemoryConsolidateCounts {
  scanned: number;
  decayed: number;
  archivedLowVitality: number;
  merged: number;
  archivedGc: number;
  archived: number;
  activeBefore: number;
  activeAfter: number;
}

export interface MemoryConsolidateResult {
  dryRun: boolean;
  counts: MemoryConsolidateCounts;
  candidates: MemoryConsolidateCandidate[];
  config: MemoryConsolidateConfig;
  startedAt: string;
  finishedAt: string;
  revisionId?: string;
  revisionSeq?: number;
}

export interface MemoryConsolidateOptions {
  dryRun?: boolean;
  now?: Date;
  triggerMode?: MemoryConsolidationTriggerMode;
  actorUserId?: number | null;
  actorUsername?: string | null;
}

export interface MemoryDecayResult {
  dryRun: boolean;
  scanned: number;
  decayed: number;
  candidates: MemoryConsolidateCandidate[];
}

export interface MemoryConsolidateStatus {
  config: MemoryConsolidateConfig;
  lastResult: MemoryConsolidateResult | null;
}

/**
 * Wave 19 · W19-memory-consolidate · 记忆衰减、自动整合与归档。
 *
 * 全确定性、**绝不调 LLM**：
 *  - `decay()`：active 且过 idleMinutes 未访问的记忆 vitality *= decayFactor
 *    （一次调用一档，简单可重放；写回走带 `status='active'` 的条件 UPDATE）；
 *  - `consolidate({dryRun?})`：① active 中 vitality <= archiveVitality 的归档；
 *    ② active 数 > maxActiveAtoms 时对同员工同范围近重复（similarity >=
 *    similarityMerge）两两合并，保留高优先级者、低者 status=superseded 并
 *    设 supersededById 指向保留者（多轮合并自然成链）；③ confidence 低
 *    （本仓无 confidence 列，以 importance 作代理）且 idle 超 gcIdleDays 的
 *    active 归档。
 *
 * 关于「pin/confidence 高者」：memory 表没有 pin / confidence 列，不擅自加列。
 * 若行上带可选 pinned/pin 或 confidence 扩展字段则优先采用；否则 confidence
 * 以 importance 为代理，并列依次看 importance、accessCount、updatedAt 新者、
 * id 小者（确定性 tie-break）。
 */
@Injectable()
export class MemoryConsolidateService {
  private readonly logger = new Logger(MemoryConsolidateService.name);
  private lastResult: MemoryConsolidateResult | null = null;

  constructor(
    @InjectRepository(Memory)
    private readonly repo: Repository<Memory>,
    @Optional()
    private readonly configService: ConfigService | null = null,
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    private readonly revisionService: MemoryConsolidationRevisionService | null = null,
    @Optional()
    @InjectDataSource()
    private readonly dataSource: DataSource | null = null,
  ) {}

  // ---------------------------------------------------------------- 配置

  /** 有效配置：默认值 + ConfigService（`memory.consolidate.*` / env 名）覆盖。 */
  getConfig(): MemoryConsolidateConfig {
    const out = { ...DEFAULT_MEMORY_CONSOLIDATE_CONFIG };
    for (const key of CONFIG_KEYS) {
      const envKey = MEMORY_CONSOLIDATE_ENV_KEYS[key];
      const raw =
        this.configService?.get<number | string>(`memory.consolidate.${key}`) ??
        this.configService?.get<number | string>(envKey);
      if (raw === undefined || raw === null || raw === "") continue;
      const parsed = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isFinite(parsed) || parsed < 0) continue;
      if (
        (key === "similarityMerge" ||
          key === "archiveVitality" ||
          key === "gcMinConfidence") &&
        parsed > 1
      ) {
        continue;
      }
      if (key === "decayFactor" && (parsed <= 0 || parsed > 1)) continue;
      if (
        key === "idleMinutes" ||
        key === "maxActiveAtoms" ||
        key === "gcIdleDays"
      ) {
        out[key] = Math.trunc(parsed);
      } else {
        out[key] = parsed;
      }
    }
    return out;
  }

  /** GET /status：当前生效配置 + 本实例上次 consolidate 结果（不落库）。 */
  getStatus(): MemoryConsolidateStatus {
    return { config: this.getConfig(), lastResult: this.lastResult };
  }

  // ---------------------------------------------------------------- 衰减

  /**
   * 衰减一轮：active 且 idle 超过 idleMinutes 的每条 vitality 乘 decayFactor。
   * dryRun 只产出候选不写库；返回（含）被衰减条数与候选明细。
   */
  async decay(
    options: MemoryConsolidateOptions = {},
  ): Promise<MemoryDecayResult> {
    const cfg = this.getConfig();
    const now = options.now ?? new Date();
    const dryRun = options.dryRun === true;
    const rows = await this.repo.find({ where: { status: "active" } });
    const candidates: MemoryConsolidateCandidate[] = [];
    let decayed = 0;

    for (const row of rows) {
      if (!isBeyondIdleMinutes(row, now, cfg.idleMinutes)) continue;
      const before = normalizeVitality(row.vitality);
      const after = decayVitality(before, 1, cfg.decayFactor);
      if (Math.abs(after - before) < 1e-9) continue;

      if (!dryRun) {
        const res = await this.repo.update(
          { id: row.id, status: "active" },
          { vitality: after },
        );
        if ((res.affected ?? 0) === 0) continue;
      }

      decayed += 1;
      candidates.push({
        kind: "decay",
        memoryId: row.id,
        vitalityBefore: before,
        vitalityAfter: after,
      });
    }

    return { dryRun, scanned: rows.length, decayed, candidates };
  }

  // ---------------------------------------------------------------- 整合

  /**
   * 一次完整整合（确定性，无 LLM）：
   *  0. 先做一轮 decay（vitality 乘 decayFactor）；
   *  1. vitality <= archiveVitality 的 active → archived；
   *  2. active 数 > maxActiveAtoms 时按 near-duplicate 合并（similarity >=
   *     similarityMerge），保留高优先级者，低者 superseded 并设 supersededById；
   *  3. confidence < gcMinConfidence 且 idle >= gcIdleDays 的 active → archived。
   *
   * dryRun：只算不写库（repo.update 一次都不调），仍返回完整 counts/candidates，不落修订。
   * 非 dryRun：捕获全部变更前/后操作明细并在同事务（带 SAVEPOINT fail-safe）持久化版本修订。
   */
  async consolidate(
    options: MemoryConsolidateOptions = {},
  ): Promise<MemoryConsolidateResult> {
    const startedAt = new Date().toISOString();
    const cfg = this.getConfig();
    const now = options.now ?? new Date();
    const dryRun = options.dryRun === true;
    const triggerMode: MemoryConsolidationTriggerMode =
      options.triggerMode === "cron" ? "cron" : "manual";
    const actorUserId =
      typeof options.actorUserId === "number" ? options.actorUserId : null;
    const actorUsername =
      typeof options.actorUsername === "string" &&
      options.actorUsername.length > 0
        ? options.actorUsername
        : undefined;

    let counts: MemoryConsolidateCounts;
    let candidates: MemoryConsolidateCandidate[];
    let finishedAt: string;
    let savedRevision: MemoryConsolidationRevision | null = null;

    if (dryRun) {
      const pass = await this.executeConsolidatePass(this.repo, cfg, now, true);
      counts = pass.counts;
      candidates = pass.candidates;
      finishedAt = new Date().toISOString();
    } else if (this.dataSource) {
      const txOut = await this.dataSource.transaction(async (manager) => {
        await manager.query(MEMORY_CONSOLIDATION_LOCK_SQL, [
          MEMORY_CONSOLIDATION_LOCK_KEY,
        ]);
        const memoryRepo = manager.getRepository(Memory);
        const pass = await this.executeConsolidatePass(
          memoryRepo,
          cfg,
          now,
          false,
        );
        const txFinishedAt = new Date().toISOString();
        let revision: MemoryConsolidationRevision | null = null;
        if (this.revisionService) {
          revision =
            await this.revisionService.recordRevisionSafelyInTransaction(
              manager,
              {
                triggerMode,
                actorUserId,
                summary: {
                  counts: pass.counts,
                  config: cfg,
                  startedAt,
                  finishedAt: txFinishedAt,
                  operationCount: pass.operations.length,
                },
                operations: pass.operations,
              },
            );
        }
        return { pass, finishedAt: txFinishedAt, revision };
      });
      counts = txOut.pass.counts;
      candidates = txOut.pass.candidates;
      finishedAt = txOut.finishedAt;
      savedRevision = txOut.revision;
    } else {
      const pass = await this.executeConsolidatePass(
        this.repo,
        cfg,
        now,
        false,
      );
      counts = pass.counts;
      candidates = pass.candidates;
      finishedAt = new Date().toISOString();
      if (this.revisionService) {
        try {
          savedRevision = await this.revisionService.recordRevision({
            triggerMode,
            actorUserId,
            summary: {
              counts,
              config: cfg,
              startedAt,
              finishedAt,
              operationCount: pass.operations.length,
            },
            operations: pass.operations,
          });
        } catch (err: unknown) {
          this.logger.warn(
            `memory consolidation revision record failed (fail-safe): err=${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
    }

    const result: MemoryConsolidateResult = {
      dryRun,
      counts,
      candidates,
      config: cfg,
      startedAt,
      finishedAt,
      ...(savedRevision
        ? {
            revisionId: savedRevision.id,
            revisionSeq: Number(savedRevision.revisionSeq),
          }
        : {}),
    };
    this.lastResult = result;

    if (!dryRun) {
      await this.writeAudit({
        action: "memory_governance.memory_consolidate",
        resource: "memory",
        resourceId: savedRevision?.id,
        userId: actorUserId ?? undefined,
        username: actorUsername,
        detail: {
          counts,
          triggerMode,
          ...(savedRevision
            ? {
                revisionId: savedRevision.id,
                revisionSeq: Number(savedRevision.revisionSeq),
              }
            : {}),
        },
      });
    }
    return result;
  }

  private async executeConsolidatePass(
    memoryRepo: Repository<Memory>,
    cfg: MemoryConsolidateConfig,
    now: Date,
    dryRun: boolean,
  ): Promise<{
    counts: MemoryConsolidateCounts;
    candidates: MemoryConsolidateCandidate[];
    operations: MemoryConsolidationOperation[];
  }> {
    const rows = await memoryRepo.find({
      where: { status: "active" },
      order: { createdAt: "ASC", id: "ASC" },
    });

    const counts: MemoryConsolidateCounts = {
      scanned: rows.length,
      decayed: 0,
      archivedLowVitality: 0,
      merged: 0,
      archivedGc: 0,
      archived: 0,
      activeBefore: rows.length,
      activeAfter: rows.length,
    };
    const candidates: MemoryConsolidateCandidate[] = [];
    const operations: MemoryConsolidationOperation[] = [];

    const vitality = new Map<string, number>();
    const previewById = new Map<string, string>();
    const alive = new Set<string>();
    for (const row of rows) {
      vitality.set(row.id, normalizeVitality(row.vitality));
      previewById.set(row.id, buildContentPreview(row.content));
      alive.add(row.id);
    }

    // 0) 衰减：和 decay() 同一条公式；dryRun 只改内存模拟（不碰 row 原对象）。
    for (const row of rows) {
      if (!isBeyondIdleMinutes(row, now, cfg.idleMinutes)) continue;
      const before = vitality.get(row.id) ?? normalizeVitality(row.vitality);
      const after = decayVitality(before, 1, cfg.decayFactor);
      if (Math.abs(after - before) < 1e-9) continue;

      if (!dryRun) {
        const res = await memoryRepo.update(
          { id: row.id, status: "active" },
          { vitality: after },
        );
        if ((res.affected ?? 0) === 0) continue;
        const contentPreview = previewById.get(row.id) ?? "";
        const supersededById = row.supersededById ?? null;
        operations.push({
          memoryId: row.id,
          action: "decayed",
          before: {
            status: "active",
            vitality: before,
            supersededById,
            contentPreview,
          },
          after: {
            status: "active",
            vitality: after,
            supersededById,
            contentPreview,
          },
        });
      }

      vitality.set(row.id, after);
      counts.decayed += 1;
      candidates.push({
        kind: "decay",
        memoryId: row.id,
        vitalityBefore: before,
        vitalityAfter: after,
      });
    }

    // 1) 低 vitality 归档（阈值含等号）。
    for (const row of rows) {
      if (!alive.has(row.id)) continue;
      const current = vitality.get(row.id) ?? normalizeVitality(row.vitality);
      if (current > cfg.archiveVitality) continue;

      if (!dryRun) {
        const res = await memoryRepo.update(
          { id: row.id, status: "active" },
          { status: "archived" },
        );
        if ((res.affected ?? 0) === 0) continue;
        const contentPreview = previewById.get(row.id) ?? "";
        const supersededById = row.supersededById ?? null;
        operations.push({
          memoryId: row.id,
          action: "archived",
          before: {
            status: "active",
            vitality: current,
            supersededById,
            contentPreview,
          },
          after: {
            status: "archived",
            vitality: current,
            supersededById,
            contentPreview,
          },
        });
      }

      alive.delete(row.id);
      counts.archivedLowVitality += 1;
      candidates.push({
        kind: "archive_low_vitality",
        memoryId: row.id,
        vitality: current,
      });
    }

    // 2) 超 maxActiveAtoms：近重复合并，直到降到上限以内或无候选。
    while (alive.size > cfg.maxActiveAtoms) {
      const aliveRows = rows.filter((row) => alive.has(row.id));
      const pair = findBestNearDuplicatePair(aliveRows, cfg.similarityMerge);
      if (!pair) break;
      const roundedSimilarity = Number(pair.similarity.toFixed(4));

      if (!dryRun) {
        const res = await memoryRepo.update(
          { id: pair.drop.id, status: "active" },
          { status: "superseded", supersededById: pair.keep.id },
        );
        if ((res.affected ?? 0) === 0) break;
        const dropVitality =
          vitality.get(pair.drop.id) ?? normalizeVitality(pair.drop.vitality);
        const dropPreview = previewById.get(pair.drop.id) ?? "";
        const keepPreview = previewById.get(pair.keep.id) ?? "";
        operations.push({
          memoryId: pair.drop.id,
          action: "merged",
          before: {
            status: "active",
            vitality: dropVitality,
            supersededById: pair.drop.supersededById ?? null,
            contentPreview: dropPreview,
          },
          after: {
            status: "superseded",
            vitality: dropVitality,
            supersededById: pair.keep.id,
            contentPreview: dropPreview,
          },
          meta: {
            similarity: roundedSimilarity,
            keepId: pair.keep.id,
            keepContentPreview: keepPreview,
          },
        });
      }

      alive.delete(pair.drop.id);
      counts.merged += 1;
      candidates.push({
        kind: "near_duplicate_merge",
        keepId: pair.keep.id,
        dropId: pair.drop.id,
        similarity: roundedSimilarity,
      });
    }

    // 3) 低 confidence + idle 足够久的 active 归档（阈值：< 且 >=）。
    for (const row of rows) {
      if (!alive.has(row.id)) continue;
      const confidence = confidenceOf(row);
      if (confidence >= cfg.gcMinConfidence) continue;
      const idleDays = daysSince(activityAnchor(row), now);
      if (idleDays < cfg.gcIdleDays) continue;
      const roundedIdleDays = Number(idleDays.toFixed(2));

      if (!dryRun) {
        const res = await memoryRepo.update(
          { id: row.id, status: "active" },
          { status: "archived" },
        );
        if ((res.affected ?? 0) === 0) continue;
        const current = vitality.get(row.id) ?? normalizeVitality(row.vitality);
        const contentPreview = previewById.get(row.id) ?? "";
        const supersededById = row.supersededById ?? null;
        operations.push({
          memoryId: row.id,
          action: "gc",
          before: {
            status: "active",
            vitality: current,
            supersededById,
            contentPreview,
          },
          after: {
            status: "archived",
            vitality: current,
            supersededById,
            contentPreview,
          },
          meta: {
            confidence,
            idleDays: roundedIdleDays,
          },
        });
      }

      alive.delete(row.id);
      counts.archivedGc += 1;
      candidates.push({
        kind: "gc_archive",
        memoryId: row.id,
        confidence,
        idleDays: roundedIdleDays,
      });
    }

    counts.archived = counts.archivedLowVitality + counts.archivedGc;
    counts.activeAfter = alive.size;
    return { counts, candidates, operations };
  }

  // ---------------------------------------------------------------- 日 cron

  /** 每日 04:30 跑一次全量整合；多副本由 cron Leader 门禁收口（幂等可重跑）。 */
  @Cron("0 30 4 * * *")
  async handleDailyConsolidate(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) return;
    await guardedCron(
      "memory-consolidate.handleDailyConsolidate",
      this.logger,
      async () => {
        const result = await this.consolidate({ triggerMode: "cron" });
        const { archived, merged, decayed } = result.counts;
        if (archived + merged + decayed > 0) {
          this.logger.log(
            `memory consolidate: decayed=${decayed} archived=${archived} merged=${merged}`,
          );
        }
      },
    );
  }

  // ---------------------------------------------------------------- 审计旁路

  private async writeAudit(payload: {
    action: string;
    resource: string;
    resourceId?: string;
    userId?: number;
    username?: string;
    detail?: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err: unknown) {
      this.logger.warn(
        `memory consolidate audit write failed (fail-open): action=${payload.action} err=${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}

// -------------------------------------------------------------------- 纯函数

/** 一次 decay 后的 vitality（clamp [0,1]，6 位小数）。days 默认 1 = 一次调用一档。 */
export function decayVitality(
  vitality: number,
  days = 1,
  decayFactor: number = DEFAULT_MEMORY_CONSOLIDATE_CONFIG.decayFactor,
): number {
  const current = Number.isFinite(vitality) ? Math.max(0, vitality) : 0;
  const elapsed = Number.isFinite(days) ? Math.max(0, days) : 0;
  const factor = Number.isFinite(decayFactor)
    ? Math.min(1, Math.max(0, decayFactor))
    : DEFAULT_MEMORY_CONSOLIDATE_CONFIG.decayFactor;
  const next = current * Math.pow(factor, elapsed);
  return Number(Math.min(1, Math.max(0, next)).toFixed(6));
}

/** DB double precision 可能以字符串返回：归一成 0..1 的 number。 */
export function normalizeVitality(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 1;
  return Math.min(1, Math.max(0, n));
}

/** 记忆最后活动时间：lastAccessedAt -> updatedAt -> createdAt。 */
function activityAnchor(row: Memory): Date | null {
  const value = row.lastAccessedAt ?? row.updatedAt ?? row.createdAt;
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function daysSince(anchor: Date | null, now: Date): number {
  if (!anchor) return 0;
  return Math.max(0, (now.getTime() - anchor.getTime()) / 86_400_000);
}

/** 是否已超过 idleMinutes 未活动（无锚点按可衰减处理）。 */
function isBeyondIdleMinutes(
  row: Memory,
  now: Date,
  idleMinutes: number,
): boolean {
  const anchor = activityAnchor(row);
  if (!anchor) return true;
  return now.getTime() - anchor.getTime() >= idleMinutes * 60_000;
}

/** 可选扩展字段（当前 schema 无列）：pinned / pin 视为最高优先级。 */
function isPinnedRow(row: Memory): boolean {
  const raw = row as unknown as Record<string, unknown>;
  const value = raw.pinned ?? raw.pin;
  return value === true || value === 1 || value === "true";
}

/** confidence 代理：可选 confidence 字段优先，否则用 importance。 */
export function confidenceOf(row: Memory): number {
  const raw = row as unknown as Record<string, unknown>;
  if (raw.confidence !== undefined && raw.confidence !== null) {
    const n = Number(raw.confidence);
    if (Number.isFinite(n)) return n;
  }
  return toFiniteNumber(row.importance);
}

function toFiniteNumber(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function updatedAtMs(row: Memory): number {
  const value = row.updatedAt;
  if (!value) return 0;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? 0 : d.getTime();
}

/** 合并 keeper 优先级：pinned > confidence > importance > accessCount > updatedAt 新 > id 小。 */
function compareMergePriority(a: Memory, b: Memory): number {
  const ap = [
    isPinnedRow(a) ? 1 : 0,
    confidenceOf(a),
    toFiniteNumber(a.importance),
    toFiniteNumber(a.accessCount),
    updatedAtMs(a),
  ];
  const bp = [
    isPinnedRow(b) ? 1 : 0,
    confidenceOf(b),
    toFiniteNumber(b.importance),
    toFiniteNumber(b.accessCount),
    updatedAtMs(b),
  ];
  for (let i = 0; i < ap.length; i += 1) {
    if (ap[i] !== bp[i]) return ap[i] > bp[i] ? 1 : -1;
  }
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
}

interface MergePair {
  keep: Memory;
  drop: Memory;
  similarity: number;
}

function sameMergeGroup(a: Memory, b: Memory): boolean {
  return (
    a.employeeId === b.employeeId &&
    a.scope === b.scope &&
    (a.ownerUserId ?? null) === (b.ownerUserId ?? null) &&
    (a.teamId ?? null) === (b.teamId ?? null) &&
    (a.threadId ?? null) === (b.threadId ?? null)
  );
}

/**
 * 在 alive 行中找相似度最高的一对近重复（同员工同范围才比）。
 * 返回时 keep 为按优先级应保留者，drop 为应 supersede 的低优先级者。
 */
export function findBestNearDuplicatePair(
  rows: Memory[],
  threshold: number,
): MergePair | null {
  const ordered = [...rows].sort((a, b) => compareMergePriority(b, a));
  let best: MergePair | null = null;
  for (let i = 0; i < ordered.length; i += 1) {
    for (let j = i + 1; j < ordered.length; j += 1) {
      const a = ordered[i];
      const b = ordered[j];
      if (!sameMergeGroup(a, b)) continue;
      const similarity = memoryContentSimilarity(
        a.content ?? "",
        b.content ?? "",
      );
      if (similarity < threshold) continue;
      if (best && similarity <= best.similarity + 1e-12) continue;
      const aWins = compareMergePriority(a, b) >= 0;
      best = {
        keep: aWins ? a : b,
        drop: aWins ? b : a,
        similarity,
      };
    }
  }
  return best;
}

/** 文本相似度：token Jaccard 与 char-bigram Jaccard 取大（对中文更稳，不调模型）。 */
export function memoryContentSimilarity(a: string, b: string): number {
  return Math.max(
    jaccard(tokenize(a), tokenize(b)),
    jaccard(charBigrams(a), charBigrams(b)),
  );
}

function tokenize(content: string): Set<string> {
  const lower = content.toLowerCase();
  const tokens = new Set<string>();
  const parts = lower.split(/[^a-z0-9\u4e00-\u9fff]+/).filter(Boolean);
  for (const part of parts) {
    tokens.add(part);
    if (/[\u4e00-\u9fff]/.test(part)) {
      for (const ch of part) tokens.add(ch);
    }
  }
  return tokens;
}

function charBigrams(content: string): Set<string> {
  const s = content.toLowerCase().replace(/\s+/g, "");
  if (s.length < 2) return new Set(s ? [s] : []);
  const grams = new Set<string>();
  for (let i = 0; i < s.length - 1; i += 1) grams.add(s.slice(i, i + 2));
  return grams;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return intersection / union;
}
