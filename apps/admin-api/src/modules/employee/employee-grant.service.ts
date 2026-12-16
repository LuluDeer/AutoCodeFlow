import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { validateSync } from "class-validator";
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
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import {
  BatchCreateEmployeeGrantDto,
  BatchCreateEmployeeGrantResponseDto,
  BatchRevokeEmployeeGrantDto,
  BatchRevokeEmployeeGrantResponseDto,
  CreateEmployeeGrantDto,
  EmployeeGrantWithIdentity,
  UpdateEmployeeGrantQuotaDto,
} from "./dto/employee-grant.dto";
import {
  assertQuotaCompatible,
  parseQuota,
  QUOTA_RULE_KEYS,
} from "./employee-quota.util";
import { EmployeeGrant } from "./entities/employee-grant.entity";
import { Employee } from "./entities/employee.entity";
import { User } from "../users/entities/user.entity";

/** PostgreSQL 自定义 SQLSTATE：`employee_grant` 收窄触发器统一用它报错。 */
const SQLSTATE_GRANT_NARROWING = "ACF42";
/** 部分唯一索引 `uq_employee_grant_active` 的冲突码。 */
const SQLSTATE_UNIQUE_VIOLATION = "23505";

/**
 * 同员工「发布 vs 授权创建」串行化锁（事务级 advisory lock）。
 *
 * key 取 `hashtext(employeeId)::bigint`：`EmployeeGrantService.create` 与
 * `EmployeeVersionService.publishVersion` 对同一员工拿到同一把锁；不同员工 hash
 * 不同（极少数碰撞只会让两个无关员工多串行化一次，不影响正确性）。
 * `pg_advisory_xact_lock` 随事务提交/回滚自动释放——异常路径也不会残留，且事务
 * 之外不可能持锁。SQL 文本被 EmployeeVersionService 复用，两侧必须保持同一 key。
 */
export const EMPLOYEE_ADVISORY_LOCK_SQL =
  "SELECT pg_advisory_xact_lock(hashtext($1)::bigint)";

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
 * 一次 `active → expired` 的逐行事实（`expireOverdue*` 的 RETURNING 映射）。
 *
 * 字段与 SQL RETURNING 一一对应；`status` / `revokedAt` 是 SET 子句的确定结果
 * （到期终止时刻 = `expiry_at`），带上它们让调用方/验收不必回读整行即可断言。
 */
export interface ExpiredGrantRow {
  id: string;
  employeeId: string;
  userId: number | null;
  principalKind: "user" | "system";
  principalRef: string | null;
  expiryAt: Date;
  status: "expired";
  revokedAt: Date;
}

/** pg 驱动返回的 snake_case 行 → ExpiredGrantRow。 */
function toExpiredGrantRow(raw: Record<string, unknown>): ExpiredGrantRow {
  const expiryAt = new Date(raw.expiry_at as string | Date);
  return {
    id: String(raw.id),
    employeeId: String(raw.employee_id),
    userId:
      raw.user_id === null || raw.user_id === undefined
        ? null
        : Number(raw.user_id),
    principalKind: raw.principal_kind === "system" ? "system" : "user",
    principalRef:
      raw.principal_ref === null || raw.principal_ref === undefined
        ? null
        : String(raw.principal_ref),
    expiryAt,
    status: "expired",
    revokedAt: expiryAt,
  };
}

/**
 * 兼容 TypeORM/PG 的两种 `query()` 返回形态。
 *
 * `PostgresQueryRunner.query()` 对 **UPDATE / DELETE** 返回 `[rows, rowCount]`
 * 二元组（structured result 特例，仓库先例见 `memory.service.ts` 的
 * `deletePrivate`），而 SELECT 返回裸 rows。把二元组当裸 rows 的后果是
 * `rows.map(r => r.id)` 对「第一项 = 数组」取到 undefined —— D 真栈已实测
 * `revokedGrantIds=["undefined","undefined"]`、`skipped` 全量误报。
 *
 * 判据：`result[0]` 是数组即视为 `[rows, rowCount]`；否则按裸 rows 处理。
 */
export function unwrapReturningRows<T>(result: unknown): T[] {
  if (Array.isArray(result) && result.length > 0 && Array.isArray(result[0])) {
    return result[0] as T[];
  }
  return Array.isArray(result) ? (result as T[]) : [];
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
 *
 * ## 并发窗口（R284-C）
 *
 * 「发布复核 active grant」与「新 grant 落库」之间存在读写窗口：发布事务先读
 * active grant 集合，另一事务随后插入一条新 grant 并提交，发布按旧快照放行 ⇒ 新
 * grant 在发布换版本后瞬间越岗（DB 触发器只校验 grant 写入时的当前版本，发布换
 * 版本不回查）。因此 create 把「校验员工存在 → 同员工 advisory lock → insert →
 * 读回」包进同一个 `dataSource.transaction`；`EmployeeVersionService.publishVersion`
 * 在既有事务开头拿**同一把锁**。锁粒度只到员工，不影响其它员工并发。
 */
@Injectable()
export class EmployeeGrantService {
  private readonly logger = new Logger(EmployeeGrantService.name);

  constructor(
    @InjectRepository(EmployeeGrant)
    private readonly grantRepo: Repository<EmployeeGrant>,
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee>,
    // R284-C：create 的「校验 → 加锁 → insert → 读回」必须同事务（锁随事务释放）。
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /**
   * 工位读面：查某员工对当前用户的 active grant（`user` 主体、未过期）。
   *
   * 谓词与 §2.2A 列表一致：`employee_id` + `user_id` + `principal_kind='user'`
   * + `status='active'`，且 `expiry_at IS NULL OR expiry_at > now()`。过期授权在
   * 内存里 fail-closed 剔除（不泄露「过期 vs 无授权」的细节差异）。无命中返回
   * `null`——调用方按 403 `EMPLOYEE_GRANT_MISSING` 收口，本方法不抛错。
   */
  async findActiveForUser(
    employeeId: string,
    userId: number,
  ): Promise<EmployeeGrant | null> {
    const grant = await this.grantRepo.findOne({
      where: {
        employeeId,
        userId,
        principalKind: "user",
        status: "active",
      },
    });
    if (!grant) return null;
    if (grant.expiryAt && grant.expiryAt.getTime() <= Date.now()) return null;
    return grant;
  }

  /**
   * 某员工的授权列表（新建在前）。员工不存在 → 404。
   *
   * R344：行上附 `username` / `email`——**一次** `users` 批量查询（禁止 N+1）；
   * system 主体行或用户已删（查不到）时为 null。仍按 `grantedAt DESC`。
   */
  async list(employeeId: string): Promise<EmployeeGrantWithIdentity[]> {
    await this.requireEmployee(employeeId);
    const grants = await this.grantRepo.find({
      where: { employeeId },
      order: { grantedAt: "DESC" },
    });
    const userIds = [
      ...new Set(
        grants
          .map((g) => g.userId)
          .filter((id): id is number => typeof id === "number"),
      ),
    ];
    if (userIds.length === 0) {
      return grants.map((g): EmployeeGrantWithIdentity => ({
        ...g,
        username: null,
        email: null,
      }));
    }
    const users = await this.dataSource.getRepository(User).find({
      where: { id: In(userIds) },
      select: { id: true, username: true, email: true },
    });
    const byId = new Map(users.map((u) => [u.id, u]));
    return grants.map((g) => {
      const user = g.userId === null ? undefined : byId.get(g.userId);
      return {
        ...g,
        username: user?.username ?? null,
        email: user?.email ?? null,
      };
    });
  }

  /** 创建授权：落库校验全部交给 DB 触发器/部分唯一索引。 */
  async create(
    employeeId: string,
    dto: CreateEmployeeGrantDto,
    user?: AuthUser | null,
  ): Promise<EmployeeGrant> {
    // 配额跨字段断言（§3.1）：dailyRuns <= monthlyRuns；落库前 fail-closed。
    assertQuotaCompatible(dto.quota as Record<string, unknown> | undefined);

    // 显式生成 uuid：部分唯一索引冲突时也要能稳定拿到标识符，不依赖驱动 RETURNING。
    const id = randomUUID();
    // R287-B：主体由 DTO 决定，缺省 user 保持既有调用方行为；system 行没有 user_id。
    const principalKind = dto.principalKind ?? "user";
    if (principalKind === "system") {
      if (
        !dto.principalRef ||
        !/^system:[a-z0-9_.:-]+$/.test(dto.principalRef)
      ) {
        throw new AppError(ErrorCode.EMPLOYEE_GRANT_INVALID, {
          reason: "system 主体必须提供合法的 principalRef（system:<name>）",
        });
      }
      if (dto.userId !== undefined && dto.userId !== null) {
        throw new AppError(ErrorCode.EMPLOYEE_GRANT_INVALID, {
          reason: "system 主体行不能携带 userId",
        });
      }
    } else {
      if (dto.userId === undefined || dto.userId === null) {
        throw new AppError(ErrorCode.EMPLOYEE_GRANT_INVALID, {
          reason: "user 主体必须提供 userId",
        });
      }
      if (dto.principalRef) {
        throw new AppError(ErrorCode.EMPLOYEE_GRANT_INVALID, {
          reason: "user 主体行不能携带 principalRef",
        });
      }
    }

    // R344：事务内先结清该用户已过期的 active 旧行（懒失效），再 insert——
    // 否则旧行占着 uq_employee_grant_active，同用户重新授权会撞 23505。
    let lazilyExpired: ExpiredGrantRow[] = [];
    const saved = await this.dataSource.transaction(async (manager) => {
      // 与 publishVersion 相同的顺序：先确认员工存在，再拿同员工 advisory lock。
      // 校验放进事务内，避免「校验通过后员工被删」的 TOCTOU 窗口。
      await this.requireEmployee(employeeId, manager);
      await manager.query(EMPLOYEE_ADVISORY_LOCK_SQL, [employeeId]);

      lazilyExpired = await this.expireOverdueForEmployee(
        manager,
        employeeId,
        principalKind === "user" ? [dto.userId!] : undefined,
      );

      const grantRepo = manager.getRepository(EmployeeGrant);
      try {
        await grantRepo.insert({
          id,
          employeeId,
          principalKind,
          principalRef: principalKind === "system" ? dto.principalRef! : null,
          userId: principalKind === "user" ? dto.userId! : null,
          parentGrantId: dto.parentGrantId ?? null,
          capabilitySubset: dto.capabilitySubset ?? [],
          scopeJson: dto.scopeJson ?? {},
          quota: (dto.quota ?? {}) as Record<string, unknown>,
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
            userId: dto.userId ?? dto.principalRef,
          });
        }
        throw err;
      }

      const row = await grantRepo.findOne({
        where: { id, employeeId },
      });
      if (!row) {
        // 插入成功却读不到 = 行被并发删除；按不存在处理（防御性分支）。
        throw new AppError(ErrorCode.EMPLOYEE_GRANT_NOT_FOUND, { grantId: id });
      }
      return row;
    });

    // 懒失效审计在事务提交后逐行 best-effort；失败只 warn，不回滚已提交状态。
    await this.auditExpired(lazilyExpired, "lazy");
    // 审计仍留在事务外 best-effort：审计失败不得放大成业务失败（同文件头纪律）。
    await this.writeAudit({
      userId: user?.id,
      username: user?.username,
      action: "employee.grant.create",
      resourceId: saved.id,
      detail: {
        employeeId,
        userId: saved.userId,
        principalKind: saved.principalKind,
        principalRef: saved.principalRef,
        parentGrantId: saved.parentGrantId,
        capabilitySubset: saved.capabilitySubset,
      },
    });
    return saved;
  }

  /**
   * 批量授权（employee-grant-batch-v1 §2.1 A-3）：全成或全不成 + 幂等跳过。
   *
   * 与 create 共用员工级 advisory lock、同一事务、同一 SQLSTATE 错误映射；
   * 用户存在性与已有 active grant 都在锁内读，避免 TOCTOU。审计事务外 best-effort。
   */
  async batchCreate(
    employeeId: string,
    dto: BatchCreateEmployeeGrantDto,
    user?: AuthUser | null,
  ): Promise<BatchCreateEmployeeGrantResponseDto> {
    assertQuotaCompatible(dto.quota as Record<string, unknown> | undefined);
    const ids = Array.isArray(dto.userIds) ? [...new Set(dto.userIds)] : [];
    if (
      ids.length < 1 ||
      ids.length > 200 ||
      ids.some((id) => !Number.isInteger(id) || id < 1)
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "userIds 需为 1–200 个正整数（重复项去重）",
      });
    }

    // R344：advisory lock 后、existing 查询前先懒失效本批用户的过期 active 行；
    // `skipped` 只统计真正 active 的（过期行不再占位），旧行在事务提交后写 lazy 审计。
    let lazilyExpired: ExpiredGrantRow[] = [];
    const { result, createdUserIds } = await this.dataSource.transaction(
      async (manager) => {
        await this.requireEmployee(employeeId, manager);
        await manager.query(EMPLOYEE_ADVISORY_LOCK_SQL, [employeeId]);

        lazilyExpired = await this.expireOverdueForEmployee(
          manager,
          employeeId,
          ids,
        );

        const users = await manager.getRepository(User).find({
          where: { id: In(ids) },
          select: { id: true },
        });
        const known = new Set(users.map((u) => u.id));
        const missing = ids.filter((id) => !known.has(id));
        if (missing.length > 0) {
          throw new AppError(ErrorCode.VALIDATION_FAILED, {
            detail: `userIds 不存在：${missing.join(", ")}`,
          });
        }

        const grantRepo = manager.getRepository(EmployeeGrant);
        const existing = await grantRepo.find({
          where: {
            employeeId,
            principalKind: "user",
            status: "active",
            userId: In(ids),
          },
          select: { userId: true },
        });
        const skippedUserIds = [
          ...new Set(
            existing
              .map((g) => g.userId)
              .filter((id): id is number => id !== null),
          ),
        ];
        const skipped = new Set(skippedUserIds);
        const createdUserIds = ids.filter((id) => !skipped.has(id));
        const createdGrantIds: string[] = [];

        try {
          for (const userId of createdUserIds) {
            const id = randomUUID();
            await grantRepo.insert({
              id,
              employeeId,
              principalKind: "user",
              principalRef: null,
              userId,
              parentGrantId: null,
              capabilitySubset: [],
              scopeJson: {},
              quota: (dto.quota ?? {}) as Record<string, unknown>,
              deviceBinding: [],
              expiryAt: dto.expiryAt ? new Date(dto.expiryAt) : null,
              status: "active",
              grantedBy: user?.username ?? null,
              revokedAt: null,
            });
            createdGrantIds.push(id);
          }
        } catch (err: unknown) {
          const driver = driverErrorOf(err);
          if (driver?.code === SQLSTATE_GRANT_NARROWING) {
            throw new AppError(ErrorCode.EMPLOYEE_GRANT_INVALID, {
              reason: driver.message ?? "",
            });
          }
          if (driver?.code === SQLSTATE_UNIQUE_VIOLATION) {
            throw new AppError(ErrorCode.EMPLOYEE_GRANT_ALREADY_ACTIVE, {
              employeeId,
              userId: createdUserIds[createdGrantIds.length],
            });
          }
          throw err;
        }

        return {
          result: {
            created: createdGrantIds.length,
            skipped: skippedUserIds.length,
            createdGrantIds,
            skippedUserIds,
          },
          createdUserIds,
        };
      },
    );

    await this.auditExpired(lazilyExpired, "lazy");
    await this.writeAudit({
      userId: user?.id,
      username: user?.username,
      action: "employee.grant.batch_create",
      resourceId: employeeId,
      detail: {
        employeeId,
        created: result.created,
        skipped: result.skipped,
        userIds: createdUserIds,
        grantedBy: user?.username ?? null,
        quota: dto.quota ?? {},
        expiryAt: dto.expiryAt ?? null,
      },
    });
    return result;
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

  /**
   * 批量撤销（R344 生命周期 v1 §2.1 A-2）：一次收回一批用户对该员工的授权。
   *
   * 事务内：员工存在 → 员工级 advisory lock → 同员工全部到期行懒失效 →
   * 批量校验 user 存在（任一缺失 ⇒ 400 VALIDATION_FAILED，**零写入**）→
   * 查指定用户的 active 行 → 单条条件 `UPDATE … WHERE id = ANY($1::uuid[]) AND
   * status='active' RETURNING` 置 revoked + revoked_at=now()。
   *
   * 无 active 行的用户进 `skippedUserIds`（已撤销/已过期/从未授权都不报错，同批
   * 重提幂等）。`reason` 只进审计 detail，不落授权行。审计全部在事务提交后
   * best-effort：失败只 warn，不回滚已提交状态。
   */
  async batchRevoke(
    employeeId: string,
    dto: BatchRevokeEmployeeGrantDto,
    user?: AuthUser | null,
  ): Promise<BatchRevokeEmployeeGrantResponseDto> {
    const ids = Array.isArray(dto.userIds) ? [...new Set(dto.userIds)] : [];
    if (
      ids.length < 1 ||
      ids.length > 200 ||
      ids.some((id) => !Number.isInteger(id) || id < 1)
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "userIds 需为 1–200 个正整数（重复项去重）",
      });
    }
    if (
      dto.reason !== undefined &&
      dto.reason !== null &&
      (typeof dto.reason !== "string" || dto.reason.length > 200)
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "reason 需为不超过 200 字的字符串",
      });
    }

    const now = new Date();
    let lazilyExpired: ExpiredGrantRow[] = [];
    const { result, revokedUserIds } = await this.dataSource.transaction(
      async (manager) => {
        await this.requireEmployee(employeeId, manager);
        await manager.query(EMPLOYEE_ADVISORY_LOCK_SQL, [employeeId]);

        // 同员工全部到期行先结清（与 create/batchCreate 同款懒失效口径）；
        // 事务内只做 UPDATE，审计留到提交后。
        lazilyExpired = await this.expireOverdueForEmployee(
          manager,
          employeeId,
        );

        const users = await manager.getRepository(User).find({
          where: { id: In(ids) },
          select: { id: true },
        });
        const known = new Set(users.map((u) => u.id));
        const missing = ids.filter((id) => !known.has(id));
        if (missing.length > 0) {
          throw new AppError(ErrorCode.VALIDATION_FAILED, {
            detail: `userIds 不存在：${missing.join(", ")}`,
          });
        }

        const grantRepo = manager.getRepository(EmployeeGrant);
        const active = await grantRepo.find({
          where: {
            employeeId,
            principalKind: "user",
            status: "active",
            userId: In(ids),
          },
          select: { id: true, userId: true },
        });
        const grantIds = active.map((g) => g.id);

        let revokedRows: Array<{ id: string; user_id: number | string }> = [];
        if (grantIds.length > 0) {
          revokedRows = unwrapReturningRows<{
            id: string;
            user_id: number | string;
          }>(
            await manager.query(
              `UPDATE "employee_grant"
                SET "status" = 'revoked', "revoked_at" = $2, "updated_at" = $2
              WHERE "id" = ANY($1::uuid[]) AND "status" = 'active'
              RETURNING "id", "user_id"`,
              [grantIds, now],
            ),
          );
        }

        const revokedGrantIds = revokedRows.map((row) => String(row.id));
        const revokedIds = [
          ...new Set(revokedRows.map((row) => Number(row.user_id))),
        ];
        const skippedUserIds = ids.filter((id) => !revokedIds.includes(id));
        return {
          result: {
            revoked: revokedGrantIds.length,
            skipped: skippedUserIds.length,
            revokedGrantIds,
            skippedUserIds,
          },
          revokedUserIds: revokedIds,
        };
      },
    );

    await this.auditExpired(lazilyExpired, "lazy");
    await this.writeAudit({
      userId: user?.id,
      username: user?.username,
      action: "employee.grant.batch_revoke",
      resourceId: employeeId,
      detail: {
        employeeId,
        revoked: result.revoked,
        skipped: result.skipped,
        userIds: revokedUserIds,
        skippedUserIds: result.skippedUserIds,
        reason: dto.reason ?? null,
        revokedBy: user?.username ?? null,
      },
    });
    return result;
  }

  /**
   * v2 PATCH：原地调整已发授权的配额（只动传入的三条规则）。
   *
   * 与 create 同一把员工级 advisory lock 串行化「读 → 合并 → 写」，事务内持锁，
   * 避免两个并发 PATCH 各读旧 quota 后互相覆盖。列级 update 不回写整行快照。
   * 审计留在事务外 best-effort：失败只 warn，不回滚已落库的配额。
   */
  async updateQuota(
    employeeId: string,
    grantId: string,
    dto: UpdateEmployeeGrantQuotaDto,
    user?: AuthUser | null,
  ): Promise<EmployeeGrant> {
    const provided = QUOTA_RULE_KEYS.filter((key) =>
      Object.prototype.hasOwnProperty.call(dto, key),
    );
    if (provided.length === 0) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail:
          "quota patch must contain at least one of dailyRuns/monthlyRuns/maxActive",
      });
    }
    // HTTP 全局 pipe 已先校验一轮；这里再守一次，避免直接调用 service 绕过范围校验。
    // `@IsOptional` 对 null 跳过Int/Min/Max，故「清除规则」天然放行。
    const violations = validateSync(
      Object.assign(new UpdateEmployeeGrantQuotaDto(), dto),
      { whitelist: true, forbidNonWhitelisted: true },
    );
    if (violations.length > 0) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: violations
          .flatMap((v) => Object.values(v.constraints ?? {}))
          .join("; "),
      });
    }

    const { grant, before, after } = await this.dataSource.transaction(
      async (manager) => {
        await this.requireEmployee(employeeId, manager);
        await manager.query(EMPLOYEE_ADVISORY_LOCK_SQL, [employeeId]);
        const grantRepo = manager.getRepository(EmployeeGrant);
        const existing = await grantRepo.findOne({
          where: { id: grantId, employeeId },
        });
        if (!existing) {
          throw new AppError(ErrorCode.EMPLOYEE_GRANT_NOT_FOUND, { grantId });
        }
        if (
          existing.status !== "active" ||
          (existing.expiryAt && existing.expiryAt.getTime() <= Date.now())
        ) {
          throw new AppError(ErrorCode.EMPLOYEE_GRANT_INVALID, {
            reason: "配额调整仅允许 active 且未过期的授权",
          });
        }

        const rawBefore =
          existing.quota &&
          typeof existing.quota === "object" &&
          !Array.isArray(existing.quota)
            ? { ...existing.quota }
            : {};
        const before = parseQuota(rawBefore);
        const rawAfter: Record<string, unknown> = { ...rawBefore };
        for (const key of provided) {
          const value = dto[key];
          // null = 清规则：删除键（不落显式 null），保持 v1 响应里「有值键才出现」的形状。
          if (value === null || value === undefined) delete rawAfter[key];
          else rawAfter[key] = value;
        }
        assertQuotaCompatible(rawAfter);
        const after = parseQuota(rawAfter);

        await grantRepo.update(
          { id: grantId, employeeId },
          { quota: rawAfter },
        );
        const updated = await grantRepo.findOne({
          where: { id: grantId, employeeId },
        });
        if (!updated) {
          throw new AppError(ErrorCode.EMPLOYEE_GRANT_NOT_FOUND, { grantId });
        }
        return { grant: updated, before, after };
      },
    );

    const unchanged = QUOTA_RULE_KEYS.every(
      (key) => before[key] === after[key],
    );
    if (!unchanged) {
      await this.writeAudit({
        userId: user?.id,
        username: user?.username,
        action: "employee.grant.quota.updated",
        resourceId: grantId,
        detail: {
          employeeId,
          grantId,
          userId: grant.userId,
          before,
          after,
          updatedBy: user?.username ?? null,
        },
      });
    }
    return grant;
  }

  /**
   * 到期清扫：单条条件 UPDATE 把所有 `active` 且 `expiry_at <= now` 的行置
   * `expired`、`revoked_at = expiry_at`，RETURNING 逐行事实。任何 DB 错误向上抛
   * （由 cron 闸兜）。
   *
   * 审计 `employee.grant.expire`（trigger='sweep'）在 UPDATE 提交后逐行
   * best-effort。放在本方法内（而非 cron service）是为了让直接调用同样可验收；
   * 对 cron 路径而言行为与契约 A-3 一致，且不重复写。
   */
  async expireOverdue(now: Date = new Date()): Promise<ExpiredGrantRow[]> {
    const raw = await this.dataSource.query(
      `UPDATE "employee_grant"
          SET "status" = 'expired', "revoked_at" = "expiry_at", "updated_at" = $1
        WHERE "status" = 'active'
          AND "expiry_at" IS NOT NULL
          AND "expiry_at" <= $1
        RETURNING "id", "employee_id", "user_id", "principal_kind", "principal_ref", "expiry_at"`,
      [now],
    );
    const expired =
      unwrapReturningRows<Record<string, unknown>>(raw).map(toExpiredGrantRow);
    await this.auditExpired(expired, "sweep");
    return expired;
  }

  /**
   * 写路径事务内的懒失效：同款条件 + 员工/指定用户过滤，只做 UPDATE/RETURNING，
   * **绝不写审计**（审计由调用方在事务提交后写 trigger='lazy'）。
   */
  private async expireOverdueForEmployee(
    manager: EntityManager,
    employeeId: string,
    userIds?: number[],
    now: Date = new Date(),
  ): Promise<ExpiredGrantRow[]> {
    const params: unknown[] = [employeeId, now];
    let userFilter = "";
    if (userIds && userIds.length > 0) {
      params.push(userIds);
      userFilter = ` AND "user_id" = ANY($3::int[])`;
    }
    const raw = await manager.query(
      `UPDATE "employee_grant"
          SET "status" = 'expired', "revoked_at" = "expiry_at", "updated_at" = $2
        WHERE "employee_id" = $1
          AND "status" = 'active'
          AND "expiry_at" IS NOT NULL
          AND "expiry_at" <= $2${userFilter}
        RETURNING "id", "employee_id", "user_id", "principal_kind", "principal_ref", "expiry_at"`,
      params,
    );
    return unwrapReturningRows<Record<string, unknown>>(raw).map(
      toExpiredGrantRow,
    );
  }

  /** 逐行写 `employee.grant.expire` 审计（best-effort；失败只 warn）。 */
  private async auditExpired(
    rows: ExpiredGrantRow[],
    trigger: "lazy" | "sweep",
  ): Promise<void> {
    for (const row of rows) {
      await this.writeAudit({
        action: "employee.grant.expire",
        resourceId: row.employeeId,
        detail: {
          employeeId: row.employeeId,
          grantId: row.id,
          userId: row.userId,
          principalKind: row.principalKind,
          principalRef: row.principalRef,
          expiredAt: row.expiryAt,
          trigger,
        },
      });
    }
  }

  private async requireEmployee(
    employeeId: string,
    manager?: EntityManager,
  ): Promise<Employee> {
    const repo = manager ? manager.getRepository(Employee) : this.employeeRepo;
    const employee = await repo.findOne({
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
