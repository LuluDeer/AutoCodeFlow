import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import {
  DataSource,
  EntityManager,
  In,
  QueryFailedError,
  Repository,
} from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  guardDistinctApprover,
  resolveSodSelfApprovalPolicy,
} from "../../common/authz/sod.util";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AuditService } from "../audit/audit.service";
import { UserNotificationService } from "../user-notification/user-notification.service";
import { User } from "../users/entities/user.entity";
import { notifyPendingGrantRequest } from "../approval-center/approval-recipient.util";
import {
  EmployeeGrantRequestApproveResponseDto,
  EmployeeGrantRequestBatchDecisionDto,
  EmployeeGrantRequestBatchFailureDto,
  EmployeeGrantRequestBatchResultDto,
  EmployeeGrantRequestBatchSuccessDto,
  EmployeeGrantRequestCancelDto,
  EmployeeGrantRequestCancelResponseDto,
  EmployeeGrantRequestCreateDto,
  EmployeeGrantRequestDecisionDto,
  EmployeeGrantRequestItemDto,
  EmployeeGrantRequestListDto,
  EmployeeGrantRequestMineItemDto,
  EmployeeGrantRequestMineListDto,
  EmployeeGrantRequestRejectResponseDto,
  EmployeeGrantRequestResponseDto,
  EmployeeGrantRequestSummaryDto,
} from "./dto/employee-grant-request.dto";
import { EmployeeGrant } from "./entities/employee-grant.entity";
import { EmployeeGrantRequest } from "./entities/employee-grant-request.entity";
import { EmployeeVersion } from "./entities/employee-version.entity";
import { Employee } from "./entities/employee.entity";
import { EMPLOYEE_ADVISORY_LOCK_SQL } from "./employee-grant.service";

/** 申请列表默认页大小（§2.1 A-2/A-3：默认 20、上限 100）。 */
const REQUEST_DEFAULT_PAGE_SIZE = 20;
/** 部分唯一索引 `uq_employee_grant_active` / `uq_employee_grant_request_pending` 的冲突码。 */
const SQLSTATE_UNIQUE_VIOLATION = "23505";

/** 取 QueryFailedError 的 driverError.code；非 TypeORM 驱动错误返回 undefined。 */
function driverErrorCode(err: unknown): string | undefined {
  if (!(err instanceof QueryFailedError)) return undefined;
  const driver = (err as QueryFailedError & { driverError?: unknown })
    .driverError;
  if (!driver || typeof driver !== "object") return undefined;
  return (driver as { code?: string }).code;
}

/**
 * 取业务错误码。**不能用 `err instanceof AppError`**：AppError 构造器按状态码
 * 把原型改挂到 NestJS 内置异常类（app-error.ts），已构造实例对 AppError 的
 * instanceof 恒为 false；这里按实例自带的 errorCode 字段（AppError 独有）判别。
 */
function appErrorCodeOf(err: unknown): string | null {
  const code = (err as { errorCode?: unknown } | null)?.errorCode;
  return typeof code === "string" ? code : null;
}

/** 管理队列行：申请实体 + 批量回填的员工名 / 申请人身份。 */
export type EmployeeGrantRequestWithIdentity = EmployeeGrantRequest & {
  employeeName: string;
  username: string | null;
  email: string | null;
};

/**
 * R347 切片 A：员工授权申请 v1（契约 `docs/plan/employee-grant-request-v1.md`
 * §2.1 A-2 / A-3）。
 *
 * ## 状态机与 grant 的边界
 *
 * 申请是独立生命周期实体（见迁移 222 头注）。`approve` 在同一事务里锁申请行、
 * 校验员工/当前版本已发布、复用或创建默认 grant、再把申请置 approved；`grant_id`
 * 是唯一桥接。`reject` 只改申请，不建 grant。同一员工 × 同一用户的第二条 pending
 * 由部分唯一索引兜底（服务层先查、并发 23505 再翻译成稳定错误码）。
 *
 * ## 锁与幂等
 *
 * approve 在事务内先 `SELECT ... FOR UPDATE` 申请行：同一条申请的并发审批被串行化，
 * 第二个事务看到非 pending 直接 409 且零副作用。创建 grant 前再拿员工级
 * advisory lock（与 `EmployeeGrantService.create` / 版本发布同一把锁），避免与
 * 管理端手工授权并发撞唯一索引；仍保留 23505 → 回读既有 active grant 的幂等兜底
 * （用 SAVEPOINT，PG 事务内唯一冲突后必须回滚到保存点才能继续查询）。
 *
 * ## 审计
 *
 * 四个 action 全部在事务提交后 best-effort 写（失败只 warn，不回滚业务）：
 * `employee.grant.request.create` / `.approve` / `.reject` / `.cancel`，resource 固定
 * `employee_grant_request`，resourceId 为申请 id。
 *
 * R354 补第四态 `cancelled`：申请人本人撤 pending 时只用一条带
 * `id + user_id + status='pending'` 的条件 UPDATE 改状态，不建 grant、不占
 * pending 唯一槽；审计 `employee.grant.request.cancel` 同属 best-effort。
 */
@Injectable()
export class EmployeeGrantRequestService {
  private readonly logger = new Logger(EmployeeGrantRequestService.name);

  constructor(
    @InjectRepository(EmployeeGrantRequest)
    private readonly requestRepo: Repository<EmployeeGrantRequest>,
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee>,
    @InjectRepository(EmployeeVersion)
    private readonly versionRepo: Repository<EmployeeVersion>,
    @InjectRepository(EmployeeGrant)
    private readonly grantRepo: Repository<EmployeeGrant>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    private readonly notifications: UserNotificationService | null = null,
    @Optional()
    private readonly config?: ConfigService | null,
  ) {}

  /**
   * `POST /api/employee-desk/:employeeId/access-requests`：提交一次申请。
   *
   * 校验顺序与契约 §2.1 A-2 一致：员工存在 → 已发布 → 无 active 未过期 grant →
   * 无 pending 申请 → 插 pending。成功返回 `{id,status:'pending',requestedAt}`。
   */
  async create(
    employeeId: string,
    dto: EmployeeGrantRequestCreateDto,
    user: AuthUser,
  ): Promise<EmployeeGrantRequestResponseDto> {
    const employee = await this.employeeRepo.findOne({
      where: { id: employeeId },
    });
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }
    await this.assertEmployeePublished(employee);

    const existingGrant = await this.grantRepo.findOne({
      where: {
        employeeId,
        userId: user.id,
        principalKind: "user",
        status: "active",
      },
    });
    if (existingGrant && this.isUnexpired(existingGrant)) {
      throw new AppError(ErrorCode.EMPLOYEE_GRANT_ALREADY_ACTIVE, {
        employeeId,
        userId: user.id,
      });
    }

    const pending = await this.requestRepo.findOne({
      where: { employeeId, userId: user.id, status: "pending" },
    });
    if (pending) {
      throw new AppError(ErrorCode.EMPLOYEE_GRANT_REQUEST_PENDING, {
        employeeId,
        userId: user.id,
      });
    }

    const id = randomUUID();
    const requestedAt = new Date();
    try {
      await this.requestRepo.insert({
        id,
        employeeId,
        userId: user.id,
        status: "pending",
        reason: dto.reason ?? null,
        decisionNote: null,
        requestedAt,
        decidedAt: null,
        decidedBy: null,
        grantId: null,
      });
    } catch (err: unknown) {
      // 并发同键：部分唯一索引兜底；对调用方仍是稳定 409（不泄露内部 SQLSTATE）。
      if (driverErrorCode(err) === SQLSTATE_UNIQUE_VIOLATION) {
        throw new AppError(ErrorCode.EMPLOYEE_GRANT_REQUEST_PENDING, {
          employeeId,
          userId: user.id,
        });
      }
      throw err;
    }

    await this.writeAudit({
      user,
      action: "employee.grant.request.create",
      resourceId: id,
      detail: {
        employeeId,
        userId: user.id,
        reason: dto.reason ?? null,
        requestedAt,
      },
    });
    // W41 A-3：pending 申请新建后向启用 ADMIN（及生效受托人）写站内通知；fail-open 旁路。
    await notifyPendingGrantRequest({
      notifications: this.notifications,
      dataSource: this.dataSource,
      requestId: id,
      employeeId,
      employeeName: employee.name,
      requesterUserId: user.id,
      requesterUsername: user.username,
      reason: dto.reason ?? null,
      logger: this.logger,
    });
    return { id, status: "pending", requestedAt };
  }

  /**
   * `POST /api/employee-desk/access-requests/:requestId/cancel`（R354 §2.1 A-2）：
   * 申请人本人撤回尚未审批的申请。
   *
   * 先按 `id + user_id` 读一次用于区分 404（不存在/他人）与 409（非 pending）
   * 并取审计用的 employeeId；真正的写入**只带 `id + user_id + status='pending'`**
   * 三个条件，并发下被 approve/reject 抢先时条件 UPDATE 命中 0 行，再读当前状态
   * 给出同样的 404/409 口径。撤销只改申请行，不建 grant、不写 grantId。
   */
  async cancel(
    requestId: string,
    dto: EmployeeGrantRequestCancelDto,
    user: AuthUser,
  ): Promise<EmployeeGrantRequestCancelResponseDto> {
    const request = await this.requestRepo.findOne({
      where: { id: requestId, userId: user.id },
    });
    if (!request) {
      throw new AppError(ErrorCode.EMPLOYEE_GRANT_REQUEST_NOT_FOUND, {
        requestId,
      });
    }
    if (request.status !== "pending") {
      throw new AppError(ErrorCode.EMPLOYEE_GRANT_REQUEST_NOT_PENDING, {
        requestId,
        status: request.status,
      });
    }

    const decidedAt = new Date();
    const updated = await this.requestRepo.update(
      { id: requestId, userId: user.id, status: "pending" },
      {
        status: "cancelled",
        decidedAt,
        decidedBy: user.username,
        decisionNote: dto.reason ?? null,
      },
    );
    if (!updated.affected) {
      const current = await this.requestRepo.findOne({
        where: { id: requestId, userId: user.id },
      });
      if (!current) {
        throw new AppError(ErrorCode.EMPLOYEE_GRANT_REQUEST_NOT_FOUND, {
          requestId,
        });
      }
      throw new AppError(ErrorCode.EMPLOYEE_GRANT_REQUEST_NOT_PENDING, {
        requestId,
        status: current.status,
      });
    }

    await this.writeAudit({
      user,
      action: "employee.grant.request.cancel",
      resourceId: requestId,
      detail: {
        requestId,
        employeeId: request.employeeId,
        userId: user.id,
        reason: dto.reason ?? null,
      },
    });
    return { id: requestId, status: "cancelled", decidedAt };
  }

  /**
   * `GET /api/employee-desk/access-requests`：当前用户本人的申请列表。
   *
   * 只按 `user_id` 过滤（不泄露他人申请）；员工名一次 `IN` 批量回填，无 N+1。
   */
  async listMine(
    user: AuthUser,
    opts: { page?: number; pageSize?: number } = {},
  ): Promise<EmployeeGrantRequestMineListDto> {
    const page = clampPage(opts.page);
    const pageSize = clampPageSize(opts.pageSize, REQUEST_DEFAULT_PAGE_SIZE);
    const [rows, total] = await this.requestRepo.findAndCount({
      where: { userId: user.id },
      order: { requestedAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });

    const employeeIds = [...new Set(rows.map((row) => row.employeeId))];
    const employees =
      employeeIds.length > 0
        ? await this.employeeRepo.find({ where: { id: In(employeeIds) } })
        : [];
    const nameById = new Map(employees.map((e) => [e.id, e.name]));

    const data: EmployeeGrantRequestMineItemDto[] = rows.map((row) => ({
      id: row.id,
      employeeId: row.employeeId,
      employeeName: nameById.get(row.employeeId) ?? row.employeeId,
      status: row.status,
      reason: row.reason,
      requestedAt: row.requestedAt,
      decidedAt: row.decidedAt,
      decisionNote: row.decisionNote,
    }));
    return { data, total, page, pageSize };
  }

  /**
   * `GET /api/employee-grant-requests`：ADMIN 全量队列。
   *
   * 过滤 status（可选）；排序恒为 `requestedAt DESC, id DESC`。员工名与申请人
   * username/email 各一次 `IN` 批量回填（无 N+1）。
   */
  async listAdmin(query: {
    status?: "pending" | "approved" | "rejected" | "cancelled";
    page?: number;
    pageSize?: number;
  }): Promise<EmployeeGrantRequestListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize, REQUEST_DEFAULT_PAGE_SIZE);
    const where = query.status ? { status: query.status } : {};
    const [rows, total] = await this.requestRepo.findAndCount({
      where,
      order: { requestedAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });

    const employeeIds = [...new Set(rows.map((row) => row.employeeId))];
    const userIds = [...new Set(rows.map((row) => row.userId))];
    const [employees, users] = await Promise.all([
      employeeIds.length > 0
        ? this.employeeRepo.find({ where: { id: In(employeeIds) } })
        : Promise.resolve([]),
      userIds.length > 0
        ? this.dataSource.getRepository(User).find({
            where: { id: In(userIds) },
            select: { id: true, username: true, email: true },
          })
        : Promise.resolve([]),
    ]);
    const nameById = new Map(employees.map((e) => [e.id, e.name]));
    const userById = new Map(users.map((u) => [u.id, u]));

    const data: EmployeeGrantRequestItemDto[] = rows.map((row) => {
      const user = userById.get(row.userId);
      return {
        id: row.id,
        employeeId: row.employeeId,
        employeeName: nameById.get(row.employeeId) ?? row.employeeId,
        userId: row.userId,
        username: user?.username ?? null,
        email: user?.email ?? null,
        status: row.status,
        reason: row.reason,
        requestedAt: row.requestedAt,
        decidedAt: row.decidedAt,
        decidedBy: row.decidedBy,
        decisionNote: row.decisionNote,
        grantId: row.grantId,
        createdAt: row.createdAt,
      };
    });
    return { data, total, page, pageSize };
  }

  /** `GET /api/employee-grant-requests/summary`：员工列表页角标。 */
  async summary(): Promise<EmployeeGrantRequestSummaryDto> {
    const pending = await this.requestRepo.count({
      where: { status: "pending" },
    });
    return { pending };
  }

  /**
   * `POST /api/employee-grant-requests/:id/approve`：批准并创建默认 grant。
   *
   * 同一事务：锁申请行 → 404/409 → 员工/版本发布校验 → advisory lock →
   * 复用/创建 grant → 更新申请 approved。审计在提交后 best-effort。
   *
   * W17-1：approve 前先过统一 SoD 自批拦截（guardDistinctApprover）。
   */
  async approve(
    requestId: string,
    dto: EmployeeGrantRequestDecisionDto,
    user: AuthUser,
    options: { sodChecked?: boolean } = {},
  ): Promise<EmployeeGrantRequestApproveResponseDto> {
    const decidedAt = new Date();
    const outcome = await this.dataSource.transaction(async (manager) => {
      const requestRepo = manager.getRepository(EmployeeGrantRequest);
      const request = await requestRepo.findOne({
        where: { id: requestId },
        lock: { mode: "pessimistic_write" },
      });
      if (!request) {
        throw new AppError(ErrorCode.EMPLOYEE_GRANT_REQUEST_NOT_FOUND, {
          requestId,
        });
      }
      if (request.status !== "pending") {
        throw new AppError(ErrorCode.EMPLOYEE_GRANT_REQUEST_NOT_PENDING, {
          requestId,
          status: request.status,
        });
      }

      if (!options.sodChecked) {
        await guardDistinctApprover({
          actorUserId: user.id,
          requesterUserId: request.userId,
          actorRole: user.role,
          policy: resolveSodSelfApprovalPolicy(
            this.config,
            "employee_grant_request",
          ),
          resourceId: requestId,
          writeAudit: (action, detail) =>
            this.writeAudit({ user, action, resourceId: requestId, detail }),
        });
      }

      const employeeRepo = manager.getRepository(Employee);
      const employee = await employeeRepo.findOne({
        where: { id: request.employeeId },
      });
      if (!employee) {
        throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, {
          employeeId: request.employeeId,
        });
      }
      await this.assertEmployeePublished(employee, manager);

      // 与 EmployeeGrantService.create / publishVersion 同一把员工级锁：
      // 手工授权与审批并发时不会撞 `uq_employee_grant_active`。
      await manager.query(EMPLOYEE_ADVISORY_LOCK_SQL, [request.employeeId]);

      const grantRepo = manager.getRepository(EmployeeGrant);
      const existing = await grantRepo.findOne({
        where: {
          employeeId: request.employeeId,
          userId: request.userId,
          principalKind: "user",
          status: "active",
        },
      });
      let grantId: string;
      if (existing && this.isUnexpired(existing, decidedAt)) {
        grantId = existing.id;
      } else {
        if (existing) {
          // 过期 active 行占着部分唯一索引：先懒失效，再插新行（同 grant 服务口径）。
          await grantRepo.update(
            { id: existing.id, status: "active" },
            {
              status: "expired",
              revokedAt: existing.expiryAt ?? decidedAt,
            },
          );
        }
        const newGrantId = randomUUID();
        grantId = newGrantId;
        await manager.query(`SAVEPOINT "employee_grant_request_approve"`);
        try {
          await grantRepo.insert({
            id: newGrantId,
            employeeId: request.employeeId,
            userId: request.userId,
            principalKind: "user",
            principalRef: null,
            parentGrantId: null,
            capabilitySubset: [],
            scopeJson: {},
            quota: {},
            deviceBinding: [],
            expiryAt: null,
            status: "active",
            grantedBy: user.username,
            revokedAt: null,
          });
          await manager.query(
            `RELEASE SAVEPOINT "employee_grant_request_approve"`,
          );
        } catch (err: unknown) {
          if (driverErrorCode(err) !== SQLSTATE_UNIQUE_VIOLATION) throw err;
          // PG 唯一冲突会让当前事务进入 aborted 状态：回滚到保存点后才能继续读。
          await manager.query(
            `ROLLBACK TO SAVEPOINT "employee_grant_request_approve"`,
          );
          const raced = await grantRepo.findOne({
            where: {
              employeeId: request.employeeId,
              userId: request.userId,
              principalKind: "user",
              status: "active",
            },
          });
          if (!raced) throw err;
          grantId = raced.id;
        }
      }

      const updated = await requestRepo.update(
        { id: requestId, status: "pending" },
        {
          status: "approved",
          decidedAt,
          decidedBy: user.username,
          decisionNote: dto.note ?? null,
          grantId,
        },
      );
      if (!updated.affected) {
        throw new AppError(ErrorCode.EMPLOYEE_GRANT_REQUEST_NOT_PENDING, {
          requestId,
          status: "pending",
        });
      }
      return {
        request,
        grantId,
      };
    });

    await this.writeAudit({
      user,
      action: "employee.grant.request.approve",
      resourceId: requestId,
      detail: {
        requestId,
        employeeId: outcome.request.employeeId,
        userId: outcome.request.userId,
        grantId: outcome.grantId,
        note: dto.note ?? null,
        decidedBy: user.username,
      },
    });
    await this.writeNotification({
      userId: outcome.request.userId,
      kind: "employee.grant.request.approved",
      payload: {
        requestId,
        employeeId: outcome.request.employeeId,
        grantId: outcome.grantId,
        ...(dto.note ? { note: dto.note } : {}),
        decidedBy: user.username,
      },
    });
    return {
      id: requestId,
      status: "approved",
      grantId: outcome.grantId,
      decidedAt,
    };
  }

  /**
   * `POST /api/employee-grant-requests/:id/reject`：拒绝 pending 申请。
   *
   * 锁行、仅 pending 可拒；写 decision_note / decided_at / decided_by，不建 grant。
   */
  async reject(
    requestId: string,
    dto: EmployeeGrantRequestDecisionDto,
    user: AuthUser,
  ): Promise<EmployeeGrantRequestRejectResponseDto> {
    const decidedAt = new Date();
    const request = await this.dataSource.transaction(async (manager) => {
      const requestRepo = manager.getRepository(EmployeeGrantRequest);
      const row = await requestRepo.findOne({
        where: { id: requestId },
        lock: { mode: "pessimistic_write" },
      });
      if (!row) {
        throw new AppError(ErrorCode.EMPLOYEE_GRANT_REQUEST_NOT_FOUND, {
          requestId,
        });
      }
      if (row.status !== "pending") {
        throw new AppError(ErrorCode.EMPLOYEE_GRANT_REQUEST_NOT_PENDING, {
          requestId,
          status: row.status,
        });
      }
      const updated = await requestRepo.update(
        { id: requestId, status: "pending" },
        {
          status: "rejected",
          decidedAt,
          decidedBy: user.username,
          decisionNote: dto.note ?? null,
        },
      );
      if (!updated.affected) {
        throw new AppError(ErrorCode.EMPLOYEE_GRANT_REQUEST_NOT_PENDING, {
          requestId,
          status: "pending",
        });
      }
      return row;
    });

    await this.writeAudit({
      user,
      action: "employee.grant.request.reject",
      resourceId: requestId,
      detail: {
        requestId,
        employeeId: request.employeeId,
        userId: request.userId,
        note: dto.note ?? null,
        decidedBy: user.username,
      },
    });
    await this.writeNotification({
      userId: request.userId,
      kind: "employee.grant.request.rejected",
      payload: {
        requestId,
        employeeId: request.employeeId,
        ...(dto.note ? { note: dto.note } : {}),
        decidedBy: user.username,
      },
    });
    return { id: requestId, status: "rejected", decidedAt };
  }

  /**
   * `POST /api/employee-grant-requests/batch-approve`：按 ids 顺序逐条批准。
   *
   * 每条复用 `approve`（自己的事务/行锁/员工锁/审计）；捕获 AppError 只记录
   * errorCode 并继续，非 AppError 原样上抛。允许部分成功，响应保持 ids 顺序。
   */
  async approveMany(
    ids: string[],
    dto: Pick<EmployeeGrantRequestBatchDecisionDto, "note">,
    user: AuthUser,
  ): Promise<EmployeeGrantRequestBatchResultDto> {
    const succeeded: EmployeeGrantRequestBatchSuccessDto[] = [];
    const failed: EmployeeGrantRequestBatchFailureDto[] = [];
    for (const id of ids) {
      try {
        const result = await this.approve(id, { note: dto.note }, user);
        succeeded.push({
          id: result.id,
          status: "approved",
          grantId: result.grantId,
        });
      } catch (err: unknown) {
        const errorCode = appErrorCodeOf(err);
        if (errorCode === null) throw err;
        failed.push({ id, errorCode });
      }
    }
    return { requested: ids.length, succeeded, failed };
  }

  /**
   * `POST /api/employee-grant-requests/batch-reject`：按 ids 顺序逐条拒绝。
   *
   * 语义与 `approveMany` 一致：每条独立事务/锁/审计，可部分成功；失败项保持
   * 原状态且不写审计，非 AppError 上抛。
   */
  async rejectMany(
    ids: string[],
    dto: Pick<EmployeeGrantRequestBatchDecisionDto, "note">,
    user: AuthUser,
  ): Promise<EmployeeGrantRequestBatchResultDto> {
    const succeeded: EmployeeGrantRequestBatchSuccessDto[] = [];
    const failed: EmployeeGrantRequestBatchFailureDto[] = [];
    for (const id of ids) {
      try {
        const result = await this.reject(id, { note: dto.note }, user);
        succeeded.push({ id: result.id, status: "rejected" });
      } catch (err: unknown) {
        const errorCode = appErrorCodeOf(err);
        if (errorCode === null) throw err;
        failed.push({ id, errorCode });
      }
    }
    return { requested: ids.length, succeeded, failed };
  }

  /** 员工已发布 + 当前版本 published（与工位同口径）；否则 409 EMPLOYEE_NOT_PUBLISHED。 */
  private async assertEmployeePublished(
    employee: Employee,
    manager?: EntityManager,
  ): Promise<void> {
    const versionRepo = manager
      ? manager.getRepository(EmployeeVersion)
      : this.versionRepo;
    if (employee.status !== "published" || !employee.currentVersionId) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_PUBLISHED, {
        employeeId: employee.id,
      });
    }
    const version = await versionRepo.findOne({
      where: { id: employee.currentVersionId },
    });
    if (!version || version.status !== "published") {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_PUBLISHED, {
        employeeId: employee.id,
      });
    }
  }

  private isUnexpired(grant: EmployeeGrant, now: Date = new Date()): boolean {
    return !grant.expiryAt || grant.expiryAt.getTime() > now.getTime();
  }

  private async writeAudit(payload: {
    user: AuthUser;
    action: string;
    resourceId: string;
    detail: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: payload.user.id,
        username: payload.user.username,
        action: payload.action,
        resource: "employee_grant_request",
        resourceId: payload.resourceId,
        detail: payload.detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit write failed for ${payload.action}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  /**
   * R359（通知中心 v1）：审批结果的送达副本，best-effort。
   *
   * 调用点在事务提交 + 审计之后：通知失败只 warn，**绝不回滚审批**（通知不是
   * 授权/审计事实源）。`UserNotificationService` 为 @Optional 注入——单测与未
   * 装配通知模块的部署路径保持零破坏。
   */
  private async writeNotification(payload: {
    userId: number;
    kind: string;
    payload: Record<string, unknown>;
  }): Promise<void> {
    if (!this.notifications) return;
    try {
      await this.notifications.create({
        userId: payload.userId,
        kind: payload.kind,
        payload: payload.payload,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Notification write failed for ${payload.kind}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
