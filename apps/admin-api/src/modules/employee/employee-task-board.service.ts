import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { QueryFailedError, Repository } from "typeorm";

import { AuditService } from "../audit/audit.service";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { UserRole } from "../users/entities/user.entity";
import { Employee } from "./entities/employee.entity";
import { EmployeeGrant } from "./entities/employee-grant.entity";
import { EmployeeTaskBoard } from "./entities/employee-task-board.entity";
import {
  EmployeeTaskBoardItemDto,
  EmployeeTaskBoardListDto,
  EmployeeTaskBoardUpsertRequestDto,
} from "./dto/employee-task-board.dto";

/** §2.1：工作事实列表默认页大小（上限由 clampPageSize 统一钳到 100）。 */
const TASK_BOARD_DEFAULT_PAGE_SIZE = 20;
/** §2.1：state 上限 64 KiB（与迁移 CHECK 的 octet_length 同一数值）。 */
const MAX_STATE_BYTES = 64 * 1024;
const MAX_ENTITY_TYPE_LENGTH = 64;
const MAX_ENTITY_ID_LENGTH = 128;

/** 写回执：`created` 仅供 controller 决定 201/200，不进入响应体。 */
export interface TaskBoardUpsertResult {
  created: boolean;
  row: EmployeeTaskBoardItemDto;
}

/**
 * 工作事实看板 v1（R358 切片 A）：员工工作事实的结构化读写 + 乐观锁。
 *
 * ## 授权口径（§2.1 A-2）
 *
 * 所有端点在 service 层统一收口：员工不存在 → 404 `EMPLOYEE_NOT_FOUND`；
 * ADMIN 直接放行；非 ADMIN 必须持有该员工 `principalKind=user`、`status=active`
 * 且未过期的 grant，否则 403 `EMPLOYEE_GRANT_MISSING`（无授权/已撤销/已过期
 * 同码，不泄露细节差异）。
 *
 * ## 并发口径（§2.1 A-4）
 *
 * 更新一律 `UPDATE ... WHERE id + employee_id + entity_type + entity_id + version`
 * 条件写；affected=0 时回读当前行并抛 `TASK_BOARD_VERSION_CONFLICT`，错误
 * params 带 `currentVersion`/`currentState` 供客户端刷新后重试（state 只回给
 * 有 grant/ADMIN 的调用者——本方法在授权校验之后才会走到这里）。
 *
 * ## 审计
 *
 * best-effort（与 EmployeeDeskService 同款取舍）：失败只 warn，不回滚已落库的
 * 事实。detail 只记 `{employeeId,entityType,entityId,version}`，**不写 state
 * 明文**（契约 §2.1 A-4）。
 */
@Injectable()
export class EmployeeTaskBoardService {
  private readonly logger = new Logger(EmployeeTaskBoardService.name);

  constructor(
    @InjectRepository(EmployeeTaskBoard)
    private readonly boardRepo: Repository<EmployeeTaskBoard>,
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee>,
    @InjectRepository(EmployeeGrant)
    private readonly grantRepo: Repository<EmployeeGrant>,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /** GET /api/employee-desk/:employeeId/task-board：分页列表。 */
  async list(
    employeeId: string,
    user: AuthUser,
    opts: { page?: number; pageSize?: number } = {},
  ): Promise<EmployeeTaskBoardListDto> {
    await this.requireAccess(employeeId, user);
    const page = clampPage(opts.page);
    const pageSize = clampPageSize(opts.pageSize, TASK_BOARD_DEFAULT_PAGE_SIZE);

    const [rows, total] = await this.boardRepo.findAndCount({
      where: { employeeId },
      order: { updatedAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return {
      data: rows.map((row) => this.toItem(row)),
      total,
      page,
      pageSize,
    };
  }

  /** GET /api/employee-desk/:employeeId/task-board/:entityType/:entityId。 */
  async getOne(
    employeeId: string,
    entityType: string,
    entityId: string,
    user: AuthUser,
  ): Promise<EmployeeTaskBoardItemDto> {
    this.assertKey(entityType, entityId);
    await this.requireAccess(employeeId, user);
    const row = await this.boardRepo.findOne({
      where: { employeeId, entityType, entityId },
    });
    if (!row) {
      throw new AppError(ErrorCode.TASK_BOARD_NOT_FOUND, {
        employeeId,
        entityType,
        entityId,
      });
    }
    return this.toItem(row);
  }

  /**
   * PUT /api/employee-desk/:employeeId/task-board/:entityType/:entityId。
   *
   * 语义（§2.1 A-4）：
   *  · 行不存在 + expectedVersion 省略/0 ⇒ 新建 version=1；
   *  · 行不存在 + expectedVersion ≥1 ⇒ 404（客户端预期的是更新）；
   *  · 行存在 + expectedVersion 省略/0 ⇒ 409 `TASK_BOARD_ALREADY_EXISTS`；
   *  · 行存在 + expectedVersion ≥1 ⇒ 条件更新，version+1；0 行 ⇒ 409
   *    `TASK_BOARD_VERSION_CONFLICT`（params.currentVersion/currentState）。
   */
  async upsert(
    employeeId: string,
    entityType: string,
    entityId: string,
    dto: EmployeeTaskBoardUpsertRequestDto,
    user: AuthUser,
  ): Promise<TaskBoardUpsertResult> {
    this.assertKey(entityType, entityId);
    const state = this.normalizeState(dto.state);
    await this.requireAccess(employeeId, user);

    const expected = dto.expectedVersion;
    const createIntent =
      expected === undefined || expected === null || expected === 0;
    const existing = await this.boardRepo.findOne({
      where: { employeeId, entityType, entityId },
    });

    if (!existing) {
      if (!createIntent) {
        throw new AppError(ErrorCode.TASK_BOARD_NOT_FOUND, {
          employeeId,
          entityType,
          entityId,
        });
      }
      try {
        const saved = await this.boardRepo.save(
          this.boardRepo.create({
            employeeId,
            entityType,
            entityId,
            state,
            version: 1,
            updatedByThread: null,
            updatedByUserId: user.id,
          }),
        );
        await this.auditCreate(employeeId, saved);
        return { created: true, row: this.toItem(saved) };
      } catch (err: unknown) {
        // 并发双新建：唯一约束是最终仲裁者，映射为契约里的 409 稳定码。
        if (isUniqueViolation(err)) {
          throw new AppError(ErrorCode.TASK_BOARD_ALREADY_EXISTS, {
            employeeId,
            entityType,
            entityId,
          });
        }
        // 极端 JSON（lone surrogate / jsonb text 超限）在 DB CHECK 才暴露时，
        // 也必须落回 400 TASK_BOARD_INVALID_STATE，而不是 500。
        if (isInvalidStateDbError(err)) {
          throw new AppError(ErrorCode.TASK_BOARD_INVALID_STATE, {
            detail: "state rejected by database constraints",
          });
        }
        throw err;
      }
    }

    if (createIntent) {
      throw new AppError(ErrorCode.TASK_BOARD_ALREADY_EXISTS, {
        employeeId,
        entityType,
        entityId,
      });
    }

    let result: { affected?: number | null };
    try {
      result = await this.boardRepo
        .createQueryBuilder()
        .update(EmployeeTaskBoard)
        .set({
          state,
          // 表达式更新：version 在 DB 内自增，避免应用侧读-改-写丢并发。
          version: () => '"version" + 1',
          updatedByUserId: user.id,
          updatedByThread: null,
          updatedAt: () => "now()",
        })
        .where(
          `"employee_id" = :employeeId
            AND "entity_type" = :entityType
            AND "entity_id" = :entityId
            AND "version" = :expected`,
          { employeeId, entityType, entityId, expected },
        )
        .execute();
    } catch (err: unknown) {
      if (isInvalidStateDbError(err)) {
        throw new AppError(ErrorCode.TASK_BOARD_INVALID_STATE, {
          detail: "state rejected by database constraints",
        });
      }
      throw err;
    }

    if (!result.affected) {
      const current = await this.boardRepo.findOne({
        where: { employeeId, entityType, entityId },
      });
      if (!current) {
        throw new AppError(ErrorCode.TASK_BOARD_NOT_FOUND, {
          employeeId,
          entityType,
          entityId,
        });
      }
      throw new AppError(ErrorCode.TASK_BOARD_VERSION_CONFLICT, {
        employeeId,
        entityType,
        entityId,
        currentVersion: current.version,
        currentState: current.state,
      });
    }

    const updated = await this.boardRepo.findOne({
      where: { employeeId, entityType, entityId },
    });
    if (!updated) {
      // 条件更新成功后行被并发删除：事实已不存在，按 404 返回。
      throw new AppError(ErrorCode.TASK_BOARD_NOT_FOUND, {
        employeeId,
        entityType,
        entityId,
      });
    }
    await this.auditUpdate(employeeId, updated);
    return { created: false, row: this.toItem(updated) };
  }

  /**
   * 统一授权闸门：员工存在性 + ADMIN 放行 + active 未过期 user grant。
   * 错误码复用员工域稳定码（§2.1 A-2）。
   */
  private async requireAccess(
    employeeId: string,
    user: AuthUser,
  ): Promise<Employee> {
    const employee = await this.employeeRepo.findOne({
      where: { id: employeeId },
    });
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }
    if (user.role === UserRole.ADMIN) return employee;

    const grant = await this.grantRepo.findOne({
      where: {
        employeeId,
        userId: user.id,
        principalKind: "user",
        status: "active",
      },
    });
    if (!grant || (grant.expiryAt && grant.expiryAt.getTime() <= Date.now())) {
      throw new AppError(ErrorCode.EMPLOYEE_GRANT_MISSING, { employeeId });
    }
    return employee;
  }

  /**
   * state 校验：必须是 JSON object（非 null / 非数组）且 UTF-8 序列化 ≤64 KiB。
   * 统一抛 `TASK_BOARD_INVALID_STATE`（400），不落库。
   */
  private normalizeState(raw: unknown): Record<string, unknown> {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      throw new AppError(ErrorCode.TASK_BOARD_INVALID_STATE, {
        detail: "state must be a JSON object",
      });
    }
    let serialized: string | undefined;
    try {
      serialized = JSON.stringify(raw);
    } catch {
      throw new AppError(ErrorCode.TASK_BOARD_INVALID_STATE, {
        detail: "state must be JSON-serializable",
      });
    }
    if (
      serialized === undefined ||
      Buffer.byteLength(serialized, "utf8") > MAX_STATE_BYTES
    ) {
      throw new AppError(ErrorCode.TASK_BOARD_INVALID_STATE, {
        detail: "state must be <= 65536 bytes",
      });
    }
    return raw as Record<string, unknown>;
  }

  /** 路径键长度守卫：超长时给 400 而不是让 PG 抛 22001（500）。 */
  private assertKey(entityType: string, entityId: string): void {
    if (
      !entityType ||
      entityType.length > MAX_ENTITY_TYPE_LENGTH ||
      !entityId ||
      entityId.length > MAX_ENTITY_ID_LENGTH
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `entityType must be 1..${MAX_ENTITY_TYPE_LENGTH} chars and entityId must be 1..${MAX_ENTITY_ID_LENGTH} chars`,
      });
    }
  }

  private toItem(row: EmployeeTaskBoard): EmployeeTaskBoardItemDto {
    return {
      id: row.id,
      employeeId: row.employeeId,
      entityType: row.entityType,
      entityId: row.entityId,
      state: row.state,
      version: row.version,
      updatedByUserId: row.updatedByUserId,
      updatedByThread: row.updatedByThread,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  /** 审计：create（detail 不含 state 明文）。 */
  private async auditCreate(
    employeeId: string,
    row: EmployeeTaskBoard,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action: "employee.task_board.create",
        resource: "employee",
        resourceId: employeeId,
        detail: {
          employeeId,
          entityType: row.entityType,
          entityId: row.entityId,
          version: row.version,
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit write failed for employee.task_board.create: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  /** 审计：update（detail 不含 state 明文）。 */
  private async auditUpdate(
    employeeId: string,
    row: EmployeeTaskBoard,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action: "employee.task_board.update",
        resource: "employee",
        resourceId: employeeId,
        detail: {
          employeeId,
          entityType: row.entityType,
          entityId: row.entityId,
          version: row.version,
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit write failed for employee.task_board.update: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}

/** 取 PG 错误码：TypeORM 把 driverError 的属性平铺到 QueryFailedError 上。 */
function pgErrorCode(err: unknown): string | null {
  if (!(err instanceof QueryFailedError)) return null;
  const code =
    (err as QueryFailedError & { code?: unknown }).code ??
    (err as QueryFailedError & { driverError?: { code?: unknown } }).driverError
      ?.code;
  return typeof code === "string" ? code : null;
}

/** PG 唯一约束冲突（23505）。 */
function isUniqueViolation(err: unknown): boolean {
  return pgErrorCode(err) === "23505";
}

/**
 * state 在 DB 层被拒：CHECK 违反（23514）或 JSON/文本表示非法
 * （22P02 invalid_text_representation / 22025 invalid_escape_sequence）。
 */
function isInvalidStateDbError(err: unknown): boolean {
  const code = pgErrorCode(err);
  return code === "23514" || code === "22P02" || code === "22025";
}
