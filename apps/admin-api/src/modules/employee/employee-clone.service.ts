import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { Employee } from "./entities/employee.entity";
import { EmployeeVersion } from "./entities/employee-version.entity";
import { EmployeeGrant } from "./entities/employee-grant.entity";
import {
  EmployeeClone,
  EmployeeCloneAutonomyPolicy,
  EmployeeCloneAutonomyRule,
  EmployeeCloneAutonomyTier,
  EmployeeCloneStatus,
} from "./entities/employee-clone.entity";
import {
  EmployeeCloneOwnerIdentity,
  EmployeeCloneResponseDto,
  toEmployeeCloneDto,
} from "./dto/employee-clone.dto";

/** 三色档位的严格度排序：数值越大越紧，分身只能取 >= 员工默认的值。 */
const TIER_RANK: Record<EmployeeCloneAutonomyTier, number> = {
  green: 0,
  yellow: 1,
  red: 2,
};

const VALID_TIERS = new Set<EmployeeCloneAutonomyTier>([
  "green",
  "yellow",
  "red",
]);

/** 分身不可用（暂停 / 回收 / 尚未 provisioning 完成）→ 403。 */
function cloneInactive(status: EmployeeCloneStatus): AppError {
  return new AppError(ErrorCode.EMPLOYEE_CLONE_INACTIVE, { status });
}

/** 自主权设置非法（新增动作 / 放宽档位 / 重复动作 / 非法 tier）→ 400。 */
function autonomyInvalid(detail: string): AppError {
  return new AppError(ErrorCode.EMPLOYEE_CLONE_AUTONOMY_INVALID, { detail });
}

/** 分身不存在 → 404（不区分「不存在」与「别人的」：本接口仅 ADMIN）。 */
function cloneNotFound(cloneId: string): AppError {
  return new AppError(ErrorCode.EMPLOYEE_CLONE_NOT_FOUND, { cloneId });
}

/**
 * 判断 TypeORM / pg 的唯一键冲突（SQLSTATE 23505）。
 *
 * TypeORM 的 `QueryFailedError` 在不同版本/驱动下把码放在 `code` 或
 * `driverError.code`；两者都兼容，避免把幂等回读退化成 500。
 */
function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const anyErr = err as { code?: unknown; driverError?: { code?: unknown } };
  return anyErr.code === "23505" || anyErr.driverError?.code === "23505";
}

/** 从员工版本的 `approval_policy.tiers` 抽出 action → 最严默认档位。 */
function readEmployeeDefaultTiers(
  approvalPolicy: unknown,
): Map<string, number> {
  const out = new Map<string, number>();
  if (
    !approvalPolicy ||
    typeof approvalPolicy !== "object" ||
    Array.isArray(approvalPolicy)
  ) {
    return out;
  }
  const tiers = (approvalPolicy as Record<string, unknown>).tiers;
  if (!Array.isArray(tiers)) return out;
  for (const row of tiers) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const action = (row as Record<string, unknown>).action;
    const tier = (row as Record<string, unknown>).tier;
    if (typeof action !== "string" || action.trim().length === 0) continue;
    if (
      typeof tier !== "string" ||
      !VALID_TIERS.has(tier as EmployeeCloneAutonomyTier)
    ) {
      continue;
    }
    const score = TIER_RANK[tier as EmployeeCloneAutonomyTier];
    const prev = out.get(action.trim());
    // 同一 action 出现多条时取最严的一条（fail-closed，不因脏数据放宽）。
    if (prev === undefined || score > prev) out.set(action.trim(), score);
  }
  return out;
}

/**
 * 校验「只能更紧」的两条 P1 规则并归一化：
 *
 * ① 规则里的 `action` 必须出现在员工版本 `approval_policy.tiers` 中；
 * ② 规则 `tier` 不得比该 action 的员工默认档位更松（green < yellow < red）。
 *
 * 额外拒绝重复 action / 非法 tier / 非法形态——这些同样无法保证「不放大」。
 */
export function assertAutonomyNotLooser(
  approvalPolicy: unknown,
  rules: unknown,
): EmployeeCloneAutonomyRule[] {
  if (!Array.isArray(rules)) {
    throw autonomyInvalid("rules 必须是数组");
  }
  const defaults = readEmployeeDefaultTiers(approvalPolicy);
  const seen = new Set<string>();
  const normalized: EmployeeCloneAutonomyRule[] = [];
  for (const raw of rules) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw autonomyInvalid("每条规则必须是 { action, tier } 对象");
    }
    const actionRaw = (raw as Record<string, unknown>).action;
    const tierRaw = (raw as Record<string, unknown>).tier;
    if (typeof actionRaw !== "string" || actionRaw.trim().length === 0) {
      throw autonomyInvalid("action 必须是非空字符串");
    }
    const action = actionRaw.trim();
    if (action.length > 128) {
      throw autonomyInvalid(`action ${action} 超过 128 字符`);
    }
    if (
      typeof tierRaw !== "string" ||
      !VALID_TIERS.has(tierRaw as EmployeeCloneAutonomyTier)
    ) {
      throw autonomyInvalid(
        `action ${action} 的 tier 必须是 green/yellow/red（实际 ${String(tierRaw)}）`,
      );
    }
    const tier = tierRaw as EmployeeCloneAutonomyTier;
    if (seen.has(action)) {
      throw autonomyInvalid(`action ${action} 重复出现`);
    }
    const employeeDefault = defaults.get(action);
    if (employeeDefault === undefined) {
      throw autonomyInvalid(
        `action ${action} 不在员工版本 approval_policy.tiers 中`,
      );
    }
    if (TIER_RANK[tier] < employeeDefault) {
      const defaultTier = (
        Object.keys(TIER_RANK) as EmployeeCloneAutonomyTier[]
      ).find((candidate) => TIER_RANK[candidate] === employeeDefault);
      throw autonomyInvalid(
        `action ${action} 的 tier ${tier} 比员工默认 ${defaultTier ?? employeeDefault} 更松`,
      );
    }
    seen.add(action);
    normalized.push({ action, tier });
  }
  return normalized;
}

/** 分身 + owner 身份（列表/创建响应内部形状）。 */
export interface EmployeeCloneWithOwner extends EmployeeClone {
  owner?: EmployeeCloneOwnerIdentity | null;
}

/**
 * 员工分身（P1 S1）。
 *
 * ## 行为契约
 *
 * - `getOrCreate(employeeId, userId)`：按 `(employee_id, owner_user_id)` 幂等；
 *   首次创建锁定员工当前 published 版本、`status='active'`；唯一键竞争时回读
 *   已有行（不抛 500）；已有行非 active（paused/revoked/provisioning）→ 403
 *   `EMPLOYEE_CLONE_INACTIVE`，这是 `employee-desk.startSession` 的闸门。
 * - `create(employeeId, userId)`：ADMIN POST 的幂等入口，已存在返回现有行
 *   （不因 paused 拒绝——恢复走 resume 接口）。
 * - `updateAutonomy`：只允许更紧（见 `assertAutonomyNotLooser`）。
 * - `pause` / `resume`：状态机迁移；revoked 不可恢复。
 *
 * ## 隔离
 *
 * 私有记忆隔离键仍是既有 `(employee_id, owner_user_id)`（memory 域不改检索
 * 逻辑）；本表只是把「员工 × 业务人员」这层关系显式化，并为 `agent_thread`
 * 提供 `clone_id` 归属。`owner_user_id` 是 `users.id`（int），不是 uuid。
 */
@Injectable()
export class EmployeeCloneService {
  private readonly logger = new Logger(EmployeeCloneService.name);

  constructor(
    @InjectRepository(EmployeeClone)
    private readonly cloneRepo: Repository<EmployeeClone>,
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee>,
    @InjectRepository(EmployeeVersion)
    private readonly versionRepo: Repository<EmployeeVersion>,
    @InjectRepository(EmployeeGrant)
    private readonly grantRepo: Repository<EmployeeGrant>,
  ) {}

  /**
   * 会话路径的取/建入口：员工 × 用户只一条分身；非 active 直接 403。
   *
   * 幂等实现分两段：先按唯一键查询（快路径，命中不再写）；未命中则插入，
   * 并发插入由 DB 唯一约束 `uq_employee_clone_owner` 仲裁，冲突时回读已有行。
   * 创建时锁定员工「当前 published 版本」——员工后续发版不改变该行版本。
   */
  async getOrCreate(
    employeeId: string,
    userId: number,
  ): Promise<EmployeeClone> {
    return this.ensureClone(employeeId, userId, true);
  }

  /** ADMIN POST /employees/:employeeId/clones：幂等创建；已存在返回现有行。 */
  async create(employeeId: string, userId: number): Promise<EmployeeClone> {
    return this.ensureClone(employeeId, userId, false);
  }

  /** GET /employees/:employeeId/clones：某员工的全部分身（含 owner 身份）。 */
  async list(employeeId: string): Promise<EmployeeCloneWithOwner[]> {
    await this.requireEmployee(employeeId);
    const clones = await this.cloneRepo.find({
      where: { employeeId },
      order: { createdAt: "ASC" },
    });
    const owners = await this.loadOwnerIdentities(
      clones.map((clone) => clone.ownerUserId),
    );
    return clones.map((clone) => ({
      ...clone,
      owner: owners.get(clone.ownerUserId) ?? null,
    }));
  }

  /** 单个分身读面（不存在 404）。 */
  async getById(cloneId: string): Promise<EmployeeClone> {
    const clone = await this.cloneRepo.findOne({ where: { id: cloneId } });
    if (!clone) throw cloneNotFound(cloneId);
    return clone;
  }

  /**
   * PATCH /employee-clones/:id/autonomy：只允许更紧。
   *
   * 版本取分身**创建时锁定**的 `employee_version_id`（不是员工当前版本）——
   * 否则员工发版会静默改变已建分身的比较基线，等于绕过发布评审。
   */
  async updateAutonomy(
    cloneId: string,
    rules: unknown,
  ): Promise<EmployeeCloneResponseDto> {
    const clone = await this.getById(cloneId);
    if (clone.status === "revoked") throw cloneInactive(clone.status);
    const version = await this.versionRepo.findOne({
      where: { id: clone.employeeVersionId, employeeId: clone.employeeId },
    });
    if (!version) {
      throw new AppError(ErrorCode.EMPLOYEE_VERSION_NOT_FOUND, {
        versionId: clone.employeeVersionId,
      });
    }
    const normalized = assertAutonomyNotLooser(version.approvalPolicy, rules);
    const autonomyPolicy: EmployeeCloneAutonomyPolicy = {
      version: 1,
      rules: normalized,
    };
    const result = await this.cloneRepo.update(
      { id: clone.id, status: clone.status },
      { autonomyPolicy },
    );
    if (result.affected !== 1) throw cloneInactive(clone.status);
    const updated = { ...clone, autonomyPolicy };
    const owners = await this.loadOwnerIdentities([clone.ownerUserId]);
    return toEmployeeCloneDto(updated, owners.get(clone.ownerUserId) ?? null);
  }

  /** POST /employee-clones/:id/pause：暂停接新工作（幂等）。 */
  async pause(cloneId: string): Promise<EmployeeCloneResponseDto> {
    const clone = await this.getById(cloneId);
    if (clone.status === "revoked") throw cloneInactive(clone.status);
    if (clone.status !== "paused") {
      await this.cloneRepo.update(
        { id: clone.id, status: clone.status },
        { status: "paused" },
      );
    }
    const updated = await this.getById(cloneId);
    const owners = await this.loadOwnerIdentities([updated.ownerUserId]);
    return toEmployeeCloneDto(updated, owners.get(updated.ownerUserId) ?? null);
  }

  /** POST /employee-clones/:id/resume：paused → active；revoked 不可恢复。 */
  async resume(cloneId: string): Promise<EmployeeCloneResponseDto> {
    const clone = await this.getById(cloneId);
    if (clone.status === "revoked") throw cloneInactive(clone.status);
    if (clone.status !== "active") {
      if (clone.status !== "paused") throw cloneInactive(clone.status);
      await this.cloneRepo.update(
        { id: clone.id, status: "paused" },
        { status: "active" },
      );
    }
    const updated = await this.getById(cloneId);
    const owners = await this.loadOwnerIdentities([updated.ownerUserId]);
    return toEmployeeCloneDto(updated, owners.get(updated.ownerUserId) ?? null);
  }

  /** 内部：取/建分身；`requireActive` 决定已有非 active 行是否 403。 */
  private async ensureClone(
    employeeId: string,
    userId: number,
    requireActive: boolean,
  ): Promise<EmployeeClone> {
    const normalizedEmployeeId =
      typeof employeeId === "string" ? employeeId.trim() : "";
    if (normalizedEmployeeId.length === 0) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "employeeId is required",
      });
    }
    if (!Number.isSafeInteger(userId) || userId <= 0) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `userId must be a positive integer (got ${String(userId)})`,
      });
    }
    await this.assertUserExists(userId);

    const existing = await this.cloneRepo.findOne({
      where: { employeeId: normalizedEmployeeId, ownerUserId: userId },
    });
    if (existing) return this.acceptExisting(existing, requireActive);

    const { employee, version } =
      await this.requirePublishedEmployeeAndVersion(normalizedEmployeeId);
    const grantId = await this.findActiveGrantId(employee.id, userId);

    const entity = this.cloneRepo.create({
      employeeId: employee.id,
      employeeVersionId: version.id,
      ownerUserId: userId,
      grantId,
      autonomyPolicy: {},
      status: "active",
      lastActiveAt: null,
    });
    try {
      // adr-026-exempt: 新建实体首次落库插入（非读取既有行后回写），不覆盖并发写入的既有状态
      return await this.cloneRepo.save(entity);
    } catch (err: unknown) {
      if (!isUniqueViolation(err)) throw err;
      // 并发竞争：另一个请求已插入同一 `(employee_id, owner_user_id)`，回读。
      const raced = await this.cloneRepo.findOne({
        where: { employeeId: normalizedEmployeeId, ownerUserId: userId },
      });
      if (!raced) throw err;
      return this.acceptExisting(raced, requireActive);
    }
  }

  /** 已有行：需要 active 的路径上非 active 一律 403；active 行刷新最近活跃。 */
  private async acceptExisting(
    clone: EmployeeClone,
    requireActive: boolean,
  ): Promise<EmployeeClone> {
    if (requireActive && clone.status !== "active") {
      throw cloneInactive(clone.status);
    }
    if (clone.status === "active") {
      const now = new Date();
      await this.cloneRepo.update(
        { id: clone.id, status: "active" },
        { lastActiveAt: now },
      );
      clone.lastActiveAt = now;
    }
    return clone;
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

  /** 员工必须存在且 published；返回其 currentVersion（同样必须 published）。 */
  private async requirePublishedEmployeeAndVersion(
    employeeId: string,
  ): Promise<{ employee: Employee; version: EmployeeVersion }> {
    const employee = await this.requireEmployee(employeeId);
    if (employee.status !== "published") {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_PUBLISHED, { employeeId });
    }
    const version = employee.currentVersionId
      ? await this.versionRepo.findOne({
          where: { id: employee.currentVersionId, employeeId },
        })
      : null;
    if (!version || version.status !== "published") {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_PUBLISHED, { employeeId });
    }
    return { employee, version };
  }

  /** 创建时的授权来源：该用户在该员工上的 active 未过期 user 授权。 */
  private async findActiveGrantId(
    employeeId: string,
    userId: number,
  ): Promise<string | null> {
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
    return grant.id;
  }

  /** users 行存在性：POST body 的 userId 是外部输入，先 422 再谈 FK。 */
  private async assertUserExists(userId: number): Promise<void> {
    const rows = (await this.cloneRepo.manager.query(
      `SELECT 1 AS "ok" FROM "users" WHERE "id" = $1 LIMIT 1`,
      [userId],
    )) as { ok: number }[];
    if (!rows || rows.length === 0) {
      throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
        detail: `user ${userId} not found`,
      });
    }
  }

  /**
   * 一次批量查询 users 附 username/email（禁止 N+1）；查询失败只 warn 并
   * 返回空表——分身列表本身不应因身份展示字段失败而不可用。
   */
  private async loadOwnerIdentities(
    userIds: number[],
  ): Promise<Map<number, EmployeeCloneOwnerIdentity>> {
    const unique = [...new Set(userIds)].filter(
      (id) => typeof id === "number" && Number.isSafeInteger(id) && id > 0,
    );
    const out = new Map<number, EmployeeCloneOwnerIdentity>();
    if (unique.length === 0) return out;
    try {
      const rows = (await this.cloneRepo.manager.query(
        `SELECT "id", "username", "email" FROM "users" WHERE "id" = ANY($1::int[])`,
        [unique],
      )) as { id: number; username: string | null; email: string | null }[];
      for (const row of rows) {
        out.set(Number(row.id), {
          username: row.username ?? null,
          email: row.email ?? null,
        });
      }
    } catch (err: unknown) {
      this.logger.warn(
        `employee clone owner lookup failed: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
    return out;
  }
}
