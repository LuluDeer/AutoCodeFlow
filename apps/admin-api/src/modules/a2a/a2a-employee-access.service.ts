import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import { Employee } from "../employee/entities/employee.entity";
import { EmployeeVersion } from "../employee/entities/employee-version.entity";
import { EmployeeGrant } from "../employee/entities/employee-grant.entity";

/** 员工 + 已发布版本 + active 授权 + 有效能力集（E ∩ G）的**一次**解析结果。 */
export interface A2aAuthorizedEmployee {
  employee: Employee;
  version: EmployeeVersion;
  grant: EmployeeGrant;
  /** `E ∩ G`：G 为空等于 G 取 E（与工位 startSession 同口径）。 */
  effectiveCapabilities: string[];
}

/** 员工解析失败的**对外语义**：外部只看到「没有可用的这个能力/员工」。 */
export const A2A_SKILL_AMBIGUOUS_DETAIL =
  "该能力由多个已发布员工同时具备，请改用 employeeId 指名目标";

/**
 * A2A 的目标员工解析与授权判定（P0-1 / P0-3 共用）。
 *
 * ## 为什么单独抽一层
 *
 * 卡片（P0-3）与建任务（P0-1）必须对「这个员工能不能被我派活」给出**同一结论**，
 * 否则「卡片显示能干」与「派活 403」会互相矛盾——那是外部集成最难查的一类缺陷。
 * 判定口径逐条对齐 `EmployeeDeskService.startSession` 的 2–5 步（存在 / 已发布 /
 * 版本已发布 / active grant / E ∩ G 非空），但**不复制**建会话的那些副作用。
 *
 * ## 授权链沿用「人」的那一档（不新增第四档身份）
 *
 * 外部调用方借的是 API Key 属主的身份（`api_keys.user_id`）：`principalKind='user'`
 * 的 active grant 就是授权凭据。P0-4（把 key 升为调用方 agent 身份）是后续切片，
 * 本轮显式不做——见 `docs/plan/r38/gap-a2a-collab.md` §P0-4。
 */
@Injectable()
export class A2aEmployeeAccessService {
  constructor(
    @InjectRepository(Employee)
    private readonly employees: Repository<Employee>,
    @InjectRepository(EmployeeVersion)
    private readonly versions: Repository<EmployeeVersion>,
    @InjectRepository(EmployeeGrant)
    private readonly grants: Repository<EmployeeGrant>,
  ) {}

  /**
   * 解析目标：`employeeId` 直接用；`skill` 按能力找**唯一且已授权**的已发布员工。
   *
   * `skill` 的「唯一」是硬要求：多个员工具备同一能力时，替调用方猜一个是不可接受
   * 的（派错人比报错贵得多），故 400 并告知改传 `employeeId`。
   */
  async resolveTarget(
    target: { employeeId?: string; skill?: string },
    callerUserId: number,
  ): Promise<string> {
    if (target.employeeId) return target.employeeId;
    const skill = target.skill?.trim();
    if (!skill) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "target 必须给出 employeeId 或 skill 之一",
      });
    }
    const ids = await this.findPublishedEmployeeIdsBySkill(skill, callerUserId);
    if (ids.length === 0) {
      throw new AppError(ErrorCode.EMPLOYEE_NO_EFFECTIVE_CAPABILITY, {
        skill,
      });
    }
    if (ids.length > 1) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: A2A_SKILL_AMBIGUOUS_DETAIL,
      });
    }
    return ids[0];
  }

  /**
   * 「我能给这个员工派活吗」的唯一判据。
   *
   * 失败语义按**外部可区分**的粒度给码：
   *   · 不存在 → 404 `EMPLOYEE_NOT_FOUND`；
   *   · 员工/版本未发布 → 409 `EMPLOYEE_NOT_PUBLISHED`；
   *   · 无 active 授权 / 已撤销 / 已过期 → 403 `EMPLOYEE_GRANT_MISSING`（同码，
   *     不泄露「存在但你没授权」与「授权过期」的差异）；
   *   · E ∩ G 为空 → 403 `EMPLOYEE_NO_EFFECTIVE_CAPABILITY`。
   */
  async requireAuthorized(
    employeeId: string,
    callerUserId: number,
  ): Promise<A2aAuthorizedEmployee> {
    if (!isUuidShape(employeeId)) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }
    const employee = await this.employees.findOne({
      where: { id: employeeId },
    });
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }
    if (employee.status !== "published") {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_PUBLISHED, { employeeId });
    }
    const version = employee.currentVersionId
      ? await this.versions.findOne({
          where: { id: employee.currentVersionId, employeeId },
        })
      : null;
    if (!version || version.status !== "published") {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_PUBLISHED, { employeeId });
    }

    const grantRow = await this.grants.findOne({
      where: {
        employeeId,
        userId: callerUserId,
        principalKind: "user",
        status: "active",
      },
    });
    const grant =
      grantRow &&
      (!grantRow.expiryAt || grantRow.expiryAt.getTime() > Date.now())
        ? grantRow
        : null;
    if (!grant) {
      throw new AppError(ErrorCode.EMPLOYEE_GRANT_MISSING, { employeeId });
    }

    const effectiveCapabilities = intersectEffective(
      version.capabilitySet ?? [],
      grant.capabilitySubset ?? [],
    );
    if (effectiveCapabilities.length === 0) {
      throw new AppError(ErrorCode.EMPLOYEE_NO_EFFECTIVE_CAPABILITY, {
        employeeId,
      });
    }
    return { employee, version, grant, effectiveCapabilities };
  }

  /**
   * 按能力键找「已发布 + 已被我授权」的员工 id（按创建序，便于确定性报错与测试）。
   *
   * 用一条 SQL 而不是 N 次仓储读：候选集可能很大，而这里只需要 id 列表；
   * `capability_set` 是 jsonb 数组，用 `@>` 包含判定（与版本实体的存储形状一致）。
   */
  private async findPublishedEmployeeIdsBySkill(
    skill: string,
    callerUserId: number,
  ): Promise<string[]> {
    const rows = (await this.employees.manager.query(
      `SELECT e.id AS "id"
         FROM "employee" e
         JOIN "employee_version" v ON v.id = e.current_version_id
         JOIN "employee_grant" g
           ON g.employee_id = e.id
          AND g.user_id = $2
          AND g.principal_kind = 'user'
          AND g.status = 'active'
          AND (g.expiry_at IS NULL OR g.expiry_at > now())
        WHERE e.status = 'published'
          AND v.status = 'published'
          AND v.capability_set @> $1::jsonb
        ORDER BY e.created_at ASC, e.id ASC`,
      [JSON.stringify([skill]), callerUserId],
    )) as { id: string }[];
    return rows.map((row) => row.id);
  }
}

/**
 * `E ∩ G`（G 为空 ⇒ 取 E）。
 *
 * 与 `EmployeeDeskService` 的同名口径逐字一致：保序（E 的顺序）去重。
 */
export function intersectEffective(
  versionSet: readonly string[],
  grantSubset: readonly string[],
): string[] {
  const subset = grantSubset.length > 0 ? new Set(grantSubset) : null;
  const out: string[] = [];
  for (const key of versionSet) {
    if (subset && !subset.has(key)) continue;
    if (out.includes(key)) continue;
    out.push(key);
  }
  return out;
}
