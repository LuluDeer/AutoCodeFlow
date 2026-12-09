import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import { QueryFailedError, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import { CreateEmployeeGrantDto } from "./dto/employee-grant.dto";
import { EmployeeGrant } from "./entities/employee-grant.entity";
import { Employee } from "./entities/employee.entity";

/** PostgreSQL 自定义 SQLSTATE：`employee_grant` 收窄触发器统一用它报错。 */
const SQLSTATE_GRANT_NARROWING = "ACF42";
/** 部分唯一索引 `uq_employee_grant_active` 的冲突码。 */
const SQLSTATE_UNIQUE_VIOLATION = "23505";

/** 取 QueryFailedError 的 driverError；非 TypeORM 驱动错误返回 null。 */
function driverErrorOf(
  err: unknown,
): { code?: string; message?: string } | null {
  if (!(err instanceof QueryFailedError)) return null;
  const driver = (err as QueryFailedError & { driverError?: unknown })
    .driverError;
  if (!driver || typeof driver !== "object") return null;
  return driver as { code?: string; message?: string };
}

/**
 * 切片 2（R283-A）：`employee_grant` CRUD。
 *
 * ## 收窄校验为什么不在服务里重写
 *
 * 迁移 `1790000000211` 的 `employee_grant_narrowing_guard` 触发器已经对**任何写
 * 路径**（管理 API / 批量导入 / 修复 SQL）做 D-42 校验。服务层再实现一遍只会
 * 产生两套口径，且能绕过触发器的路径仍然绕过。故创建路径只捕获 SQLSTATE 并翻译：
 *   · `ACF42` → `EMPLOYEE_GRANT_INVALID`（400，`reason` 透传触发器文案）；
 *   · `23505` → `EMPLOYEE_GRANT_ALREADY_ACTIVE`（409，部分唯一索引冲突）。
 *
 * ## 撤销为什么是条件写
 *
 * `UPDATE … WHERE id AND status='active'`：并发撤销 / 撤销后被别处改写时命中 0 行，
 * 抛 `EMPLOYEE_GRANT_NOT_ACTIVE` 409（ADR-026：不得用旧快照无条件盖回状态）。
 *
 * ## 审计
 *
 * 审计是 best-effort，且**不进事务**（与 EmployeeVersionService 同款纪律：审计失败
 * 不得放大成业务失败）。
 */
@Injectable()
export class EmployeeGrantService {
  private readonly logger = new Logger(EmployeeGrantService.name);

  constructor(
    @InjectRepository(EmployeeGrant)
    private readonly grantRepo: Repository<EmployeeGrant>,
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee>,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /** 某员工的授权列表（新建在前）。员工不存在 → 404。 */
  async list(employeeId: string): Promise<EmployeeGrant[]> {
    await this.requireEmployee(employeeId);
    return this.grantRepo.find({
      where: { employeeId },
      order: { grantedAt: "DESC" },
    });
  }

  /** 创建授权：落库校验全部交给 DB 触发器/部分唯一索引。 */
  async create(
    employeeId: string,
    dto: CreateEmployeeGrantDto,
    user?: AuthUser | null,
  ): Promise<EmployeeGrant> {
    await this.requireEmployee(employeeId);

    // 显式生成 uuid：部分唯一索引冲突时也要能稳定拿到标识符，不依赖驱动 RETURNING。
    const id = randomUUID();
    try {
      await this.grantRepo.insert({
        id,
        employeeId,
        userId: dto.userId,
        parentGrantId: dto.parentGrantId ?? null,
        capabilitySubset: dto.capabilitySubset ?? [],
        scopeJson: dto.scopeJson ?? {},
        quota: dto.quota ?? {},
        deviceBinding: dto.deviceBinding ?? [],
        expiryAt: dto.expiryAt ? new Date(dto.expiryAt) : null,
        status: "active",
        grantedBy: user?.username ?? null,
        revokedAt: null,
      });
    } catch (err: unknown) {
      const driver = driverErrorOf(err);
      if (driver?.code === SQLSTATE_GRANT_NARROWING) {
        // 透传触发器 reason（保留原文，便于调用侧与审计归因到具体收窄规则）。
        throw new AppError(ErrorCode.EMPLOYEE_GRANT_INVALID, {
          reason: driver.message ?? "",
        });
      }
      if (driver?.code === SQLSTATE_UNIQUE_VIOLATION) {
        throw new AppError(ErrorCode.EMPLOYEE_GRANT_ALREADY_ACTIVE, {
          employeeId,
          userId: dto.userId,
        });
      }
      throw err;
    }

    const saved = await this.grantRepo.findOne({
      where: { id, employeeId },
    });
    if (!saved) {
      // 插入成功却读不到 = 行被并发删除；按不存在处理（防御性分支）。
      throw new AppError(ErrorCode.EMPLOYEE_GRANT_NOT_FOUND, { grantId: id });
    }

    await this.writeAudit({
      userId: user?.id,
      username: user?.username,
      action: "employee.grant.create",
      resourceId: saved.id,
      detail: {
        employeeId,
        userId: saved.userId,
        parentGrantId: saved.parentGrantId,
        capabilitySubset: saved.capabilitySubset,
      },
    });
    return saved;
  }

  /** 撤销授权：条件写只命中 `status='active'` 的行。 */
  async revoke(
    employeeId: string,
    grantId: string,
    user?: AuthUser | null,
  ): Promise<EmployeeGrant> {
    const existing = await this.grantRepo.findOne({
      where: { id: grantId, employeeId },
    });
    if (!existing) {
      throw new AppError(ErrorCode.EMPLOYEE_GRANT_NOT_FOUND, { grantId });
    }

    const result = await this.grantRepo.update(
      { id: grantId, employeeId, status: "active" },
      { status: "revoked", revokedAt: new Date() },
    );
    if (!result.affected) {
      throw new AppError(ErrorCode.EMPLOYEE_GRANT_NOT_ACTIVE, { grantId });
    }

    const revoked = await this.grantRepo.findOne({
      where: { id: grantId, employeeId },
    });
    if (!revoked) {
      throw new AppError(ErrorCode.EMPLOYEE_GRANT_NOT_FOUND, { grantId });
    }

    await this.writeAudit({
      userId: user?.id,
      username: user?.username,
      action: "employee.grant.revoke",
      resourceId: grantId,
      detail: {
        employeeId,
        userId: revoked.userId,
        status: "revoked",
      },
    });
    return revoked;
  }

  private async requireEmployee(employeeId: string): Promise<Employee> {
    const employee = await this.employeeRepo.findOne({
      where: { id: employeeId },
    });
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }
    return employee;
  }

  private async writeAudit(payload: {
    userId?: number;
    username?: string;
    action: string;
    resourceId: string;
    detail?: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: payload.userId,
        username: payload.username,
        action: payload.action,
        resource: "employee",
        resourceId: payload.resourceId,
        detail: payload.detail as Record<string, any>,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit write failed for ${payload.action}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
