import { createHash } from "crypto";

import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { validateDurableMemoryText } from "../../common/utils/untrusted-content.util";
import { AuditService, type AuditLogPayload } from "../audit/audit.service";
import {
  MEMORY_KINDS,
  TASK_MEMORY_TTL_DEFAULT_SECONDS,
} from "./dto/memory.dto";
import { Memory, type MemoryKind } from "./entities/memory.entity";
import { ACTIVE_EMPLOYEE_GRANT_SQL } from "./memory.service";
import {
  MEMORY_ORIGIN_INSERT_SQL,
  isSessionIngestExcluded,
  writeMemoryOrigin,
} from "./provenance/memory-ingest-gate";
import { MemoryProvenanceErrors } from "./provenance/memory-provenance.errors";

/**
 * C05 · 员工运行期写记忆的**受控写入口**。
 *
 * ## 为什么另起一个服务，而不是给 `MemoryService` 加方法
 *
 * `MemoryService` 的每个方法都以「REST 调用方（`@CurrentUser()` 的 JWT）」为
 * 主体：owner 从 JWT 取、授权靠 `requireActiveGrant`。运行期写入的主体是
 * **会话**（`createdBy` = `user:<id>` / `user:<username>`），而且必须记录
 * 「这条记忆是哪次会话、哪个步骤写下的」——两者语义不同，硬塞进同一个类会让
 * 「谁能写」的判据在一处代码里分叉。本服务只做三件事：
 *
 *  1. 校验（text 1..500、scope 白名单、kind 值域、会话 id 必须是 uuid）；
 *  2. 去重（确定性的 sha256 键，进 `source_type/source_id` 两列，二次写入
 *     返回既有行 + `duplicate: true`，不产生重复行）；
 *  3. 落库 + 溯源（`memory_origins` 记来源会话/步骤；审计只记元数据）。
 *
 * ## scope 白名单：只有 private / role / task
 *
 * `team` **不在**白名单里。团队记忆是「多人共享的结论」，只能由人经
 * `memory-promotion` 升格审批写入（`chk_memory_sensitive_not_team` 与升格
 * 链路共同构成这条边界）；让 Agent 会话直接写 team 等于把「跨用户可见」的
 * 写入权交给模型输出。传 `team` 一律 400，文案直说原因。
 *
 * `role` 是**岗位共享**域（写进去的事实别的持授权用户也会读到），因此写入方
 * 必须在该员工上有 active 未过期授权（`ACTIVE_EMPLOYEE_GRANT_SQL`，与 role
 * 读面同一谓词），运行期会话**没有 ADMIN 旁路**；无授权一律 403
 * `EMPLOYEE_GRANT_MISSING`。`private` 不需要这一步：它的属主就是写入者本人。
 *
 * ## 去重键的组成（与设计口径的唯一偏差，刻意为之）
 *
 * 设计口径是 `sha256(employeeId + scope + text)`。本实现对 **role 域逐字
 * 遵循**；对 **private / task 域额外串入属主维度**（private 用 `ownerUserId`，
 * task 用 `ownerUserId + threadId`），原因有两条，都是正确性问题而不是
 * 口味问题：
 *
 *  - `private` 行按 `owner_user_id` 隔离（D-41）。若键不含属主，用户 B 写
 *    同一段文字会命中用户 A 的行：轻则「你的记忆已存在」这种存在性泄漏，
 *    重则 B 的写入被静默丢弃（永不落库）；
 *  - 键要存进 `source_id`（varchar 64，sha256 hex 正好 64 位），而
 *    `uq_memory_episode_source` 是 `(source_type, source_id)` 的部分唯一
 *    索引。键若不含属主/线程，kind='episode' 的跨用户/跨线程写入会被 DB
 *    以 23505 拒绝。
 *
 * 换句话说：**同一 (员工, 域, 属主维度, 正文) 只落一行**，这才是「二次写入
 * 不产生重复行」的完整语义。role 域没有属主维度，键的输入字段与设计口径逐字
 * 一致（只有 employeeId + scope + text 三项参与）。
 *
 * ## 溯源
 *
 * `sourceSessionId` **必填**（不是可选）：没有来源会话的记忆无法回答「这条
 * 是谁在什么上下文里写的」，也无法按来源会话遗忘（`memory_origins` 的
 * `forgetBySession` 正是按它反查）。缺省即 400，而不是静默丢字段。
 * 来源行写进 `memory_origins`（列名以迁移 360 为准），写失败只 warn：
 * 溯源失败不能回滚一条已经合法落库的记忆（与审计旁路同口径）。
 *
 * ## 摄入闸门（W39-3 / r75 P0-3）
 *
 * 写之前的第一件事是问 `isSessionIngestExcluded(sourceSessionId)`——按源遗忘
 * 写下的 `memory_ingest_exclusions` 是否命中：
 *
 *  - **未命中**：照常走校验 / 去重 / 落库 / 溯源；
 *  - **命中**：整体跳过（0 条 memory 行、0 条 origin 行），写一条 `skipped: true`
 *    的审计 + warn，然后抛 `MEMORY_PROVENANCE_INVALID_INPUT`（文案写明「禁入」）。
 *
 * 为什么是「拒绝」而不是「静默成功」：`remember` 工具把返回值当成「已保存」回给
 * 模型（`remember-tool.ts` 会把 AppError 转成模型可见的错误文本），静默返回成功
 * 等于让模型对外宣称写了一条实际不存在的记忆。
 */

/** 运行期可写的三个域（`team` 只能由人写，见文件头）。 */
export type RememberFactScope = "private" | "role" | "task";

/** scope 白名单（顺序即错误文案里的顺序）。 */
export const REMEMBER_FACT_SCOPES: readonly RememberFactScope[] = [
  "private",
  "role",
  "task",
];

/** 正文长度上限（字符，UTF-16 单元口径与既有记忆服务一致）。 */
export const REMEMBER_FACT_TEXT_MAX_LENGTH = 500;

/** 去重键在 `source_type` 列上的稳定值（与 episode 的 'work_item' 并列）。 */
export const REMEMBER_FACT_SOURCE_TYPE = "remember";

/** `source_*_id` 的规范 uuid 形态（agent_sessions.id / agent_steps.id 都是 uuid）。 */
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 去重查读：`(source_type, source_id)` 双谓词。键由 {@link computeRememberFactKey}
 * 唯一决定，所以「查出既有行」= 「这次写入与历史某条记忆是同一事实」。
 */
export const REMEMBER_FACT_DEDUP_SQL = `
  SELECT "id", "employee_id" AS "employeeId", "scope", "kind", "content",
         "created_at" AS "createdAt"
    FROM "memory"
   WHERE "source_type" = $1 AND "source_id" = $2
   LIMIT 1
`;

/** private 写：owner 来自解析后的会话主体，team/thread 为 SQL 字面量 NULL。 */
export const REMEMBER_FACT_PRIVATE_INSERT_SQL = `
  INSERT INTO "memory"
    ("employee_id", "scope", "owner_user_id", "team_id", "thread_id",
     "content", "sensitivity", "kind", "source_type", "source_id")
  VALUES ($1, 'private', $2, NULL, NULL, $3, 'internal', $4, $5, $6)
  RETURNING "id", "employee_id" AS "employeeId", "scope", "kind", "content",
            "created_at" AS "createdAt"
`;

/** role 写：`chk_memory_owner_by_scope` 要求 owner/team/thread 全 NULL。 */
export const REMEMBER_FACT_ROLE_INSERT_SQL = `
  INSERT INTO "memory"
    ("employee_id", "scope", "owner_user_id", "team_id", "thread_id",
     "content", "sensitivity", "kind", "source_type", "source_id")
  VALUES ($1, 'role', NULL, NULL, NULL, $2, 'internal', $3, $4, $5)
  RETURNING "id", "employee_id" AS "employeeId", "scope", "kind", "content",
            "created_at" AS "createdAt"
`;

/** task 写：必须挂 `agent_thread`（否则 `chk_memory_owner_by_scope` 拒绝），带 TTL。 */
export const REMEMBER_FACT_TASK_INSERT_SQL = `
  INSERT INTO "memory"
    ("employee_id", "scope", "owner_user_id", "team_id", "thread_id",
     "content", "sensitivity", "kind", "source_type", "source_id", "ttl_at")
  VALUES ($1, 'task', NULL, NULL, $2, $3, 'internal', $4, $5, $6, $7)
  RETURNING "id", "employee_id" AS "employeeId", "scope", "kind", "content",
            "created_at" AS "createdAt"
`;

/**
 * task 域线程解析：来源会话 → 该会话的 `agent_thread`。
 * 三个谓词（session_id / employee_id / user_id + user 主体）缺一不可，
 * 与 `TASK_THREAD_OWNERSHIP_SQL` 同口径：系统主体线程不算「本人任务」。
 */
export const REMEMBER_FACT_THREAD_BY_SESSION_SQL = `
  SELECT t."id"
    FROM "agent_thread" t
   WHERE t."session_id" = $1
     AND t."employee_id" = $2
     AND t."user_id" = $3
     AND t."principal_kind" = 'user'
   ORDER BY t."created_at" DESC, t."id" DESC
   LIMIT 1
`;

/**
 * 溯源写的 SQL：与 episode 提炼侧共用同一份文本（`provenance/memory-ingest-gate.ts`
 * 的 `MEMORY_ORIGIN_INSERT_SQL`，列名与迁移 360 逐字一致）。保留本导出名，是因为
 * 既有调用方/规格按这个名字引用它。
 */
export const REMEMBER_FACT_ORIGIN_INSERT_SQL = MEMORY_ORIGIN_INSERT_SQL;

/** 去重键的可选维度（role 域两者都不传）。 */
export interface RememberFactKeyParts {
  employeeId: string;
  scope: RememberFactScope;
  text: string;
  /** private / task 域的属主（users.id）。role 域无属主，必须省略。 */
  ownerUserId?: number | null;
  /** task 域的线程（agent_thread.id）。其余域为空。 */
  threadId?: string | null;
}

/**
 * 确定性去重键：`sha256(employeeId ␀ scope ␀ owner ␀ thread ␀ text)` 的小写 hex。
 *
 * 用 `\u0000` 分隔而不是裸拼接：employeeId 是 uuid、threadId 是 uuid、
 * owner 是十进制整数，三者都不含 `\u0000`，因此「分隔符碰撞」不可能发生
 * （裸拼接下 `("ab","c")` 与 `("a","bc")` 会撞同一键）。
 *
 * role 域不传 owner/thread，参与哈希的字段就是设计口径的
 * `(employeeId, scope, text)` 三项（分隔符仍保留，因此不同字段组合不会撞键）。
 */
export function computeRememberFactKey(parts: RememberFactKeyParts): string {
  const owner =
    parts.ownerUserId === null || parts.ownerUserId === undefined
      ? ""
      : String(parts.ownerUserId);
  const thread =
    parts.threadId === null || parts.threadId === undefined
      ? ""
      : String(parts.threadId);
  return createHash("sha256")
    .update(
      [parts.employeeId, parts.scope, owner, thread, parts.text].join("\u0000"),
      "utf8",
    )
    .digest("hex");
}

/** 正文校验：trim 后 1..500，剥离隐形走私字符并拒绝空/纯隐形/含凭据/超长（一律 400，不静默截断）。 */
export function normalizeRememberText(input: unknown): string {
  const raw = typeof input === "string" ? input.trim() : "";
  if (!raw) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "text 不能为空",
    });
  }
  if (raw.length > REMEMBER_FACT_TEXT_MAX_LENGTH) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `text 长度不能超过 ${REMEMBER_FACT_TEXT_MAX_LENGTH}`,
    });
  }
  const validation = validateDurableMemoryText(raw);
  if (!validation.ok) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: validation.reason ?? "text 未通过持久化记忆安全校验",
    });
  }
  return validation.sanitized;
}

/** scope 白名单：`team` 有独立文案（不是「非法值」，而是「不该由运行时写」）。 */
export function normalizeRememberScope(input: unknown): RememberFactScope {
  if (input === "team") {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail:
        "scope=team 只能由人经 memory-promotion 升格审批写入，运行期会话不可写",
    });
  }
  if (
    typeof input !== "string" ||
    !(REMEMBER_FACT_SCOPES as readonly string[]).includes(input)
  ) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "scope 仅接受 private/role/task",
    });
  }
  return input as RememberFactScope;
}

/** kind 值域与迁移 `chk_memory_kind` 一致（fact / episode / experience）。 */
export function normalizeRememberKind(input: unknown): MemoryKind {
  if (
    typeof input !== "string" ||
    !(MEMORY_KINDS as readonly string[]).includes(input)
  ) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: `kind 仅接受 ${MEMORY_KINDS.join("/")}`,
    });
  }
  return input as MemoryKind;
}

/** 必填 uuid（来源会话）：缺失/畸形一律 400，不静默降级为空。 */
export function requireRememberSourceSessionId(input: unknown): string {
  const value = typeof input === "string" ? input.trim() : "";
  if (!UUID_PATTERN.test(value)) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "sourceSessionId 必须是会话 uuid（记忆必须可溯源到来源会话）",
    });
  }
  return value;
}

/** 可选来源步骤：非字符串/空串一律 null；超长（>128）截断为 null 而不是写坏列。 */
export function normalizeRememberSourceStepId(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const value = input.trim();
  if (!value || value.length > 128) return null;
  return value;
}

/** `rememberFact` 入参（owner 只能来自服务端解析出的会话主体）。 */
export interface RememberFactInput {
  employeeId: string;
  ownerUserId: number;
  scope: RememberFactScope;
  kind: MemoryKind;
  text: string;
  /** **必填**：来源会话（`agent_sessions.id`）。 */
  sourceSessionId: string;
  /** 可选：来源步骤（`agent_steps.id`），写进 `memory_origins.sourceId`。 */
  sourceStepId?: string | null;
}

/** `rememberFact` 返回：`duplicate=true` 时 id 指向**既有行**，本次未写入。 */
export interface RememberFactResult {
  id: string;
  employeeId: string;
  scope: RememberFactScope;
  kind: string;
  content: string;
  createdAt: Date | null;
  /** true = 同键记忆已存在，本次未产生新行。 */
  duplicate: boolean;
  /** 本次计算出的去重键（审计/排障用，幂等可复算）。 */
  dedupeKey: string;
  /** task 域解析出的线程 id；其余域 null。 */
  threadId: string | null;
}

/** INSERT ... RETURNING 的行形态。 */
interface RememberFactRow {
  id: string;
  employeeId: string;
  scope: string;
  kind: string;
  content: string;
  createdAt: Date | string | null;
}

function isUniqueViolation(err: unknown): boolean {
  return (
    !!err &&
    typeof err === "object" &&
    (err as { code?: unknown }).code === "23505"
  );
}

/**
 * 受控写入口（C05）。`remember` 工具、以及将来任何运行期写入方都只经这里，
 * 保证「校验 / 去重 / 溯源 / 审计」四条口径只有一份实现。
 */
@Injectable()
export class RememberFactService {
  private readonly logger = new Logger(RememberFactService.name);

  constructor(
    @InjectRepository(Memory)
    private readonly repo: Repository<Memory>,
    // 审计旁路：standalone 单测/裁剪装配没有 AuditModule 时为 null；写失败只 warn，
    // 绝不因为审计把一条已落库的记忆回滚（同 `MemoryService.writeMemoryAudit`）。
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  async rememberFact(input: RememberFactInput): Promise<RememberFactResult> {
    const employeeId =
      typeof input?.employeeId === "string" ? input.employeeId.trim() : "";
    if (!employeeId) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "employeeId 不能为空",
      });
    }
    const ownerUserId = input?.ownerUserId;
    if (!Number.isInteger(ownerUserId) || ownerUserId <= 0) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "ownerUserId 必须来自服务端解析出的会话主体",
      });
    }
    const scope = normalizeRememberScope(input?.scope);
    const kind = normalizeRememberKind(input?.kind);
    const text = normalizeRememberText(input?.text);
    const sourceSessionId = requireRememberSourceSessionId(
      input?.sourceSessionId,
    );
    const sourceStepId = normalizeRememberSourceStepId(input?.sourceStepId);

    // 摄入闸门（W39-3 / r75 P0-3）：写之前先问「这个来源会话被按源遗忘了吗」。
    // 命中即整体跳过——不写 memory、不写 memory_origins 血缘，只留可审计记录后拒绝。
    // 放在入参校验之后：入参本身不合法时仍按原口径 400，且一条 SQL 都不发。
    if (
      await isSessionIngestExcluded(
        this.repo.manager,
        sourceSessionId,
        this.logger,
      )
    ) {
      await this.writeMemoryAudit({
        action: "employee.memory.remember",
        resource: "employee",
        resourceId: employeeId,
        detail: {
          employeeId,
          memoryId: null,
          scope,
          kind,
          contentLength: text.length,
          duplicate: false,
          skipped: true,
          reason: "source_session_excluded",
          sourceSessionId,
        },
      });
      this.logger.warn(
        `remember blocked (source session excluded): session=${sourceSessionId} ` +
          `employee=${employeeId} scope=${scope} kind=${kind} (0 写)`,
      );
      throw MemoryProvenanceErrors.ingestExcluded(sourceSessionId);
    }

    await this.requireEmployee(employeeId);
    // role 是**岗位共享**域：写进去的是一条别的持授权用户也会读到的事实，所以
    // 写入方必须真的在该员工上有 active 未过期授权（与 role 读面同一条谓词）。
    // private 不需要这一步：它按 owner_user_id 隔离，属主就是写入者本人。
    if (scope === "role") {
      await this.requireActiveGrant(employeeId, ownerUserId);
    }

    // task 域先定线程：线程是去重键的一部分（同一句话落在两个线程 = 两条记忆），
    // 也是 DB 约束 `chk_memory_owner_by_scope` 的必填项。
    let threadId: string | null = null;
    if (scope === "task") {
      threadId = await this.resolveTaskThread(
        sourceSessionId,
        employeeId,
        ownerUserId,
      );
      if (!threadId) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail:
            "scope=task 需要本会话已建立 agent_thread；当前会话没有可归属的线程，task 记忆未写入（可改用 private）",
        });
      }
    }

    const dedupeKey = computeRememberFactKey({
      employeeId,
      scope,
      text,
      ownerUserId: scope === "role" ? null : ownerUserId,
      threadId,
    });

    const existing = await this.findByDedupeKey(dedupeKey);
    if (existing) {
      await this.writeMemoryAudit({
        action: "employee.memory.remember",
        resource: "employee",
        resourceId: employeeId,
        detail: {
          employeeId,
          memoryId: existing.id,
          scope,
          kind,
          contentLength: text.length,
          duplicate: true,
          sourceSessionId,
          sourceStepId,
        },
      });
      return this.toResult(existing, { duplicate: true, dedupeKey, threadId });
    }

    const inserted = await this.insert({
      employeeId,
      ownerUserId,
      scope,
      kind,
      text,
      threadId,
      dedupeKey,
    });
    if (!inserted) {
      // 23505 落到这里：并发同键写入被 DB 唯一索引挡下（或 RUN-IN 竞态）。
      // 回读既有行并按 duplicate 返回——调用方看到的语义与先查后写完全一致。
      const race = await this.findByDedupeKey(dedupeKey);
      if (!race) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "记忆写入冲突且无法回读既有行，请重试",
        });
      }
      return this.toResult(race, { duplicate: true, dedupeKey, threadId });
    }

    await this.recordOrigin(inserted.id, sourceSessionId, sourceStepId);
    await this.writeMemoryAudit({
      action: "employee.memory.remember",
      resource: "employee",
      resourceId: employeeId,
      detail: {
        employeeId,
        memoryId: inserted.id,
        scope,
        kind,
        contentLength: text.length,
        duplicate: false,
        hasStep: sourceStepId !== null,
        sourceSessionId,
      },
    });
    return this.toResult(inserted, { duplicate: false, dedupeKey, threadId });
  }

  /**
   * 按域选 INSERT。三类语句的 scope / owner / team / thread 取值全是 SQL
   * **字面量或服务端推导值**，调用方无法把 private 写成 team、也无法给出别人的
   * 属主（owner 已在入口校验为正整数且只来自会话主体）。
   */
  private async insert(input: {
    employeeId: string;
    ownerUserId: number;
    scope: RememberFactScope;
    kind: MemoryKind;
    text: string;
    threadId: string | null;
    dedupeKey: string;
  }): Promise<RememberFactRow | null> {
    const base = [REMEMBER_FACT_SOURCE_TYPE, input.dedupeKey] as const;
    try {
      const rows = (await this.repo.manager.query(
        input.scope === "private"
          ? REMEMBER_FACT_PRIVATE_INSERT_SQL
          : input.scope === "role"
            ? REMEMBER_FACT_ROLE_INSERT_SQL
            : REMEMBER_FACT_TASK_INSERT_SQL,
        input.scope === "private"
          ? [
              input.employeeId,
              input.ownerUserId,
              input.text,
              input.kind,
              ...base,
            ]
          : input.scope === "role"
            ? [input.employeeId, input.text, input.kind, ...base]
            : [
                input.employeeId,
                input.threadId,
                input.text,
                input.kind,
                ...base,
                new Date(Date.now() + TASK_MEMORY_TTL_DEFAULT_SECONDS * 1000),
              ],
      )) as RememberFactRow[];
      return rows[0] ?? null;
    } catch (err: unknown) {
      if (isUniqueViolation(err)) return null;
      throw err;
    }
  }

  private async findByDedupeKey(
    dedupeKey: string,
  ): Promise<RememberFactRow | null> {
    const rows = (await this.repo.manager.query(REMEMBER_FACT_DEDUP_SQL, [
      REMEMBER_FACT_SOURCE_TYPE,
      dedupeKey,
    ])) as RememberFactRow[];
    return rows[0] ?? null;
  }

  /** 会话 → 本人线程；查不到返回 null（调用方据此 400，不猜线程）。 */
  private async resolveTaskThread(
    sourceSessionId: string,
    employeeId: string,
    ownerUserId: number,
  ): Promise<string | null> {
    const rows = (await this.repo.manager.query(
      REMEMBER_FACT_THREAD_BY_SESSION_SQL,
      [sourceSessionId, employeeId, ownerUserId],
    )) as { id: string }[];
    return rows[0]?.id ?? null;
  }

  /**
   * 岗位域写入门槛：与 `MemoryService.requireActiveGrant(isAdmin=false)` 同一条
   * SQL（`ACTIVE_EMPLOYEE_GRANT_SQL`）。运行期会话没有 ADMIN 旁路——这里缺的
   * 授权就是 403，而不是「查不到再说」。
   */
  private async requireActiveGrant(
    employeeId: string,
    ownerUserId: number,
  ): Promise<void> {
    const grants = (await this.repo.manager.query(ACTIVE_EMPLOYEE_GRANT_SQL, [
      employeeId,
      ownerUserId,
    ])) as unknown[];
    if (grants.length === 0) {
      throw new AppError(ErrorCode.EMPLOYEE_GRANT_MISSING, { employeeId });
    }
  }

  private async requireEmployee(employeeId: string): Promise<void> {
    const employees = (await this.repo.manager.query(
      `SELECT "id" FROM "employee" WHERE "id" = $1 LIMIT 1`,
      [employeeId],
    )) as { id: string }[];
    if (employees.length === 0) {
      throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, { employeeId });
    }
  }

  /**
   * 溯源旁路（fail-open）：来源会话/步骤写进 `memory_origins`。
   *
   * 为什么 raw SQL 而不是 `MemoryProvenanceService.recordOrigin`：把
   * `MemoryProvenanceModule` import 进 `MemoryModule` 会连带注册
   * `MemoryOrigin` / `MemoryIngestExclusion` 两个实体，而既有三套 standalone
   * memory e2e 只登记 `Memory` 一个实体（`test/memory-private-real-pg.e2e-spec.ts`
   * 与 `__tests__/role-task-memory.real-pg.spec.ts` 的 `forRoot({entities:[Memory]})`），
   * 装配会直接 EntityMetadataNotFound。写实现在 `provenance/memory-ingest-gate.ts`
   * 里与 episode 提炼侧共用（那是「血缘的第一个写者」以外的第二个写者要走的同一条路），
   * 写失败只 warn：溯源失败不能否定一条已经合法落库的记忆。
   */
  private async recordOrigin(
    memoryId: string,
    sourceSessionId: string,
    sourceStepId: string | null,
  ): Promise<void> {
    await writeMemoryOrigin(
      this.repo.manager,
      {
        memoryId,
        sessionId: sourceSessionId,
        sourceType: REMEMBER_FACT_SOURCE_TYPE,
        sourceId: sourceStepId,
      },
      this.logger,
    );
  }

  private toResult(
    row: RememberFactRow,
    extra: { duplicate: boolean; dedupeKey: string; threadId: string | null },
  ): RememberFactResult {
    const createdAt =
      row.createdAt instanceof Date
        ? row.createdAt
        : row.createdAt
          ? new Date(row.createdAt)
          : null;
    return {
      id: row.id,
      employeeId: row.employeeId,
      scope: row.scope as RememberFactScope,
      kind: row.kind,
      content: row.content,
      createdAt,
      duplicate: extra.duplicate,
      dedupeKey: extra.dedupeKey,
      threadId: extra.threadId,
    };
  }

  /** 审计只记元数据（正文、去重键之外的正文片段一律不进 detail）。 */
  private async writeMemoryAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err: unknown) {
      this.logger.warn(
        `remember audit write failed (fail-open): action=${payload.action} ` +
          `resourceId=${payload.resourceId ?? "-"} err=${
            err instanceof Error ? err.message : String(err)
          }`,
      );
    }
  }
}
