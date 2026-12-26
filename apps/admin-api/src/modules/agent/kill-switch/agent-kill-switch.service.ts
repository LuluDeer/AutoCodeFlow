import { Injectable, Logger, OnModuleInit, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AuditService } from "../../audit/audit.service";
import { RuntimeKillSwitch } from "./entities/runtime-kill-switch.entity";
import { KillSwitchCacheSyncService } from "./kill-switch-cache-sync.service";
import { killSwitchError } from "./kill-switch.errors";

export type KillSwitchScope = "global" | "project";

/** 单个闸状态的对外视图（global 与 projects[] 共用前三字段）。 */
export interface KillSwitchStateEntry {
  paused: boolean;
  reason: string;
  by: string;
  at: string;
}

/** 项目级闸状态：多一个 scopeId。 */
export interface KillSwitchProjectState extends KillSwitchStateEntry {
  scopeId: string;
}

/** `getState()` 的返回形状。 */
export interface KillSwitchState {
  global: KillSwitchStateEntry | null;
  projects: KillSwitchProjectState[];
}

/** `checkRuntimeAllowed()` 的返回形状。 */
export interface KillSwitchRuntimeCheckResult {
  allowed: boolean;
  /** 命中停机闸的作用域标识（`global` 或 `project:<id>`）。 */
  scope?: string;
  /** 拉闸原因。 */
  reason?: string;
  /** 拉闸时间（ISO 8601）。 */
  pausedAt?: string;
}

/** `getActiveSnapshot()` 的返回形状：仅含当前生效（paused=true）的停机闸摘要。 */
export interface KillSwitchActiveSnapshot {
  /** 是否存在任一生效停机闸（全局或任一项目）。 */
  anyActive: boolean;
  /** 全局停机闸是否处于生效态。 */
  globalPaused: boolean;
  /** 全局生效拉闸详情；未拉闸时为 null。 */
  global: KillSwitchStateEntry | null;
  /** 当前处于拉闸态的项目列表（按 scopeId 升序）。 */
  activeProjects: KillSwitchProjectState[];
  /** 当前处于拉闸态的项目数。 */
  activeProjectCount: number;
  /** 本次快照采样时间（ISO 8601）。 */
  checkedAt: string;
}

/** `setSwitch()` 的输入。scope 省略时默认 global；只给 scopeId 时视为 project。 */
export interface SetKillSwitchInput {
  scope?: KillSwitchScope;
  scopeId?: string | null;
  paused: boolean;
  reason: string;
}

export const KILL_SWITCH_AUDIT_RESOURCE = "agent_kill_switch";
export const KILL_SWITCH_SET_AUDIT_ACTION = "agent.kill_switch.set";
export const KILL_SWITCH_RESUME_AUDIT_ACTION = "agent.kill_switch.resume";

/** 热路径本地内存缓存 TTL（毫秒）：兼顾零 DB 压力与多实例兜底时效。 */
export const KILL_SWITCH_CACHE_TTL_MS = 2_000;

const MAX_SCOPE_ID_LENGTH = 128;
const MAX_REASON_LENGTH = 500;
const MAX_BY_LENGTH = 128;
const MAX_CACHE_ENTRIES = 1_000;
const DEFAULT_RESUME_REASON = "手动恢复";

/** 统一缓存键口径：`global` 或 `project:<id>`。 */
export function killSwitchCacheKey(
  scope: KillSwitchScope,
  scopeId?: string | null,
): string {
  if (scope === "global") return "global";
  const id = (scopeId ?? "").trim();
  return id ? `project:${id}` : "global";
}

interface CachedSwitchEntry {
  entry: KillSwitchStateEntry | null;
  expiresAt: number;
}

interface CachedSnapshotEntry {
  snapshot: KillSwitchActiveSnapshot;
  expiresAt: number;
}

interface ActiveRowsIndex {
  global: KillSwitchStateEntry | null;
  projects: Map<string, KillSwitchStateEntry>;
  snapshot: KillSwitchActiveSnapshot;
}

/**
 * Agent 全局/项目级紧急停机闸（含 2s TTL 内存缓存 + 可选 Redis Pub/Sub 跨实例失效）。
 *
 * 读路径 `checkRuntimeAllowed(projectId?)` / `assertRuntimeAllowed(projectId?)` /
 * `isPaused(scope?, scopeId?)` 供 runtime、controller、trigger、subagent 热路径调用：
 *   - 优先查进程内 2s TTL 缓存（按 `global` 和 `project:<id>` 键控），命中零 DB 压力；
 *   - global 闸 **优先**：global 拉闸时立即熔断所有项目；
 *   - 并发 cache miss 合并为单次 DB 查询，并用 generation 防止读写交错导致的旧值回填。
 *
 * 写路径 `setSwitch` / `pause` / `resume` 用单条 `INSERT ... ON CONFLICT ("scope","scopeId")
 * DO UPDATE` 落库后立刻清理本地缓存，并通过可选的 `KillSwitchCacheSyncService`
 * 向 Redis Pub/Sub 广播失效（fail-open，不可用时退化为 2s TTL 兜底）。
 */
@Injectable()
export class AgentKillSwitchService implements OnModuleInit {
  private readonly logger = new Logger(AgentKillSwitchService.name);
  private readonly cache = new Map<string, CachedSwitchEntry>();
  private snapshotCache: CachedSnapshotEntry | null = null;
  private cacheGeneration = 0;
  private inflightActiveLoad: Promise<RuntimeKillSwitch[]> | null = null;

  constructor(
    @InjectRepository(RuntimeKillSwitch)
    private readonly repo: Repository<RuntimeKillSwitch>,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    private readonly cacheSync: KillSwitchCacheSyncService | null = null,
  ) {}

  onModuleInit(): void {
    this.cacheSync?.bindHandlers({
      onEvict: (key) => this.invalidateLocalCache(key),
      onFlush: () => this.clearLocalCache(),
    });
  }

  /**
   * 当前闸状态：global 为 null 表示从未设置过全局闸（不是「没暂停」——
   * 调用方应看 paused 字段）；projects 含所有出现过的 project 行（含已恢复的）。
   */
  async getState(): Promise<KillSwitchState> {
    const rows = await this.repo.find({
      order: { scope: "ASC", scopeId: "ASC" },
    });
    let global: KillSwitchStateEntry | null = null;
    const projects: KillSwitchProjectState[] = [];
    for (const row of rows) {
      if (row.scope === "global") {
        if (global === null) global = this.toEntry(row);
      } else if (row.scope === "project") {
        projects.push({
          scopeId: row.scopeId ?? "",
          ...this.toEntry(row),
        });
      }
    }
    projects.sort((a, b) => a.scopeId.localeCompare(b.scopeId));
    return { global, projects };
  }

  /**
   * 批量活跃拉闸摘要（带 2s TTL 缓存），仅含当前生效（paused=true）的全局与项目闸，
   * 供管理台顶部红条实时展示。
   */
  async getActiveSnapshot(): Promise<KillSwitchActiveSnapshot> {
    const now = Date.now();
    if (this.snapshotCache && now < this.snapshotCache.expiresAt) {
      return this.cloneSnapshot(this.snapshotCache.snapshot);
    }
    const index = await this.refreshActiveCache();
    return this.cloneSnapshot(index.snapshot);
  }

  /**
   * 运行时热路径闸门判定：
   *   - global 拉闸 → `{ allowed: false, scope: "global", reason, pausedAt }`
   *   - 指定 projectId 拉闸 → `{ allowed: false, scope: "project:<id>", reason, pausedAt }`
   *   - 均未拉闸 → `{ allowed: true }`
   *
   * 优先命中 2s TTL 进程内缓存，热路径零 DB 压力；底层 DB 读取失败时如实抛错。
   */
  async checkRuntimeAllowed(
    projectId?: string | null,
  ): Promise<KillSwitchRuntimeCheckResult> {
    const normalizedProjectId =
      typeof projectId === "string" ? projectId.trim() : "";
    const now = Date.now();

    const cachedGlobal = this.readCached("global", now);
    if (cachedGlobal !== undefined) {
      if (cachedGlobal?.paused === true) {
        return this.blockedResult("global", cachedGlobal);
      }
      if (!normalizedProjectId) {
        return { allowed: true };
      }
      const projectKey = killSwitchCacheKey("project", normalizedProjectId);
      const cachedProject = this.readCached(projectKey, now);
      if (cachedProject !== undefined) {
        return cachedProject?.paused === true
          ? this.blockedResult(projectKey, cachedProject)
          : { allowed: true };
      }
    }

    const index = await this.refreshActiveCache(
      normalizedProjectId || undefined,
    );
    if (index.global?.paused === true) {
      return this.blockedResult("global", index.global);
    }
    if (normalizedProjectId) {
      const projectEntry = index.projects.get(normalizedProjectId);
      if (projectEntry?.paused === true) {
        return this.blockedResult(
          killSwitchCacheKey("project", normalizedProjectId),
          projectEntry,
        );
      }
    }
    return { allowed: true };
  }

  /**
   * 便捷硬熔断闸门：命中停机闸时直接抛 503 AppError（`KILL_SWITCH_ACTIVE`）。
   */
  async assertRuntimeAllowed(projectId?: string | null): Promise<void> {
    const verdict = await this.checkRuntimeAllowed(projectId);
    if (!verdict.allowed) {
      throw killSwitchError("KILL_SWITCH_ACTIVE", {
        scope: verdict.scope ?? "global",
        reason: verdict.reason ?? "紧急停机闸已开启",
        pausedAt: verdict.pausedAt ?? "",
      });
    }
  }

  /**
   * 设置闸状态（upsert）。reason 必填（trim 后非空）。
   *
   * 语义：`paused:true` 拉闸；`paused:false` 等价于恢复（也可走 `pause()` / `resume()`）。
   * 落库后立刻清理本地缓存并广播 Redis 失效；写成功返回最新全量状态（与 getState() 同形）。
   */
  async setSwitch(
    input: SetKillSwitchInput,
    viewer: AuthUser,
  ): Promise<KillSwitchState> {
    const normalized = this.normalizeInput(input);
    const by = this.actorOf(viewer);
    await this.repo.upsert(
      {
        scope: normalized.scope,
        scopeId: normalized.scopeId,
        paused: normalized.paused,
        reason: normalized.reason,
        by,
      },
      {
        conflictPaths: ["scope", "scopeId"],
        skipUpdateIfNoValuesChanged: false,
      },
    );

    const cacheKey = killSwitchCacheKey(normalized.scope, normalized.scopeId);
    this.invalidateLocalCache(cacheKey);
    await this.cacheSync?.publishInvalidate(cacheKey);

    await this.writeAudit(viewer, KILL_SWITCH_SET_AUDIT_ACTION, {
      scope: normalized.scope,
      scopeId: normalized.scopeId || null,
      paused: normalized.paused,
      reason: normalized.reason,
    });
    return this.getState();
  }

  /**
   * 任一命中即 true（global 优先），复用 2s TTL 本地缓存与跨实例失效通道。
   */
  async isPaused(
    scope: KillSwitchScope = "global",
    scopeId?: string | null,
  ): Promise<boolean> {
    const targetProjectId = scope === "project" ? scopeId : null;
    const verdict = await this.checkRuntimeAllowed(targetProjectId);
    return !verdict.allowed;
  }

  /**
   * 拉闸（= setSwitch paused:true 的显式入口，与 resume() 对称）。
   */
  async pause(
    scope: KillSwitchScope,
    scopeId: string | null | undefined,
    viewer: AuthUser,
    reason: string,
  ): Promise<KillSwitchState> {
    return this.setSwitch(
      {
        scope,
        scopeId: scopeId ?? undefined,
        paused: true,
        reason,
      },
      viewer,
    );
  }

  /**
   * 恢复（= setSwitch paused:false 的显式入口）。默认原因「手动恢复」，
   * 调用方（POST /resume）可传自己的 reason。
   */
  async resume(
    scope: KillSwitchScope,
    scopeId: string | null | undefined,
    viewer: AuthUser,
    reason?: string,
  ): Promise<KillSwitchState> {
    return this.setSwitch(
      {
        scope,
        scopeId: scopeId ?? undefined,
        paused: false,
        reason: reason && reason.trim() ? reason.trim() : DEFAULT_RESUME_REASON,
      },
      viewer,
    );
  }

  /** 清理单个本地缓存键（`global` 或 `project:<id>`）；未传 key 时全清。 */
  invalidateLocalCache(key?: string): void {
    this.cacheGeneration += 1;
    this.inflightActiveLoad = null;
    this.snapshotCache = null;
    if (!key) {
      this.cache.clear();
      return;
    }
    this.cache.delete(key);
  }

  /** 清空全部本地停机闸缓存（供 Redis 重连自愈或单测使用）。 */
  clearLocalCache(): void {
    this.invalidateLocalCache();
  }

  // ── 内部 ──────────────────────────────────────────────────────────────

  private blockedResult(
    scope: string,
    entry: KillSwitchStateEntry,
  ): KillSwitchRuntimeCheckResult {
    return {
      allowed: false,
      scope,
      reason: entry.reason,
      pausedAt: entry.at,
    };
  }

  private readCached(
    key: string,
    now: number,
  ): KillSwitchStateEntry | null | undefined {
    const item = this.cache.get(key);
    if (!item) return undefined;
    if (now >= item.expiresAt) {
      this.cache.delete(key);
      return undefined;
    }
    return item.entry;
  }

  private writeCached(
    key: string,
    entry: KillSwitchStateEntry | null,
    expiresAt: number,
  ): void {
    if (this.cache.size >= MAX_CACHE_ENTRIES && !this.cache.has(key)) {
      this.evictStaleOrOldest(Date.now());
    }
    this.cache.set(key, { entry, expiresAt });
  }

  private evictStaleOrOldest(now: number): void {
    for (const [k, v] of this.cache.entries()) {
      if (now >= v.expiresAt) {
        this.cache.delete(k);
      }
    }
    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (typeof oldestKey === "string") {
        this.cache.delete(oldestKey);
      }
    }
  }

  private async loadActiveRows(): Promise<RuntimeKillSwitch[]> {
    if (!this.inflightActiveLoad) {
      const pending = this.repo
        .find({ where: { paused: true } })
        .finally(() => {
          if (this.inflightActiveLoad === pending) {
            this.inflightActiveLoad = null;
          }
        });
      this.inflightActiveLoad = pending;
    }
    return this.inflightActiveLoad;
  }

  private async refreshActiveCache(
    requestedProjectId?: string,
  ): Promise<ActiveRowsIndex> {
    const generation = this.cacheGeneration;
    const rows = await this.loadActiveRows();
    const now = Date.now();
    const checkedAt = new Date(now).toISOString();

    let globalEntry: KillSwitchStateEntry | null = null;
    const projectMap = new Map<string, KillSwitchStateEntry>();
    const activeProjects: KillSwitchProjectState[] = [];

    for (const row of rows) {
      if (row.paused !== true) continue;
      if (row.scope === "global") {
        if (globalEntry === null) {
          globalEntry = this.toEntry(row);
        }
      } else if (row.scope === "project") {
        const id = (row.scopeId ?? "").trim();
        if (!id || projectMap.has(id)) continue;
        const entry = this.toEntry(row);
        projectMap.set(id, entry);
        activeProjects.push({ scopeId: id, ...entry });
      }
    }
    activeProjects.sort((a, b) => a.scopeId.localeCompare(b.scopeId));

    const snapshot: KillSwitchActiveSnapshot = {
      anyActive: globalEntry !== null || activeProjects.length > 0,
      globalPaused: globalEntry !== null,
      global: globalEntry,
      activeProjects,
      activeProjectCount: activeProjects.length,
      checkedAt,
    };

    if (generation === this.cacheGeneration) {
      const expiresAt = now + KILL_SWITCH_CACHE_TTL_MS;
      for (const [cachedKey, cachedVal] of this.cache.entries()) {
        if (cachedKey.startsWith("project:") && cachedVal.entry?.paused) {
          const cachedId = cachedKey.slice("project:".length);
          if (!projectMap.has(cachedId)) {
            this.cache.delete(cachedKey);
          }
        }
      }
      this.writeCached("global", globalEntry, expiresAt);
      for (const [id, entry] of projectMap.entries()) {
        this.writeCached(killSwitchCacheKey("project", id), entry, expiresAt);
      }
      if (requestedProjectId && !projectMap.has(requestedProjectId)) {
        this.writeCached(
          killSwitchCacheKey("project", requestedProjectId),
          null,
          expiresAt,
        );
      }
      this.snapshotCache = { snapshot, expiresAt };
    }

    return { global: globalEntry, projects: projectMap, snapshot };
  }

  private cloneSnapshot(
    snapshot: KillSwitchActiveSnapshot,
  ): KillSwitchActiveSnapshot {
    return {
      ...snapshot,
      global: snapshot.global ? { ...snapshot.global } : null,
      activeProjects: snapshot.activeProjects.map((item) => ({ ...item })),
    };
  }

  private normalizeInput(input: SetKillSwitchInput): {
    scope: KillSwitchScope;
    scopeId: string;
    paused: boolean;
    reason: string;
  } {
    if (!input || typeof input !== "object") {
      throw killSwitchError("KILL_SWITCH_INVALID", {
        detail: "请求体不能为空",
      });
    }
    if (typeof input.paused !== "boolean") {
      throw killSwitchError("KILL_SWITCH_INVALID", {
        detail: "paused 必须是布尔值",
      });
    }
    if (typeof input.reason !== "string" || input.reason.trim().length === 0) {
      throw killSwitchError("KILL_SWITCH_INVALID", {
        detail: "reason 必填且不能为空",
      });
    }
    const reason = input.reason.trim();
    if (reason.length > MAX_REASON_LENGTH) {
      throw killSwitchError("KILL_SWITCH_INVALID", {
        detail: `reason 超过 ${MAX_REASON_LENGTH} 字符`,
      });
    }

    const rawScope = input.scope;
    if (
      rawScope !== undefined &&
      rawScope !== "global" &&
      rawScope !== "project"
    ) {
      throw killSwitchError("KILL_SWITCH_INVALID", {
        detail: "scope 仅支持 global 或 project",
      });
    }

    const rawScopeId =
      typeof input.scopeId === "string" ? input.scopeId.trim() : "";
    let scope: KillSwitchScope;
    if (rawScope === undefined) {
      scope = rawScopeId ? "project" : "global";
    } else {
      scope = rawScope;
    }

    if (scope === "global") {
      if (rawScopeId) {
        throw killSwitchError("KILL_SWITCH_INVALID", {
          detail: "scope=global 不接受 scopeId",
        });
      }
      // global 的 scopeId 归一为空串：PG 唯一约束对 NULL 互相不等，只有空串能挡重。
      return { scope, scopeId: "", paused: input.paused, reason };
    }

    if (!rawScopeId) {
      throw killSwitchError("KILL_SWITCH_INVALID", {
        detail: "scope=project 时 scopeId 必填",
      });
    }
    if (rawScopeId.length > MAX_SCOPE_ID_LENGTH) {
      throw killSwitchError("KILL_SWITCH_INVALID", {
        detail: `scopeId 超过 ${MAX_SCOPE_ID_LENGTH} 字符`,
      });
    }
    if (/[\u0000-\u001f\u007f]/.test(rawScopeId)) {
      throw killSwitchError("KILL_SWITCH_INVALID", {
        detail: "scopeId 含非法控制字符",
      });
    }
    return { scope, scopeId: rawScopeId, paused: input.paused, reason };
  }

  private toEntry(row: RuntimeKillSwitch): KillSwitchStateEntry {
    const at = row.updatedAt ?? row.createdAt;
    return {
      paused: row.paused === true,
      reason: row.reason ?? "",
      by: row.by ?? "",
      at: at instanceof Date ? at.toISOString() : String(at ?? ""),
    };
  }

  private actorOf(viewer: AuthUser | null | undefined): string {
    const name =
      viewer?.username ||
      (viewer?.id !== undefined ? String(viewer.id) : "system");
    return String(name).slice(0, MAX_BY_LENGTH);
  }

  private async writeAudit(
    viewer: AuthUser,
    action: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: KILL_SWITCH_AUDIT_RESOURCE,
        resourceId: `${detail.scope}:${detail.scopeId ?? "global"}`,
        userId: viewer?.id,
        username: viewer?.username,
        detail,
      });
    } catch (err) {
      this.logger.warn(`audit ${action} failed (fail-open): ${String(err)}`);
    }
  }
}
