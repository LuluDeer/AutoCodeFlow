import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { IsNull, Repository } from "typeorm";

import { AuditService } from "../../audit/audit.service";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import {
  ExecutorNetworkPolicyEffectiveDto,
  ExecutorNetworkPolicyListDto,
  ExecutorNetworkPolicyViewDto,
  UpsertExecutorNetworkPolicyDto,
} from "./dto/executor-network-policy.dto";
import { ExecutorNetworkPolicy } from "./entities/executor-network-policy.entity";
import { executorNetworkPolicyError } from "./executor-network-policy.errors";
import {
  EXECUTOR_CA_CERT_MASK,
  type ExecutorNetworkPolicyFields,
  buildExecutorProcessEnv,
  resolveEffectivePolicy,
  toExecutorNetworkPolicyView,
  validateAllowHosts,
  validateCaCert,
  validateNoProxy,
  validateProxyUrl,
} from "./executor-network-policy.util";

/**
 * W16-6 执行器出网策略服务（全局基线 + 按执行器覆写）。
 *
 * 所有写操作要求 ADMIN；审计经 `@Optional() AuditService` fail-open，
 * 且 detail 绝不落完整 caCert（与读面脱敏口径一致）。
 */
@Injectable()
export class ExecutorNetworkPolicyService {
  private readonly logger = new Logger(ExecutorNetworkPolicyService.name);

  constructor(
    @InjectRepository(ExecutorNetworkPolicy)
    private readonly repo: Repository<ExecutorNetworkPolicy>,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /** 策略列表：global 置顶，其余按 executorId 升序。 */
  async list(): Promise<ExecutorNetworkPolicyListDto> {
    const rows = await this.repo.find();
    rows.sort((a, b) => {
      if (a.scope !== b.scope) return a.scope === "global" ? -1 : 1;
      return (a.executorId ?? "").localeCompare(b.executorId ?? "");
    });
    return { items: rows.map(toExecutorNetworkPolicyView) };
  }

  /** 写入全局唯一策略行（幂等 upsert）。 */
  async upsertGlobal(
    user: AuthUser,
    dto: UpsertExecutorNetworkPolicyDto,
  ): Promise<ExecutorNetworkPolicyViewDto> {
    this.assertAdmin(user);
    return this.upsert(user, "global", null, dto);
  }

  /** 写入按执行器覆写策略行（幂等 upsert）。 */
  async upsertExecutor(
    user: AuthUser,
    executorId: string,
    dto: UpsertExecutorNetworkPolicyDto,
  ): Promise<ExecutorNetworkPolicyViewDto> {
    this.assertAdmin(user);
    const id = this.normalizeExecutorId(executorId);
    return this.upsert(user, "executor", id, dto);
  }

  /** 删除按执行器覆写策略；不存在则 404。 */
  async deleteExecutor(
    user: AuthUser,
    executorId: string,
  ): Promise<{ ok: true }> {
    this.assertAdmin(user);
    const id = this.normalizeExecutorId(executorId);
    const row = await this.repo.findOne({
      where: { scope: "executor", executorId: id },
    });
    if (!row) {
      throw executorNetworkPolicyError("EXECUTOR_NETWORK_POLICY_NOT_FOUND", {
        executorId: id,
      });
    }
    await this.repo.delete({ id: row.id });
    await this.writeAudit(user, "executor_network_policy.delete", {
      scope: "executor",
      executorId: id,
    });
    return { ok: true };
  }

  /**
   * 计算生效策略预览：executor 覆盖 global，敏感字段显式 null 不继承。
   *
   * `processEnv` 仅展示白名单键；`NODE_EXTRA_CA_CERTS` 需执行器侧把证书落盘
   * 并填入路径后才出现，因此预览中不含证书文本也不含该路径。
   */
  async effective(
    executorId?: string,
  ): Promise<ExecutorNetworkPolicyEffectiveDto> {
    const id = executorId ? this.normalizeExecutorId(executorId) : null;
    const [globalRow, executorRow] = await Promise.all([
      this.repo.findOne({
        where: { scope: "global", executorId: IsNull() },
      }),
      id
        ? this.repo.findOne({
            where: { scope: "executor", executorId: id },
          })
        : Promise.resolve(null),
    ]);
    const effective = resolveEffectivePolicy(globalRow, executorRow, id);
    return {
      executorId: id,
      source: effective.source,
      proxyUrl: effective.proxyUrl,
      noProxy: effective.noProxy,
      caCert: effective.caCert ? EXECUTOR_CA_CERT_MASK : null,
      caCertConfigured: Boolean(effective.caCert),
      allowHosts: effective.allowHosts,
      denyPrivateNetwork: effective.denyPrivateNetwork,
      enabled: effective.enabled,
      processEnv: buildExecutorProcessEnv(effective),
    };
  }

  private async upsert(
    user: AuthUser,
    scope: "global" | "executor",
    executorId: string | null,
    dto: UpsertExecutorNetworkPolicyDto,
  ): Promise<ExecutorNetworkPolicyViewDto> {
    const patch = this.normalizeUpsert(dto);
    const where =
      scope === "global"
        ? { scope: "global" as const, executorId: IsNull() }
        : { scope: "executor" as const, executorId: executorId! };
    const existing = await this.repo.findOne({ where });
    // executor 层：DTO 未传字段在写入时固化继承值（已有行保留原值，新行取当前
    // global 或默认值）。库中 NULL 一律表示「显式清空、不继承」，故不能把「未传」
    // 直接落成 NULL，否则会把继承误读成清空。
    const fields = await this.materializeFields(scope, patch, existing);
    const updatedBy = (user.username ?? String(user.id)).slice(0, 64);
    const row = existing
      ? this.repo.create({ ...existing, ...fields, updatedBy })
      : this.repo.create({
          scope,
          executorId,
          ...fields,
          updatedBy,
        });
    const saved = await this.repo.save(row);
    await this.writeAudit(user, "executor_network_policy.upsert", {
      scope,
      executorId,
      enabled: saved.enabled,
      denyPrivateNetwork: saved.denyPrivateNetwork,
      allowHostsCount: saved.allowHosts.length,
      proxyUrlConfigured: Boolean(saved.proxyUrl),
      noProxyConfigured: Boolean(saved.noProxy),
      caCertConfigured: Boolean(saved.caCert),
    });
    return toExecutorNetworkPolicyView(saved);
  }

  /** 只转换 DTO 中显式出现的键：undefined 保留继承/原值，null 显式清空。 */
  private normalizeUpsert(
    dto: UpsertExecutorNetworkPolicyDto,
  ): ExecutorNetworkPolicyFields {
    const has = (key: keyof UpsertExecutorNetworkPolicyDto) =>
      Object.prototype.hasOwnProperty.call(dto, key) && dto[key] !== undefined;
    const patch: ExecutorNetworkPolicyFields = {};
    if (has("proxyUrl")) patch.proxyUrl = validateProxyUrl(dto.proxyUrl);
    if (has("noProxy")) patch.noProxy = validateNoProxy(dto.noProxy);
    if (has("caCert")) patch.caCert = validateCaCert(dto.caCert);
    if (has("allowHosts"))
      patch.allowHosts = validateAllowHosts(dto.allowHosts);
    if (has("denyPrivateNetwork")) {
      patch.denyPrivateNetwork = dto.denyPrivateNetwork === true;
    }
    if (has("enabled")) patch.enabled = dto.enabled === true;
    return patch;
  }

  /**
   * 把「未传字段 = 继承/保留」固化成库内具体值。
   *
   * 库列口径：NULL 表示显式清空、不继承；因此 executor 层新建行时，未传字段
   * 必须落成当前 global 值（无 global 则默认值），已有行则保留原值，避免把
   * 「继承」误存成 NULL 后被合并逻辑读成「显式清空」。
   */
  private async materializeFields(
    scope: "global" | "executor",
    patch: ExecutorNetworkPolicyFields,
    existing: ExecutorNetworkPolicy | null,
  ): Promise<ExecutorNetworkPolicyFields> {
    if (scope === "global") {
      return {
        proxyUrl: existing?.proxyUrl ?? null,
        noProxy: existing?.noProxy ?? null,
        caCert: existing?.caCert ?? null,
        allowHosts: existing?.allowHosts ?? [],
        denyPrivateNetwork: existing?.denyPrivateNetwork ?? true,
        enabled: existing?.enabled ?? true,
        ...patch,
      };
    }
    let base: ExecutorNetworkPolicyFields;
    if (existing) {
      base = {
        proxyUrl: existing.proxyUrl ?? null,
        noProxy: existing.noProxy ?? null,
        caCert: existing.caCert ?? null,
        allowHosts: existing.allowHosts ?? [],
        denyPrivateNetwork: existing.denyPrivateNetwork,
        enabled: existing.enabled,
      };
    } else {
      const globalRow = await this.repo.findOne({
        where: { scope: "global", executorId: IsNull() },
      });
      base = {
        proxyUrl: globalRow?.proxyUrl ?? null,
        noProxy: globalRow?.noProxy ?? null,
        caCert: globalRow?.caCert ?? null,
        allowHosts: globalRow?.allowHosts ?? [],
        denyPrivateNetwork: globalRow?.denyPrivateNetwork ?? true,
        enabled: globalRow?.enabled ?? true,
      };
    }
    return { ...base, ...patch };
  }

  private normalizeExecutorId(raw: string): string {
    const id = typeof raw === "string" ? raw.trim() : "";
    if (!id || id.length > 128 || /[\u0000-\u001f\u007f]/.test(id)) {
      throw executorNetworkPolicyError("EXECUTOR_NETWORK_POLICY_NOT_FOUND", {
        executorId: String(raw).slice(0, 128),
      });
    }
    return id;
  }

  private assertAdmin(user: AuthUser): void {
    if (user.role !== UserRole.ADMIN) {
      throw executorNetworkPolicyError("EXECUTOR_NETWORK_POLICY_FORBIDDEN");
    }
  }

  private async writeAudit(
    user: AuthUser,
    action: "executor_network_policy.upsert" | "executor_network_policy.delete",
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "executor_network_policy",
        resourceId: String(detail.executorId ?? "global"),
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err) {
      this.logger.warn(`audit ${action} failed (fail-open): ${String(err)}`);
    }
  }
}
