import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AuditService } from "../../audit/audit.service";
import { RuntimeKillSwitch } from "./entities/runtime-kill-switch.entity";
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

const MAX_SCOPE_ID_LENGTH = 128;
const MAX_REASON_LENGTH = 500;
const MAX_BY_LENGTH = 128;
const DEFAULT_RESUME_REASON = "手动恢复";

/**
 * Wave 19（w19-kill-switch）：Agent 全局/项目级紧急停机闸。
 *
 * 读路径 `isPaused(scope?, scopeId?)` 给 runtime 每步前调用：
 *   - 无参（或不带 project scopeId）→ 只看 global 闸；
 *   - `isPaused("project", scopeId)` → global 闸 **优先**，global 未拉闸时再看该项目；
 *   - 任一命中 → true（`paused=true` 行即命中）。
 *
 * 写路径 `setSwitch` 用单条 `INSERT ... ON CONFLICT ("scope","scopeId") DO UPDATE`
 * （TypeORM repository.upsert）——不先 SELECT 再 save，没有读改写竞态；唯一约束
 * 保证同一 (scope, scopeId) 永远只有一行（global 的 scopeId 归一为空串）。
 * 同一操作重复提交幂等：重复写同一 (scope, scopeId) 只更新这一行、行数不变。
 *
 * 写操作通过 `@Optional() AuditService` 记 append-only 审计（缺席 fail-open，
 * 与既有模块同款；不影响闸本身的写入）。
 */
@Injectable()
export class AgentKillSwitchService {
  private readonly logger = new Logger(AgentKillSwitchService.name);

  constructor(
    @InjectRepository(RuntimeKillSwitch)
    private readonly repo: Repository<RuntimeKillSwitch>,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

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
   * 设置闸状态（upsert）。reason 必填（trim 后非空）。
   *
   * 语义：`paused:true` 拉闸；`paused:false` 等价于恢复（也可走 `resume()`）。
   * 写成功返回最新全量状态（与 getState() 同形）。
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
    await this.writeAudit(viewer, KILL_SWITCH_SET_AUDIT_ACTION, {
      scope: normalized.scope,
      scopeId: normalized.scopeId || null,
      paused: normalized.paused,
      reason: normalized.reason,
    });
    return this.getState();
  }

  /**
   * 任一命中即 true（global 优先）：
   *   - global 行 paused=true → 对所有调用都 true；
   *   - 传入 `("project", scopeId)` 且该项目行 paused=true → true；
   *   - 其余 → false。
   *
   * 只读、无副作用；每步前可调用（单次 find，表极小）。失败时抛错，由调用方
   * 决定 fail-open/fail-closed（本方法不作 swallowing）。
   */
  async isPaused(
    scope: KillSwitchScope = "global",
    scopeId?: string | null,
  ): Promise<boolean> {
    const active = await this.repo.find({ where: { paused: true } });
    if (active.some((row) => row.scope === "global" && row.paused === true)) {
      return true;
    }
    if (scope === "project") {
      const id = (scopeId ?? "").trim();
      if (!id) return false;
      return active.some(
        (row) =>
          row.scope === "project" && row.scopeId === id && row.paused === true,
      );
    }
    return false;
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

  // ── 内部 ──────────────────────────────────────────────────────────────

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
