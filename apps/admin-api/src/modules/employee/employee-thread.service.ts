import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, FindOptionsWhere, In, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AGENT_TERMINAL_STATUSES } from "../agent/entities/agent-session.entity";
// R68-C2（Wave 32）：列表行的「在等我」判据复用审批等待前缀的唯一事实源，
// 不在本文件重写 `等待审批` 字面量（那会让前缀在两处漂移）。
// 该模块只导出纯函数/常量，无 Nest 依赖，不引入初始化负担。
import { classifyWaitingFor } from "../agent/runtime/agent-approval-waiting";
import { parseResourceScope } from "./evaluation/employee-scope-evaluator";
import {
  AgentThread,
  AgentThreadPrincipalKind,
  AgentThreadStatus,
} from "./entities/agent-thread.entity";
import { Employee } from "./entities/employee.entity";
import { EmployeeVersion } from "./entities/employee-version.entity";
import type { EmployeeQuotaUsage } from "./employee-quota.util";

/**
 * 数字员工 Phase 1 · 切片 3b-1：会话锚点 + 会话级 S 持久化。
 *
 * ## 为什么放在模块根目录（而非 evaluation 子目录）
 *
 * `agent_thread` 是员工域的一等实体（后续会话生命周期、记忆、节点都按 thread
 * 关联），不只服务于求值；与 `employee-grant.service.ts` 同级放置能让
 * 依赖方向保持「evaluation 消费 thread 服务」，而不是把 thread 生命周期
 * 埋进求值实现里。本文件只依赖 `employee` / `employee_version` / `agent_thread`
 * 与 users 存在性检查，不反向依赖 evaluation 的服务实现（仅复用其导出的
 * 纯函数 `parseResourceScope` 做会话资源区间语法校验）。
 *
 * ## 失败语义
 *
 * - 员工不存在 → `EMPLOYEE_NOT_FOUND`（404）。
 * - 版本不存在 / 不属于该员工 → `EMPLOYEE_VERSION_NOT_FOUND`（404，避免泄露
 *   跨员工版本的存在性）。
 * - 员工无当前版本、版本非 `published`、S 越岗、资源区间非法、userId 非法 →
 *   `VALIDATION_FAILED`（400，`params.detail` 带具体原因）。
 * - userId 在 `users` 表不存在 → `RELATED_RESOURCE_NOT_FOUND`（422）。
 *
 * ## 版本锁定
 *
 * `createForSession` 必须落定 `employee_version_id`：显式传入则校验其属于该员工
 * 且 `status='published'`；未传则取 `employee.currentVersionId` 并做同样校验。
 * 插入后线程行不再跟随员工 `current_version_id` 漂移（求值侧按线程锁定版本读 E）。
 *
 * ## close 的幂等语义
 *
 * `close` 返回 `boolean`：命中 `status='active'` 行并成功关闭 → `true`；线程不存在、
 * 已关闭、或 `userId` 不匹配命中 0 行 → `false`（**幂等，不抛业务错**）。调用方
 * 可据此区分「本次真正关闭」与「已经关过了」，重复调用安全。
 *
 * ## 系统主体（R287-C / 迁移 217）
 *
 * `principalKind='system'` 的线程（`employee_run` 等无人值守会话）没有登录用户：
 * `userId` 必须为 NULL，DB 侧由 `chk_thread_user_by_principal` 双向封闭
 * （user 必填 / system 必须为空）。**冲突参数（system + userId）按
 * VALIDATION_FAILED fail-closed 拒绝**，不做「静默丢弃 userId」——那会让调用方
 * 以为自己写了一行 user 线程，实际落了 system 线程。
 *
 * ## 关闭 sweep
 *
 * `closeStaleThreads` 是**跨表条件写**（thread.status='active' 且其 session 已终态）：
 * 谓词与终态写入同一条 SQL，天然幂等、多副本可重复执行（ADR-026）。leader cron
 * 在 `employee-thread-sweep.service.ts`。
 */
export interface CreateEmployeeThreadForSessionInput {
  employeeId: string;
  /** `users.id`（integer）。`principalKind='system'` 时必须缺省 / NULL。 */
  userId?: number | null;
  /** 缺省 `user`（存量语义）；`system` = 系统主体（无 users 行）。 */
  principalKind?: AgentThreadPrincipalKind;
  /** 未传 = 取 `employee.currentVersionId`；传入则校验归属 + published。 */
  employeeVersionId?: string | null;
  /**
   * 会话归属的分身（`employee_clone.id`，P1 S1）。可选：存量调用不传 =
   * NULL（不 backfill）。传入时服务层校验分身属于该员工、状态 active，且
   * `agent_thread.user_id` 必须等于 `employee_clone.owner_user_id`。
   */
  cloneId?: string | null;
  nodeId?: string | null;
  sessionId?: string | null;
  /** 会话级授予 S（`Capability.key`）；必须 ⊆ 锁定版本的 `capabilitySet`。 */
  sessionCapabilities?: string[];
  /** `global` / `project:<id>` / `resource:<type>:<id>`；空/NULL = 不额外限制。 */
  sessionResourceScope?: string | null;
}

/** `getForEvaluation` 的读面：只暴露求值需要的列，不返回 context_summary 等。 */
export interface EmployeeThreadEvaluationSnapshot {
  id: string;
  employeeId: string;
  /** 系统主体线程为 NULL（`principalKind='system'`）。 */
  userId: number | null;
  principalKind: AgentThreadPrincipalKind;
  employeeVersionId: string;
  nodeId: string | null;
  status: AgentThreadStatus;
  sessionCapabilities: string[];
  sessionResourceScope: string | null;
}

/**
 * 工位历史读面（§2.2C）：某员工 × 当前用户的会话历史行。
 * 只关联有 `session_id` 的 user 主体线程，join `agent_sessions` 取标题/状态/时间。
 * `titleSource`（Wave 28 C3 投影补口）：客户端要靠它区分「用户手工命名」（
 * `'user'`，钉住、不显示「重新生成」）与自动标题；详情面（AgentSession 实体）
 * 本就带该列，列表面此前只 select 了 title/status/时间，故在此补一列，其余不变。
 */
export interface EmployeeDeskSessionHistoryRow {
  sessionId: string;
  threadId: string;
  title: string | null;
  /** `agent_sessions.titleSource`：`auto` | `fallback` | `user` | null（存量/未生成）。 */
  titleSource: string | null;
  status: string;
  createdAt: Date;
  lastActiveAt: Date | null;
  /**
   * R68-C2（Wave 32）：`agent_sessions.waitingFor` 原始串（`等待审批 <key>` /
   * `auto_resume` / 其它自由文本 / null）。
   *
   * 为什么下发**原文**而不是只给 `needsMe`：员工看到「在等审批」时还需要知道
   * 「等的是什么」；而分类判据只放服务端（`needsMe`），客户端不解析前缀。
   */
  waitingFor: string | null;
  /** 服务端派生：`classifyWaitingFor(waitingFor).kind === "approval"` ⇒ 这条在等人。 */
  needsMe: boolean;
}

const MAX_SESSION_RESOURCE_SCOPE_LENGTH = 256;

/**
 * `agent_thread.status` 的非终态集合（配额 maxActive 口径）。
 *
 * `closed` 是唯一终态——由 `close()` / `closeStaleThreads()` 写入并带 `closed_at`。
 * `idle` 仍可被后续消息复用，算打开态；存量线程只有这三种状态。
 */
const NON_TERMINAL_THREAD_STATUSES: readonly AgentThreadStatus[] = [
  "active",
  "idle",
];

/** 去重且保序，非字符串元素 fail-closed（返回 null 表示非法）。 */
function normalizeCapabilityKeys(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.trim().length === 0) return null;
    out.push(item);
  }
  return [...new Set(out)];
}

/**
 * 会话资源区间归一化：NULL / 未传 / 空串 → null；其余必须能通过求值侧同一
 * `parseResourceScope` 语法（global / project:<id> / resource:<type>:<id>）。
 * 返回 `undefined` 表示非法（调用方抛 VALIDATION_FAILED）。
 */
function normalizeSessionResourceScope(
  value: unknown,
): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  const raw = value.trim();
  if (raw.length === 0) return null;
  if (raw.length > MAX_SESSION_RESOURCE_SCOPE_LENGTH) return undefined;
  if (parseResourceScope(raw).kind === "invalid") return undefined;
  return raw;
}

@Injectable()
export class EmployeeThreadService {
  constructor(
    @InjectRepository(AgentThread)
    private readonly threadRepo: Repository<AgentThread>,
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee>,
    @InjectRepository(EmployeeVersion)
    private readonly versionRepo: Repository<EmployeeVersion>,
    private readonly dataSource: DataSource,
  ) {}

  /**
   * `cloneId` 归一化：缺省 / NULL / 空串 = 未归属（存量语义）；非字符串
   * fail-closed 拒绝，不把畸形值静默降级成 NULL。
   */
  private normalizeCloneId(value: unknown): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== "string") {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "cloneId must be a uuid string or null",
      });
    }
    const trimmed = value.trim();
    return trimmed.length === 0 ? null : trimmed;
  }

  /**
   * 为一次员工会话创建 `agent_thread` 锚点（锁定版本 + 持久化会话级 S）。
   *
   * 校验顺序：employee 存在 → 版本归属 + published → userId 存在 → S ⊆ E →
   * 资源区间语法。任一失败都不落行（fail-closed）。
   */
  async createForSession(
    input: CreateEmployeeThreadForSessionInput,
  ): Promise<AgentThread> {
    const employeeId = input?.employeeId;
    if (typeof employeeId !== "string" || employeeId.trim().length === 0) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "employeeId is required",
      });
    }

    const employee = await this.employeeRepo.findOne({
      where: { id: employeeId },
    });
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }

    // 版本锁定：显式版本优先，否则用员工当前发布版本指针。
    const requestedVersionId =
      input.employeeVersionId === undefined || input.employeeVersionId === null
        ? employee.currentVersionId
        : input.employeeVersionId;
    if (!requestedVersionId) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `employee ${employeeId} has no current version to lock`,
      });
    }

    const version = await this.versionRepo.findOne({
      where: { id: requestedVersionId, employeeId },
    });
    if (!version) {
      // 版本不存在或不属于该员工都按「找不到该员工的这个版本」处理（不泄露）。
      throw new AppError(ErrorCode.EMPLOYEE_VERSION_NOT_FOUND, {
        versionId: requestedVersionId,
      });
    }
    if (version.status !== "published") {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `employee version ${version.id} is not published (status=${version.status})`,
      });
    }

    // 主体判别（迁移 217）：system 线程没有 users 行，userId 必须缺省为 NULL。
    const principalKind: AgentThreadPrincipalKind =
      input.principalKind === undefined || input.principalKind === null
        ? "user"
        : input.principalKind;
    if (principalKind !== "user" && principalKind !== "system") {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `principalKind must be 'user' or 'system' (got ${String(input.principalKind)})`,
      });
    }

    const hasUserId = input.userId !== undefined && input.userId !== null;
    if (principalKind === "system") {
      // 冲突参数 fail-closed（不静默丢弃）：system 线程的 user_id 由 DB CHECK 要求为 NULL。
      if (hasUserId) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: `principalKind='system' thread must not carry userId (got ${String(input.userId)})`,
        });
      }
    } else {
      const userId = input.userId;
      if (!Number.isSafeInteger(userId) || (userId as number) <= 0) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: `userId must be a positive integer (got ${String(userId)})`,
        });
      }
      const userRows = (await this.dataSource.query(
        `SELECT 1 AS "ok" FROM "users" WHERE "id" = $1 LIMIT 1`,
        [userId],
      )) as { ok: number }[];
      if (userRows.length === 0) {
        throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
          detail: `user ${userId} not found`,
        });
      }
    }

    // 分身归属（P1 S1）：clone_id 可选；一旦传入必须与员工 / 用户一致且 active。
    // 服务层校验 + 单测双重保证 `agent_thread.user_id = employee_clone.owner_user_id`。
    const cloneId = this.normalizeCloneId(input.cloneId);
    if (cloneId) {
      if (principalKind !== "user") {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "cloneId is only allowed for principalKind='user' threads",
        });
      }
      const cloneRows = (await this.dataSource.query(
        `SELECT "employee_id" AS "employeeId", "owner_user_id" AS "ownerUserId",
                "status"
           FROM "employee_clone" WHERE "id" = $1 LIMIT 1`,
        [cloneId],
      )) as {
        employeeId: string;
        ownerUserId: number;
        status: string;
      }[];
      const clone = cloneRows[0];
      if (!clone) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: `employee clone ${cloneId} not found`,
        });
      }
      if (clone.employeeId !== employeeId) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: `employee clone ${cloneId} does not belong to employee ${employeeId}`,
        });
      }
      if (Number(clone.ownerUserId) !== Number(input.userId)) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: `employee clone ${cloneId} owner ${String(clone.ownerUserId)} does not match thread user ${String(input.userId)}`,
        });
      }
      if (clone.status !== "active") {
        throw new AppError(ErrorCode.EMPLOYEE_CLONE_INACTIVE, {
          status: clone.status,
        });
      }
    }

    const sessionCapabilities = normalizeCapabilityKeys(
      input.sessionCapabilities ?? [],
    );
    if (sessionCapabilities === null) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "sessionCapabilities must be an array of non-empty strings",
      });
    }
    const employeeCapabilitySet = Array.isArray(version.capabilitySet)
      ? version.capabilitySet.filter(
          (key): key is string => typeof key === "string",
        )
      : [];
    const employeeSet = new Set(employeeCapabilitySet);
    const outside = sessionCapabilities.filter((key) => !employeeSet.has(key));
    if (outside.length > 0) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `sessionCapabilities outside employee version ${version.id} capability_set: ${outside.join(",")}`,
      });
    }

    const sessionResourceScope = normalizeSessionResourceScope(
      input.sessionResourceScope,
    );
    if (sessionResourceScope === undefined) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `invalid sessionResourceScope (expect global / project:<id> / resource:<type>:<id>, max ${MAX_SESSION_RESOURCE_SCOPE_LENGTH} chars)`,
      });
    }

    const now = new Date();
    const thread = this.threadRepo.create({
      employeeId,
      principalKind,
      userId: principalKind === "system" ? null : (input.userId as number),
      employeeVersionId: version.id,
      cloneId: cloneId ?? null,
      nodeId: input.nodeId ?? null,
      sessionId: input.sessionId ?? null,
      status: "active",
      contextSummary: null,
      startedAt: now,
      lastActiveAt: now,
      closedAt: null,
      sessionCapabilities,
      sessionResourceScope,
    });
    return this.threadRepo.save(thread);
  }

  /**
   * 条件关闭：仅 `status='active'`（可再限定 `userId`）的行会被置 `closed` +
   * `closedAt`。返回是否真正命中一行；0 行按幂等 `false` 返回（不抛错）。
   */
  async close(threadId: string, userId?: number | null): Promise<boolean> {
    const where: FindOptionsWhere<AgentThread> = {
      id: threadId,
      status: "active",
    };
    if (userId !== undefined && userId !== null) {
      where.userId = userId;
    }
    const result = await this.threadRepo.update(where, {
      status: "closed",
      closedAt: new Date(),
    });
    return (result.affected ?? 0) > 0;
  }

  /**
   * 求值侧读面：按 id 返回 employee/user/version/status/sessionCapabilities/
   * sessionResourceScope；线程不存在返回 null（调用方按 `MISSING_IDENTITY`
   * fail-closed）。`sessionCapabilities` 做元素级防御：非字符串元素被丢弃。
   */
  async getForEvaluation(
    threadId: string,
  ): Promise<EmployeeThreadEvaluationSnapshot | null> {
    if (typeof threadId !== "string" || threadId.trim().length === 0) {
      return null;
    }
    const thread = await this.threadRepo.findOne({
      where: { id: threadId },
      select: {
        id: true,
        employeeId: true,
        userId: true,
        principalKind: true,
        employeeVersionId: true,
        nodeId: true,
        status: true,
        sessionCapabilities: true,
        sessionResourceScope: true,
      },
    });
    return thread ? toEvaluationSnapshot(thread) : null;
  }

  /**
   * R287-C：按 `session_id` 反查会话锚点（**求值侧的会话 → thread 回退通道**）。
   *
   * `employee_run` 的求值调用方（`ToolBinderService` / `ToolExecutorService`）手上
   * 只有 `sessionId`（来自工具执行上下文），而 S 的权威来源是 thread 行。本方法
   * 让求值侧不必在 agent 域引入 employee 的读面。
   *
   * 一个 session 理论上只有一行 thread（`createForSession` 在 execute 里每会话
   * 调用一次）。**不做「取最新一条」的兜底**：若历史数据出现多行，按 id 升序取
   * 第一行（最早的锚点），并在返回里如实暴露——多行本身是异常数据，不该被
   * 「取最新」掩盖成正常路径。
   */
  async findBySessionId(
    sessionId: string | null | undefined,
  ): Promise<EmployeeThreadEvaluationSnapshot | null> {
    if (typeof sessionId !== "string" || sessionId.trim().length === 0) {
      return null;
    }
    const thread = await this.threadRepo.findOne({
      where: { sessionId },
      order: { id: "ASC" },
    });
    return thread ? toEvaluationSnapshot(thread) : null;
  }

  /**
   * 工位历史（§2.2C）：列出某员工 × 当前用户、已关联会话的 user 主体线程，
   * 按 `last_active_at DESC` 分页。不要求当前仍有 grant——自己的历史仍可读。
   *
   * 谓词与列表 join 同一条 SQL（`session_id IS NOT NULL` + 内部 join 会话表）；
   * 计数查询去掉 join（FK 保证有 session_id 即有会话行，join 不丢行）。
   */
  async listMineForEmployee(
    employeeId: string,
    userId: number,
    opts: { page?: number; pageSize?: number } = {},
  ): Promise<{
    data: EmployeeDeskSessionHistoryRow[];
    total: number;
    page: number;
    pageSize: number;
  }> {
    const page = clampPage(opts.page);
    const pageSize = clampPageSize(opts.pageSize);

    const rows = (await this.dataSource.query(
      `SELECT t."id" AS "threadId",
              t."session_id" AS "sessionId",
              t."last_active_at" AS "lastActiveAt",
              s."title" AS "title",
              s."titleSource" AS "titleSource",
              s."status" AS "status",
              s."waitingFor" AS "waitingFor",
              s."createdAt" AS "createdAt"
         FROM "agent_thread" t
         INNER JOIN "agent_sessions" s ON s."id" = t."session_id"
        WHERE t."employee_id" = $1
          AND t."user_id" = $2
          AND t."principal_kind" = 'user'
          AND t."session_id" IS NOT NULL
        ORDER BY t."last_active_at" DESC, t."id" DESC
        LIMIT $3 OFFSET $4`,
      [employeeId, userId, pageSize, (page - 1) * pageSize],
    )) as Array<Omit<EmployeeDeskSessionHistoryRow, "needsMe">>;

    const countRows = (await this.dataSource.query(
      `SELECT COUNT(*)::int AS "total"
         FROM "agent_thread" t
         INNER JOIN "agent_sessions" s ON s."id" = t."session_id"
        WHERE t."employee_id" = $1
          AND t."user_id" = $2
          AND t."principal_kind" = 'user'
          AND t."session_id" IS NOT NULL`,
      [employeeId, userId],
    )) as { total: number }[];
    const total = Number(countRows[0]?.total ?? 0);

    // R68-C2：`needsMe` 在服务端派生（`kind === "approval"`），SQL 只多取一列
    // `waitingFor`。放在 SQL 之外而不是 `CASE WHEN`：前缀判据必须与
    // `waitingForApproval` 同源，SQL 里再写一遍字面量就是第二个事实源。
    return {
      data: rows.map((row) => ({
        ...row,
        needsMe: classifyWaitingFor(row.waitingFor).kind === "approval",
      })),
      total,
      page,
      pageSize,
    };
  }

  /**
   * 工位列表聚合（§2.2A）：某用户在给定员工集合下的线程数与最近活跃时间。
   * 返回 `Map<employeeId, { count, lastActiveAt }>`；未出现在 Map 里的员工计 0、
   * `lastActiveAt` 为 null。单次 `IN` 集合查询，无 N+1。
   */
  async aggregateUserThreads(
    userId: number,
    employeeIds: string[],
  ): Promise<Map<string, { count: number; lastActiveAt: Date | null }>> {
    const agg = new Map<string, { count: number; lastActiveAt: Date | null }>();
    if (employeeIds.length === 0) return agg;
    const threads = await this.threadRepo.find({
      where: {
        userId,
        principalKind: "user",
        employeeId: In(employeeIds),
      },
    });
    for (const thread of threads) {
      const row = agg.get(thread.employeeId) ?? {
        count: 0,
        lastActiveAt: null as Date | null,
      };
      row.count += 1;
      if (thread.lastActiveAt) {
        if (!row.lastActiveAt || thread.lastActiveAt > row.lastActiveAt) {
          row.lastActiveAt = thread.lastActiveAt;
        }
      }
      agg.set(thread.employeeId, row);
    }
    return agg;
  }

  /**
   * 员工配额治理 v1（§3.2 A-2）：某用户在给定员工集合下的三条配额用量。
   *
   * 事实源是 `agent_thread`（`principal_kind='user'` + `user_id` +
   * `employee_id`），**不新建用量事件表**。日期列用实体的 `createdAt`
   * （映射 `created_at` @CreateDateColumn），不猜列名；状态列用 `status`。
   *
   * 一条 `IN` 集合查询 + 内存分桶，无 N+1：
   *  - `today`：createdAt >= 当日 UTC 00:00；
   *  - `last30Days`：createdAt >= now - 30×24h（滚动窗口，非自然月）；
   *  - `active`：非终态（active/idle），**不限创建时间**（老线程仍占并发槽）。
   *
   * 未出现在 Map 里的员工三条均计 0。既有 `aggregateUserThreads` 的
   * `count` / `lastActiveAt` 语义逐字不变，两个方法互不改写。
   *
   * @param now 可注入时钟（verdict / e2e 断言用）。
   */
  async aggregateQuotaUsage(
    userId: number,
    employeeIds: string[],
    now: Date = new Date(),
  ): Promise<
    Map<string, { today: number; last30Days: number; active: number }>
  > {
    const usage = new Map<
      string,
      { today: number; last30Days: number; active: number }
    >();
    if (employeeIds.length === 0) return usage;

    const utcDayStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
    const rollingWindowStart = new Date(
      now.getTime() - 30 * 24 * 60 * 60 * 1000,
    );

    const threads = await this.threadRepo.find({
      where: {
        userId,
        principalKind: "user",
        employeeId: In(employeeIds),
      },
    });

    for (const thread of threads) {
      const row = usage.get(thread.employeeId) ?? {
        today: 0,
        last30Days: 0,
        active: 0,
      };
      const createdAt =
        thread.createdAt instanceof Date
          ? thread.createdAt
          : new Date(thread.createdAt);
      if (createdAt >= rollingWindowStart) {
        row.last30Days += 1;
        if (createdAt >= utcDayStart) row.today += 1;
      }
      if (NON_TERMINAL_THREAD_STATUSES.includes(thread.status)) {
        row.active += 1;
      }
      usage.set(thread.employeeId, row);
    }
    return usage;
  }

  /**
   * Phase 2 三层配额：按 user 维度统计用量。
   *
   * 口径与 `aggregateQuotaUsage` 完全一致：`created_at` 的 UTC 自然日 /
   * 滚动 30 天，`active|idle` 为非终态；只统计 `principal_kind='user'` 的
   * 登录用户线程。走 SQL 聚合，不把线程全量加载进内存。
   */
  async aggregateUserQuotaUsage(
    userId: number,
    now: Date = new Date(),
  ): Promise<EmployeeQuotaUsage> {
    return this.aggregateQuotaByColumn("user_id", userId, now);
  }

  /** Phase 2 三层配额：按 employee 维度统计用量（全部用户/主体）。 */
  async aggregateEmployeeQuotaUsage(
    employeeId: string,
    now: Date = new Date(),
  ): Promise<EmployeeQuotaUsage> {
    return this.aggregateQuotaByColumn("employee_id", employeeId, now);
  }

  /** Phase 2 三层配额：按 node 维度统计用量（仅带 node_id 的线程）。 */
  async aggregateNodeQuotaUsage(
    nodeId: string,
    now: Date = new Date(),
  ): Promise<EmployeeQuotaUsage> {
    return this.aggregateQuotaByColumn("node_id", nodeId, now);
  }

  /**
   * 三层配额共用的 SQL 分桶。列名来自本方法内的固定联合类型（非用户输入），
   * 值全部参数化；空值直接返回零桶，不查询。
   */
  private async aggregateQuotaByColumn(
    column: "user_id" | "employee_id" | "node_id",
    value: number | string,
    now: Date,
  ): Promise<EmployeeQuotaUsage> {
    if (
      (column === "user_id" &&
        (typeof value !== "number" || !Number.isSafeInteger(value))) ||
      (column !== "user_id" &&
        (typeof value !== "string" || value.trim().length === 0))
    ) {
      return { today: 0, last30Days: 0, active: 0 };
    }
    const utcDayStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
    const rollingWindowStart = new Date(
      now.getTime() - 30 * 24 * 60 * 60 * 1000,
    );
    const principalFilter =
      column === "user_id" ? ` AND "principal_kind" = 'user'` : "";
    const rows = (await this.threadRepo.manager.query(
      `SELECT
         count(*) FILTER (WHERE "created_at" >= $2)::int AS "today",
         count(*) FILTER (WHERE "created_at" >= $3)::int AS "last30Days",
         count(*) FILTER (WHERE "status" IN ('active','idle'))::int AS "active"
       FROM "agent_thread"
       WHERE "${column}" = $1${principalFilter}`,
      [value, utcDayStart, rollingWindowStart],
    )) as EmployeeQuotaUsage[];
    return rows[0] ?? { today: 0, last30Days: 0, active: 0 };
  }

  /**
   * R287-C：**线程关闭 sweep** —— 关联会话已终态、线程仍 `active` 的条件写。
   *
   * ## 为什么是「跨表条件写」而不是「先查后逐行 close」
   *
   * ① 单条 `UPDATE … FROM` 让谓词与终态写入在同一语句里求值，扫描与写之间的
   *    并发变化（会话刚终态 / 线程刚被人手工关闭）由 PG 重新求值，天然幂等；
   * ② 逐行 `close()` 在大表上是 N 次往返 + N 个竞态窗口，且每次都要重新断言
   *    `status='active'`；
   * ③ 本语句**只命中** `thread.status='active'` 且 session 终态的行 ⇒ 活跃会话的
   *    线程一行都不会被动（ADR-026 条件写纪律）。
   *
   * ## 为什么 join 用 `INNER JOIN` 而不是 `LEFT JOIN … IS NULL`
   *
   * 线程的 `session_id` 可空（迁移 211 允许），无会话关联的线程**没有任何终态依据**：
   * `INNER JOIN` 让这些行天然不命中，不需要额外谓词，也不会被误判成「会话已结束」。
   *
   * @param now 可注入时钟（e2e 断言用）：`closed_at` 与谓词无时间关系，仅用于写入值。
   * @returns 实际被置 closed 的行数（affected 口径）。
   */
  async closeStaleThreads(now: Date = new Date()): Promise<number> {
    const terminal = AGENT_TERMINAL_STATUSES;
    const params: unknown[] = [now, ...terminal];
    const statusPlaceholders = terminal
      .map((_, idx) => `$${idx + 2}`)
      .join(", ");
    const raw = await this.dataSource.query(
      `UPDATE "agent_thread" AS t
          SET "status" = 'closed',
              "closed_at" = $1,
              "updated_at" = $1
         FROM "agent_sessions" AS s
        WHERE s."id" = t."session_id"
          AND t."status" = 'active'
          AND s."status" IN (${statusPlaceholders})
        RETURNING t."id"`,
      params,
    );
    // pg 驱动对 `UPDATE … RETURNING` 的返回形状随客户端版本不同：
    // TypeORM 在这里实测返回 `[rows, rowCount]`（见 R287-C e2e 的反证：
    // 直接取 `raw.length` 会把 4 行误报成 2）。兼容两种形状，只认 RETURNING 行。
    const rows: { id: string }[] =
      Array.isArray(raw) && Array.isArray(raw[0])
        ? (raw[0] as { id: string }[])
        : (raw as { id: string }[]);
    return rows.length;
  }
}

/** 实体行 → 求值读面（元素级防御：jsonb 里的非字符串元素被丢弃）。 */
function toEvaluationSnapshot(
  thread: AgentThread,
): EmployeeThreadEvaluationSnapshot {
  const rawUserId = thread.userId;
  return {
    id: thread.id,
    employeeId: thread.employeeId,
    userId:
      rawUserId === null || rawUserId === undefined ? null : Number(rawUserId),
    principalKind: thread.principalKind ?? "user",
    employeeVersionId: thread.employeeVersionId,
    nodeId: thread.nodeId ?? null,
    status: thread.status,
    sessionCapabilities: Array.isArray(thread.sessionCapabilities)
      ? thread.sessionCapabilities.filter(
          (key): key is string => typeof key === "string",
        )
      : [],
    sessionResourceScope: thread.sessionResourceScope ?? null,
  };
}
