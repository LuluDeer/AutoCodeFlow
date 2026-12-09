import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, FindOptionsWhere, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { parseResourceScope } from "./evaluation/employee-scope-evaluator";
import { AgentThread, AgentThreadStatus } from "./entities/agent-thread.entity";
import { Employee } from "./entities/employee.entity";
import { EmployeeVersion } from "./entities/employee-version.entity";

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
 */
export interface CreateEmployeeThreadForSessionInput {
  employeeId: string;
  /** `users.id`（integer）。 */
  userId: number;
  /** 未传 = 取 `employee.currentVersionId`；传入则校验归属 + published。 */
  employeeVersionId?: string | null;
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
  userId: number;
  employeeVersionId: string;
  nodeId: string | null;
  status: AgentThreadStatus;
  sessionCapabilities: string[];
  sessionResourceScope: string | null;
}

const MAX_SESSION_RESOURCE_SCOPE_LENGTH = 256;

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

    const userId = input.userId;
    if (!Number.isSafeInteger(userId) || userId <= 0) {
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
      userId,
      employeeVersionId: version.id,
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
        employeeVersionId: true,
        nodeId: true,
        status: true,
        sessionCapabilities: true,
        sessionResourceScope: true,
      },
    });
    if (!thread) return null;
    return {
      id: thread.id,
      employeeId: thread.employeeId,
      userId: Number(thread.userId),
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
}
