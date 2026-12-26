import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { isUniqueViolation } from "../../../common/utils/pg-unique-violation.util";
import { AuditService, type AuditLogPayload } from "../../audit/audit.service";
import { ProjectMember } from "../../project/entities/project-member.entity";
import { CredentialGrant } from "../../user-credentials/entities/credential-grant.entity";
import { UserCredential } from "../../user-credentials/entities/user-credential.entity";
import { UserRole } from "../../users/entities/user.entity";
import { Employee } from "../entities/employee.entity";
import {
  type EmployeeEnvBindingCredentialViewDto,
  type EmployeeEnvBindingListDto,
  type EmployeeEnvBindingViewDto,
  type PromptEnvKeySummaryItem,
  type PromptEnvSummaryResult,
  type RemoveEmployeeEnvBindingResultDto,
  type ResolvedRuntimeEnvResult,
  type RuntimeCredentialRefBinding,
  type SkippedRuntimeEnvBinding,
  type UpsertEmployeeEnvBindingInput,
} from "./dto/employee-env-binding.dto";
import {
  EMPLOYEE_ENV_VALUE_KINDS,
  EmployeeEnvBinding,
  type EmployeeEnvValueKind,
} from "./entities/employee-env-binding.entity";
import {
  ENV_KEY_RE,
  evaluateCredentialStatus,
  formatCredentialRef,
  matchesEmployeeCreator,
  normalizeDescription,
  validateEnvKey,
  validatePlainConfigValue,
} from "./env-binding.validation";

const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * W44-16（r78 G8）：数字员工受控环境变量与凭据引用绑定服务。
 *
 * 安全不变量：
 * 1. `plain_config` 强制拒绝疑似密钥模式与敏感键名，绝不在本表落明文密钥；
 * 2. `credential_ref` 仅存 `user_credentials.id`，所有读面与运行时端口都不读取 `payloadEnc`；
 * 3. 凭据被撤销、过期或刷新失败后，`resolveRuntimeEnv` 即刻自动跳过并写审计警告；
 * 4. 仅全局 ADMIN 或员工管理者（员工创建者 / 所属项目 admin）可写，所有变更均写审计日志。
 */
@Injectable()
export class EmployeeEnvBindingsService {
  private readonly logger = new Logger(EmployeeEnvBindingsService.name);

  constructor(
    @InjectRepository(EmployeeEnvBinding)
    private readonly bindingRepo: Repository<EmployeeEnvBinding>,
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee>,
    @InjectRepository(UserCredential)
    private readonly credentialRepo: Repository<UserCredential>,
    @Optional()
    @InjectRepository(CredentialGrant)
    private readonly credentialGrantRepo: Repository<CredentialGrant> | null = null,
    @Optional()
    @InjectRepository(ProjectMember)
    private readonly projectMemberRepo: Repository<ProjectMember> | null = null,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /**
   * 列出员工的环境变量绑定安全视图：
   * `credential_ref` 仅返回凭据名/提供方/状态/是否有效，绝不返回明文值。
   */
  async listForEmployee(
    employeeId: string,
    viewer?: AuthUser | null,
  ): Promise<EmployeeEnvBindingListDto> {
    const employee = await this.requireEmployee(employeeId);
    if (viewer) {
      await this.assertCanViewEmployee(employee, viewer);
    }

    const rows = await this.bindingRepo.find({
      where: { employeeId },
      order: { envKey: "ASC" },
    });
    const now = new Date();
    const credMap = await this.loadCredentialMetadataMap(rows);
    const items = rows.map((row) => this.toSafeView(row, credMap, now));

    return {
      employeeId,
      items,
      total: items.length,
    };
  }

  /**
   * 新增或更新一条员工环境变量绑定（按 `(employeeId, envKey)` 幂等覆盖）。
   * 仅 ADMIN 或员工管理者可写；写审计日志。
   */
  async upsertBinding(
    employeeId: string,
    dto: UpsertEmployeeEnvBindingInput,
    actor: AuthUser,
  ): Promise<EmployeeEnvBindingViewDto> {
    const employee = await this.requireEmployee(employeeId);
    await this.assertCanManageEmployee(employee, actor);

    const keyCheck = validateEnvKey(dto.envKey);
    if (!keyCheck.ok) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: keyCheck.reason,
      });
    }
    const envKey = keyCheck.envKey;

    if (
      !EMPLOYEE_ENV_VALUE_KINDS.includes(dto.valueKind as EmployeeEnvValueKind)
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `valueKind 非法，仅允许 ${EMPLOYEE_ENV_VALUE_KINDS.join(" | ")}`,
      });
    }
    const valueKind: EmployeeEnvValueKind = dto.valueKind;

    if (dto.enabled !== undefined && typeof dto.enabled !== "boolean") {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "enabled 必须是布尔值",
      });
    }
    const enabled = dto.enabled ?? true;

    const descCheck = normalizeDescription(dto.description);
    if (!descCheck.ok) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: descCheck.reason,
      });
    }
    const description = descCheck.value;

    const now = new Date();
    let plainValue: string | null = null;
    let credentialId: string | null = null;
    let boundCredential: UserCredential | null = null;

    if (valueKind === "plain_config") {
      if (
        dto.credentialId !== undefined &&
        dto.credentialId !== null &&
        dto.credentialId !== ""
      ) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: 'valueKind="plain_config" 时不可同时提供 credentialId',
        });
      }
      const plainCheck = validatePlainConfigValue(envKey, dto.plainValue);
      if (!plainCheck.ok) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: plainCheck.reason,
        });
      }
      plainValue = plainCheck.value;
    } else {
      if (
        dto.plainValue !== undefined &&
        dto.plainValue !== null &&
        dto.plainValue !== ""
      ) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail:
            'valueKind="credential_ref" 时不可提供 plainValue（禁止明文落库）',
        });
      }
      if (
        typeof dto.credentialId !== "string" ||
        !UUID_SHAPE_RE.test(dto.credentialId)
      ) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail:
            'valueKind="credential_ref" 时必须提供合法 UUID 格式的 credentialId',
        });
      }
      credentialId = dto.credentialId;
      boundCredential = await this.requireBindableCredential(
        credentialId,
        employeeId,
        actor,
        now,
      );
    }

    const { saved, existed, previousValueKind } = await this.persistUpsert({
      employeeId,
      envKey,
      valueKind,
      plainValue,
      credentialId,
      description,
      enabled,
      actorId: actor.id,
    });

    await this.writeAuditFailOpen({
      userId: actor.id,
      username: actor.username,
      action: existed
        ? "employee.env_binding.update"
        : "employee.env_binding.create",
      resource: "employee_env_binding",
      resourceId: saved.id,
      result: "success",
      detail: {
        employeeId,
        envKey,
        valueKind,
        credentialId,
        enabled,
        ...(previousValueKind ? { previousValueKind } : {}),
      },
    });

    const credMap = new Map<string, UserCredential>();
    if (boundCredential) {
      credMap.set(boundCredential.id, boundCredential);
    }
    return this.toSafeView(saved, credMap, now);
  }

  /**
   * 删除一条员工环境变量绑定。仅 ADMIN 或员工管理者可写；写审计日志。
   */
  async removeBinding(
    employeeId: string,
    envKey: string,
    actor: AuthUser,
  ): Promise<RemoveEmployeeEnvBindingResultDto> {
    const employee = await this.requireEmployee(employeeId);
    await this.assertCanManageEmployee(employee, actor);

    if (typeof envKey !== "string" || !ENV_KEY_RE.test(envKey)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "envKey 格式非法（必须匹配 ^[A-Z][A-Z0-9_]{1,63}$）",
      });
    }

    const existing = await this.bindingRepo.findOne({
      where: { employeeId, envKey },
    });
    if (!existing) {
      throw new AppError("BULK_OPS_ITEM_NOT_FOUND" as ErrorCode, {
        employeeId,
        envKey,
      });
    }

    await this.bindingRepo.delete({ id: existing.id });

    await this.writeAuditFailOpen({
      userId: actor.id,
      username: actor.username,
      action: "employee.env_binding.remove",
      resource: "employee_env_binding",
      resourceId: existing.id,
      result: "success",
      detail: {
        employeeId,
        envKey,
        valueKind: existing.valueKind,
        credentialId: existing.credentialId,
      },
    });

    return {
      employeeId,
      envKey,
      removed: true,
    };
  }

  /**
   * 面向员工运行时 Prompt 注入的安全摘要：
   * 仅返回当前可用绑定的键名、类别与用途说明，绝不包含任何值或敏感内容。
   */
  async resolveSafeSummaryForPrompt(
    employeeId: string,
  ): Promise<PromptEnvSummaryResult> {
    const rows = await this.bindingRepo.find({
      where: { employeeId, enabled: true },
      order: { envKey: "ASC" },
    });
    if (rows.length === 0) {
      return { employeeId, keys: [], promptBlock: "" };
    }

    const now = new Date();
    const credMap = await this.loadCredentialMetadataMap(rows);
    const keys: PromptEnvKeySummaryItem[] = [];

    for (const row of rows) {
      if (!validateEnvKey(row.envKey).ok) continue;

      if (row.valueKind === "plain_config") {
        if (row.plainValue === null) continue;
        keys.push({
          envKey: row.envKey,
          valueKind: row.valueKind,
          description: row.description,
        });
      } else {
        const cred = row.credentialId
          ? (credMap.get(row.credentialId) ?? null)
          : null;
        if (evaluateCredentialStatus(cred, now) !== "active") {
          continue;
        }
        keys.push({
          envKey: row.envKey,
          valueKind: row.valueKind,
          description: row.description,
        });
      }
    }

    if (keys.length === 0) {
      return { employeeId, keys: [], promptBlock: "" };
    }

    const lines = [
      "Available employee configuration keys (values are injected by runtime; never ask users to paste secrets):",
      ...keys.map((item) => {
        const kindTag =
          item.valueKind === "credential_ref"
            ? "credential_ref"
            : "plain_config";
        const desc = item.description ? `: ${item.description}` : "";
        return `- ${item.envKey} [${kindTag}]${desc}`;
      }),
    ];

    return {
      employeeId,
      keys,
      promptBlock: lines.join("\n"),
    };
  }

  /**
   * 运行时解析端口：
   * - 仅返回 `enabled = true` 的绑定；
   * - `plain_config` 返回非敏感配置键值；
   * - `credential_ref` 仅返回关联凭据未撤销、未过期、未刷新失败的引用句柄；
   * - 凭据已撤销/过期/缺失/刷新失败时自动跳过，写 WARN 日志并落审计警告。
   */
  async resolveRuntimeEnv(
    employeeId: string,
  ): Promise<ResolvedRuntimeEnvResult> {
    const now = new Date();
    const rows = await this.bindingRepo.find({
      where: { employeeId, enabled: true },
      order: { envKey: "ASC" },
    });

    const plainEnv: Record<string, string> = {};
    const credentialRefs: Record<string, RuntimeCredentialRefBinding> = {};
    const skipped: SkippedRuntimeEnvBinding[] = [];

    if (rows.length === 0) {
      return {
        employeeId,
        plainEnv,
        credentialRefs,
        skipped,
        resolvedAt: now,
      };
    }

    const credMap = await this.loadCredentialMetadataMap(rows);
    const activeCredRows: Array<{
      binding: EmployeeEnvBinding;
      cred: UserCredential;
    }> = [];

    for (const row of rows) {
      const keyCheck = validateEnvKey(row.envKey);
      if (!keyCheck.ok) {
        this.logger.warn(
          `Skipping unsafe env_key="${row.envKey}" for employee=${employeeId}: ${keyCheck.reason}`,
        );
        continue;
      }

      if (row.valueKind === "plain_config") {
        if (row.plainValue !== null) {
          plainEnv[row.envKey] = row.plainValue;
        }
        continue;
      }

      const cred = row.credentialId
        ? (credMap.get(row.credentialId) ?? null)
        : null;
      const status = evaluateCredentialStatus(cred, now);

      if (status !== "active" || !cred) {
        const reason = status === "active" ? "missing" : status;
        skipped.push({
          envKey: row.envKey,
          credentialId: row.credentialId,
          reason,
        });
        this.logger.warn(
          `Skipping employee env binding credential_ref: employee=${employeeId} envKey=${row.envKey} ` +
            `credentialId=${row.credentialId ?? "null"} reason=${reason}`,
        );
        await this.writeAuditFailOpen({
          action: "employee.env_binding.runtime_credential_skipped",
          resource: "employee_env_binding",
          resourceId: row.id,
          result: "failure",
          detail: {
            employeeId,
            envKey: row.envKey,
            credentialId: row.credentialId,
            reason,
          },
        });
        continue;
      }

      activeCredRows.push({ binding: row, cred });
    }

    const grantedCredIds = await this.loadActiveEmployeeGrantIds(
      employeeId,
      activeCredRows.map((entry) => entry.cred.id),
      now,
    );

    for (const { binding, cred } of activeCredRows) {
      credentialRefs[binding.envKey] = {
        envKey: binding.envKey,
        credentialId: cred.id,
        ref: formatCredentialRef(cred.id),
        providerKey: cred.providerKey,
        label: cred.label,
        kind: cred.kind,
        version: cred.version,
        expiresAt: cred.expiresAt,
        hasEmployeeGrant: grantedCredIds.has(cred.id),
      };
    }

    return {
      employeeId,
      plainEnv,
      credentialRefs,
      skipped,
      resolvedAt: now,
    };
  }

  // ── 内部校验与映射 ──────────────────────────────────────────────────────────

  private async requireEmployee(employeeId: string): Promise<Employee> {
    const employee = await this.employeeRepo.findOne({
      where: { id: employeeId },
    });
    if (!employee) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId });
    }
    return employee;
  }

  /**
   * 写权限判定：全局 ADMIN / 员工创建者 / 员工归属项目的 project admin。
   */
  private async assertCanManageEmployee(
    employee: Employee,
    actor: AuthUser,
  ): Promise<void> {
    if (actor.role === UserRole.ADMIN) return;
    if (matchesEmployeeCreator(employee.createdBy, actor)) return;

    if (employee.projectId && this.projectMemberRepo) {
      const member = await this.projectMemberRepo.findOne({
        where: { projectId: employee.projectId, userId: actor.id },
      });
      if (member?.role === "admin") return;
    }

    throw new AppError(ErrorCode.EMPLOYEE_GRANT_MISSING, {
      employeeId: employee.id,
      reason: "manage_required",
    });
  }

  /**
   * 读权限判定：ADMIN / 员工管理者 / 员工归属项目成员。
   */
  private async assertCanViewEmployee(
    employee: Employee,
    viewer: AuthUser,
  ): Promise<void> {
    if (viewer.role === UserRole.ADMIN) return;
    if (matchesEmployeeCreator(employee.createdBy, viewer)) return;

    if (employee.projectId && this.projectMemberRepo) {
      const member = await this.projectMemberRepo.findOne({
        where: { projectId: employee.projectId, userId: viewer.id },
      });
      if (member) return;
    }

    throw new AppError(ErrorCode.EMPLOYEE_GRANT_MISSING, {
      employeeId: employee.id,
    });
  }

  /**
   * 绑定前核验凭据存在、未撤销、未过期、未刷新失败；
   * 非全局 ADMIN 操作者还必须拥有该凭据（或该凭据已对本员工授予有效 CredentialGrant），
   * 防止跨用户枚举/绑定他人私有凭据。
   */
  private async requireBindableCredential(
    credentialId: string,
    employeeId: string,
    actor: AuthUser,
    now: Date,
  ): Promise<UserCredential> {
    const cred = await this.credentialRepo.findOne({
      where: { id: credentialId },
    });
    const status = evaluateCredentialStatus(cred, now);
    if (!cred || status !== "active") {
      throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
        resource: "user_credential",
        credentialId,
        reason: status,
      });
    }

    if (actor.role !== UserRole.ADMIN && cred.userId !== actor.id) {
      const granted = await this.loadActiveEmployeeGrantIds(
        employeeId,
        [cred.id],
        now,
      );
      if (!granted.has(cred.id)) {
        throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
          resource: "user_credential",
          credentialId,
          reason: "not_accessible",
        });
      }
    }

    return cred;
  }

  private async persistUpsert(params: {
    employeeId: string;
    envKey: string;
    valueKind: EmployeeEnvValueKind;
    plainValue: string | null;
    credentialId: string | null;
    description: string | null;
    enabled: boolean;
    actorId: number;
  }): Promise<{
    saved: EmployeeEnvBinding;
    existed: boolean;
    previousValueKind: EmployeeEnvValueKind | null;
  }> {
    const existing = await this.bindingRepo.findOne({
      where: { employeeId: params.employeeId, envKey: params.envKey },
    });

    if (existing) {
      const previousValueKind = existing.valueKind;
      existing.valueKind = params.valueKind;
      existing.plainValue = params.plainValue;
      existing.credentialId = params.credentialId;
      existing.description = params.description;
      existing.enabled = params.enabled;
      existing.updatedBy = params.actorId;
      const saved = await this.bindingRepo.save(existing);
      return { saved, existed: true, previousValueKind };
    }

    const entity = this.bindingRepo.create({
      employeeId: params.employeeId,
      envKey: params.envKey,
      valueKind: params.valueKind,
      plainValue: params.plainValue,
      credentialId: params.credentialId,
      description: params.description,
      enabled: params.enabled,
      createdBy: params.actorId,
      updatedBy: null,
    });

    try {
      const saved = await this.bindingRepo.save(entity);
      return { saved, existed: false, previousValueKind: null };
    } catch (err: unknown) {
      // 并发同 key 写入命中唯一索引 (employee_id, env_key) 时回退为更新，保证 PUT 幂等
      if (!isUniqueViolation(err)) throw err;
      const raced = await this.bindingRepo.findOne({
        where: { employeeId: params.employeeId, envKey: params.envKey },
      });
      if (!raced) throw err;
      const previousValueKind = raced.valueKind;
      raced.valueKind = params.valueKind;
      raced.plainValue = params.plainValue;
      raced.credentialId = params.credentialId;
      raced.description = params.description;
      raced.enabled = params.enabled;
      raced.updatedBy = params.actorId;
      const saved = await this.bindingRepo.save(raced);
      return { saved, existed: true, previousValueKind };
    }
  }

  /**
   * 批量读取关联凭据的元数据（`UserCredential.payloadEnc` 声明了 `select: false`，
   * 本查询永不触及密文或明文载荷）。
   */
  private async loadCredentialMetadataMap(
    rows: EmployeeEnvBinding[],
  ): Promise<Map<string, UserCredential>> {
    const ids = [
      ...new Set(
        rows
          .filter((r) => r.valueKind === "credential_ref" && r.credentialId)
          .map((r) => r.credentialId as string),
      ),
    ];
    if (ids.length === 0) return new Map();

    const creds = await this.credentialRepo.find({
      where: { id: In(ids) },
    });
    return new Map(creds.map((c) => [c.id, c]));
  }

  /** 查询哪些凭据已向该员工授予了未撤销且未过期的 `CredentialGrant`。 */
  private async loadActiveEmployeeGrantIds(
    employeeId: string,
    credentialIds: string[],
    now: Date,
  ): Promise<Set<string>> {
    if (!this.credentialGrantRepo || credentialIds.length === 0) {
      return new Set();
    }
    const grants = await this.credentialGrantRepo
      .createQueryBuilder("g")
      .addSelect("g.credentialId")
      .where("g.subjectKind = :kind", { kind: "employee" })
      .andWhere("g.subjectId = :employeeId", { employeeId })
      .andWhere("g.credentialId IN (:...ids)", { ids: credentialIds })
      .andWhere("g.revokedAt IS NULL")
      .getMany();

    const activeIds = new Set<string>();
    for (const grant of grants) {
      if (
        grant.expiresAt === null ||
        grant.expiresAt.getTime() > now.getTime()
      ) {
        activeIds.add(grant.credentialId);
      }
    }
    return activeIds;
  }

  private toSafeView(
    row: EmployeeEnvBinding,
    credMap: Map<string, UserCredential>,
    now: Date,
  ): EmployeeEnvBindingViewDto {
    if (row.valueKind === "plain_config") {
      return {
        id: row.id,
        employeeId: row.employeeId,
        envKey: row.envKey,
        valueKind: "plain_config",
        plainValue: row.plainValue,
        credentialId: null,
        credential: null,
        description: row.description,
        enabled: row.enabled,
        effective: row.enabled && row.plainValue !== null,
        createdBy: row.createdBy,
        updatedBy: row.updatedBy,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    }

    const cred = row.credentialId
      ? (credMap.get(row.credentialId) ?? null)
      : null;
    const status = evaluateCredentialStatus(cred, now);
    const valid = status === "active";

    const credentialView: EmployeeEnvBindingCredentialViewDto = {
      id: row.credentialId,
      ref: row.credentialId ? formatCredentialRef(row.credentialId) : null,
      providerKey: cred?.providerKey ?? null,
      label: cred?.label ?? null,
      kind: cred?.kind ?? null,
      status,
      valid,
      expiresAt: cred?.expiresAt ?? null,
      revokedAt: cred?.revokedAt ?? null,
      version: cred?.version ?? null,
    };

    return {
      id: row.id,
      employeeId: row.employeeId,
      envKey: row.envKey,
      valueKind: "credential_ref",
      // 凭据引用读面恒为 null，绝不返回任何明文值
      plainValue: null,
      credentialId: row.credentialId,
      credential: credentialView,
      description: row.description,
      enabled: row.enabled,
      effective: row.enabled && valid,
      createdBy: row.createdBy,
      updatedBy: row.updatedBy,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  /** 审计旁路（fail-open）：只落元数据，不落明文值，失败只记 warn 不阻断业务主链。 */
  private async writeAuditFailOpen(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err: unknown) {
      this.logger.warn(
        `employee-env-binding audit write failed (fail-open): action=${payload.action} ` +
          `resourceId=${payload.resourceId ?? "-"} err=${
            err instanceof Error ? err.message : String(err)
          }`,
      );
    }
  }
}
