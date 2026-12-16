import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, FindOptionsWhere, In, Repository } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  clampPage,
  clampPageSize,
} from "../../../common/utils/pagination-bounds.util";
import {
  EmployeeQuotaRules,
  parseQuota,
  QUOTA_LIMITS,
  QUOTA_RULE_KEYS,
} from "../employee-quota.util";
import {
  EmployeeQuotaLayer,
  EmployeeQuotaLayerScope,
  EMPLOYEE_QUOTA_LAYER_SCOPES,
} from "./entities/employee-quota-layer.entity";
import {
  EmployeeQuotaLayerDto,
  EmployeeQuotaLayerListDto,
  EmployeeQuotaLayerListQueryDto,
  toEmployeeQuotaLayerDto,
  UpsertEmployeeQuotaLayerDto,
} from "./dto/employee-quota-layer.dto";

/** 配额层 upsert 的同键串行化锁（事务级 advisory lock）。 */
const QUOTA_LAYER_LOCK_SQL =
  "SELECT pg_advisory_xact_lock(hashtext($1)::bigint)";

const PG_INT_MAX = 2_147_483_647;

/** 业务校验统一抛 400 `EMPLOYEE_QUOTA_LAYER_INVALID`（不泄漏 SQL/stack）。 */
function invalid(reason: string): never {
  throw new AppError(ErrorCode.EMPLOYEE_QUOTA_LAYER_INVALID, { reason });
}

function isScope(value: unknown): value is EmployeeQuotaLayerScope {
  return (
    typeof value === "string" &&
    (EMPLOYEE_QUOTA_LAYER_SCOPES as readonly string[]).includes(value)
  );
}

/** GET /employee-desk 批量读的返回项：null = 该层没有配置行。 */
export interface EmployeeDeskQuotaLayerRules {
  user: EmployeeQuotaRules | null;
  employee: EmployeeQuotaRules | null;
}

/**
 * Phase 2 三层配额配置服务（任务书 §3）。
 *
 * 写面是 ADMIN-only 的 upsert / delete；读面除对外列表外，还向
 * `EmployeeDeskService.startSession` 提供按层取 rules 与 personal 节点归属
 * 校验。所有 scope / scopeId 形状校验都在本服务收口，错误码固定
 * `EMPLOYEE_QUOTA_LAYER_INVALID`（400），目标不存在固定
 * `EMPLOYEE_QUOTA_LAYER_TARGET_NOT_FOUND`（404）。
 */
@Injectable()
export class EmployeeQuotaLayerService {
  constructor(
    @InjectRepository(EmployeeQuotaLayer)
    private readonly repo: Repository<EmployeeQuotaLayer>,
    private readonly dataSource: DataSource,
  ) {}

  /** GET /employee-quota-layers：按 scope / scopeId 过滤 + 分页。 */
  async list(
    query: EmployeeQuotaLayerListQueryDto,
  ): Promise<EmployeeQuotaLayerListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize, 20);
    const where: FindOptionsWhere<EmployeeQuotaLayer> = {};
    if (query.scope !== undefined) {
      const scope = this.requireScope(query.scope);
      where.scope = scope;
      if (query.scopeId !== undefined) {
        where.scopeId = this.normalizeScopeId(scope, query.scopeId);
      }
    } else if (query.scopeId !== undefined) {
      where.scopeId = String(query.scopeId);
    }

    const [rows, total] = await this.repo.findAndCount({
      where,
      order: { scope: "ASC", scopeId: "ASC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return {
      data: rows.map((row) => this.toDto(row)),
      total,
      page,
      pageSize,
    };
  }

  /** 供 startSession 读取某层规则；缺失 = 空规则（该层不参与判定）。 */
  async getRules(
    scope: EmployeeQuotaLayerScope,
    scopeId: string,
  ): Promise<EmployeeQuotaRules> {
    const normalized = this.normalizeScopeId(scope, scopeId);
    const row = await this.repo.findOne({
      where: { scope, scopeId: normalized },
    });
    return parseQuota(row?.rules ?? null);
  }

  /**
   * startSession 专用：一次 `WHERE (scope='user' AND scope_id=$1) OR ...`
   * 查询取三层规则；缺失层返回空规则。无规则时仍只有这一条只读查询。
   */
  async getRulesForTargets(
    userId: number,
    employeeId: string,
    nodeId: string | null,
  ): Promise<{
    user: EmployeeQuotaRules;
    employee: EmployeeQuotaRules;
    node: EmployeeQuotaRules;
  }> {
    const targets: FindOptionsWhere<EmployeeQuotaLayer>[] = [
      { scope: "user", scopeId: String(userId) },
      {
        scope: "employee",
        scopeId: this.normalizeScopeId("employee", employeeId),
      },
    ];
    if (nodeId) {
      targets.push({
        scope: "node",
        scopeId: this.normalizeScopeId("node", nodeId),
      });
    }
    const rows = await this.repo.find({ where: targets });
    const byScope = new Map(rows.map((row) => [row.scope, row]));
    return {
      user: parseQuota(byScope.get("user")?.rules ?? null),
      employee: parseQuota(byScope.get("employee")?.rules ?? null),
      node: parseQuota(byScope.get("node")?.rules ?? null),
    };
  }

  /**
   * GET /employee-desk 专用：按员工集合一次 `IN` 读 user + employee 两层规则。
   *
   * 返回 `Map<employeeId, {user, employee}>`，`null` = 该层无行（与「有行但
   * dailyRuns 为 null」不同）。不读 node 层（工位列表没有 node 上下文）。
   */
  async getRulesForTargetsBatch(
    userId: number,
    employeeIds: string[],
  ): Promise<Map<string, EmployeeDeskQuotaLayerRules>> {
    const result = new Map<string, EmployeeDeskQuotaLayerRules>();
    if (employeeIds.length === 0) return result;
    const targets: FindOptionsWhere<EmployeeQuotaLayer>[] = [
      { scope: "user", scopeId: String(userId) },
      {
        scope: "employee",
        scopeId: In(
          employeeIds.map((id) => this.normalizeScopeId("employee", id)),
        ),
      },
    ];
    const rows = await this.repo.find({ where: targets });
    const userRow = rows.find((row) => row.scope === "user");
    const employeeRowById = new Map(
      rows
        .filter((row) => row.scope === "employee")
        .map((row) => [row.scopeId, row]),
    );
    for (const employeeId of employeeIds) {
      const employeeRow = employeeRowById.get(employeeId.toLowerCase());
      if (!userRow && !employeeRow) continue;
      result.set(employeeId, {
        user: userRow ? parseQuota(userRow.rules) : null,
        employee: employeeRow ? parseQuota(employeeRow.rules) : null,
      });
    }
    return result;
  }

  /**
   * PUT /employee-quota-layers/:scope/:scopeId：同键事务 + advisory lock 内
   * 读旧值 → 合并 → 写回。省略保持、null 清除、正整数覆盖；至少一个键。
   */
  async upsert(
    scopeRaw: string,
    scopeIdRaw: string,
    dto: UpsertEmployeeQuotaLayerDto,
  ): Promise<EmployeeQuotaLayerDto> {
    const { scope, scopeId } = this.parseTarget(scopeRaw, scopeIdRaw);
    const provided = QUOTA_RULE_KEYS.filter((key) =>
      Object.prototype.hasOwnProperty.call(dto, key),
    );
    if (provided.length === 0) {
      invalid("at least one of dailyRuns/monthlyRuns/maxActive is required");
    }
    for (const key of provided) {
      const value = dto[key];
      if (value === null || value === undefined) continue;
      if (
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < 1 ||
        value > QUOTA_LIMITS[key]
      ) {
        invalid(`${key} must be an integer in 1..${QUOTA_LIMITS[key]}`);
      }
    }
    await this.requireTarget(scope, scopeId);

    const row = await this.dataSource.transaction(async (manager) => {
      await manager.query(QUOTA_LAYER_LOCK_SQL, [
        `employee-quota-layer:${scope}:${scopeId}`,
      ]);
      const repo = manager.getRepository(EmployeeQuotaLayer);
      const existing = await repo.findOne({ where: { scope, scopeId } });
      const rawAfter: Record<string, unknown> = {};
      const before = parseQuota(existing?.rules ?? null);
      for (const key of QUOTA_RULE_KEYS) {
        const value = before[key];
        if (value !== null) rawAfter[key] = value;
      }
      for (const key of provided) {
        const value = dto[key];
        if (value === null || value === undefined) delete rawAfter[key];
        else rawAfter[key] = value;
      }
      const after = parseQuota(rawAfter);
      if (
        after.dailyRuns !== null &&
        after.monthlyRuns !== null &&
        after.dailyRuns > after.monthlyRuns
      ) {
        invalid(
          `dailyRuns (${after.dailyRuns}) must be <= monthlyRuns (${after.monthlyRuns})`,
        );
      }

      if (existing) {
        await repo.update(
          { id: existing.id, scope, scopeId },
          { rules: rawAfter, updatedAt: new Date() },
        );
      } else {
        await repo.insert({ scope, scopeId, rules: rawAfter });
      }
      const saved = await repo.findOne({ where: { scope, scopeId } });
      if (!saved) {
        throw new AppError(ErrorCode.EMPLOYEE_QUOTA_LAYER_NOT_FOUND, {
          scope,
          scopeId,
        });
      }
      return saved;
    });
    return this.toDto(row);
  }

  /** DELETE /employee-quota-layers/:scope/:scopeId：不存在 404。 */
  async remove(scopeRaw: string, scopeIdRaw: string): Promise<void> {
    const { scope, scopeId } = this.parseTarget(scopeRaw, scopeIdRaw);
    const result = await this.repo.delete({ scope, scopeId });
    if ((result.affected ?? 0) === 0) {
      throw new AppError(ErrorCode.EMPLOYEE_QUOTA_LAYER_NOT_FOUND, {
        scope,
        scopeId,
      });
    }
  }

  /**
   * startSession 的 nodeId 闸门：节点必须存在、`capability_profile='personal'`
   * 且 `owner_user_id=当前用户`。不存在 / 他人 / shared 统一 403，响应不区分。
   */
  async assertPersonalNodeOwner(nodeId: string, userId: number): Promise<void> {
    const denied = (): never => {
      throw new AppError(ErrorCode.EMPLOYEE_QUOTA_NODE_DENIED, { nodeId });
    };
    if (!isUuidShape(nodeId)) denied();
    const rows = (await this.dataSource.query(
      `SELECT "capability_profile" AS "profile",
              "owner_user_id" AS "ownerUserId"
         FROM "node" WHERE "id" = $1::uuid LIMIT 1`,
      [nodeId],
    )) as { profile?: string; ownerUserId?: number | null }[];
    const row = rows[0];
    if (
      !row ||
      row.profile !== "personal" ||
      row.ownerUserId === null ||
      row.ownerUserId === undefined ||
      Number(row.ownerUserId) !== userId
    ) {
      denied();
    }
  }

  /** scope + scopeId 的形状校验；user 为十进制正整数，employee/node 为 uuid。 */
  private parseTarget(
    scopeRaw: string,
    scopeIdRaw: string,
  ): { scope: EmployeeQuotaLayerScope; scopeId: string } {
    const scope = this.requireScope(scopeRaw);
    return { scope, scopeId: this.normalizeScopeId(scope, scopeIdRaw) };
  }

  private requireScope(value: unknown): EmployeeQuotaLayerScope {
    if (!isScope(value)) {
      invalid("scope must be one of user/employee/node");
    }
    return value;
  }

  private normalizeScopeId(
    scope: EmployeeQuotaLayerScope,
    value: unknown,
  ): string {
    const raw = typeof value === "string" ? value.trim() : "";
    if (scope === "user") {
      if (!/^[1-9]\d*$/.test(raw)) {
        invalid("scopeId must be a positive decimal integer for scope=user");
      }
      const id = Number(raw);
      if (!Number.isSafeInteger(id) || id > PG_INT_MAX) {
        invalid("scopeId exceeds users.id range");
      }
      return String(id);
    }
    if (!isUuidShape(raw)) {
      invalid(`scopeId must be a UUID for scope=${scope}`);
    }
    return raw.toLowerCase();
  }

  /** 写入前校验目标对象存在（不存在 404，不写任何行）。 */
  private async requireTarget(
    scope: EmployeeQuotaLayerScope,
    scopeId: string,
  ): Promise<void> {
    const rows =
      scope === "user"
        ? ((await this.dataSource.query(
            `SELECT 1 AS "ok" FROM "users" WHERE "id" = $1 LIMIT 1`,
            [Number(scopeId)],
          )) as { ok: number }[])
        : ((await this.dataSource.query(
            `SELECT 1 AS "ok" FROM "${scope === "employee" ? "employee" : "node"}"
              WHERE "id" = $1::uuid LIMIT 1`,
            [scopeId],
          )) as { ok: number }[]);
    if (rows.length === 0) {
      throw new AppError(ErrorCode.EMPLOYEE_QUOTA_LAYER_TARGET_NOT_FOUND, {
        scope,
        scopeId,
      });
    }
  }

  private toDto(row: EmployeeQuotaLayer): EmployeeQuotaLayerDto {
    return toEmployeeQuotaLayerDto(row, parseQuota(row.rules));
  }
}
