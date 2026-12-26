import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { createHash } from "node:crypto";
import { DataSource, type FindOptionsWhere, IsNull, Repository } from "typeorm";

import { unwrapPgReturningRows } from "../../../common/utils/pg-returning.util";

import { stableKey } from "../../capability/scope/merge-rules";
import {
  classifyCapabilityPermission,
  type InProcessCapability,
} from "../../capability/inprocess-gate";
import {
  EmployeeQuotaUsage,
  hasQuotaRule,
  parseQuota,
} from "../employee-quota.util";
import {
  EmployeeThreadEvaluationSnapshot,
  EmployeeThreadService,
} from "../employee-thread.service";
import {
  AuditAction,
  AuditActionDecision,
  AuditActionResultStatus,
} from "../entities/audit-action.entity";
import { Employee } from "../entities/employee.entity";
import { EmployeeGrant } from "../entities/employee-grant.entity";
import { EmployeeVersion } from "../entities/employee-version.entity";
import {
  EmployeeQuotaLayer,
  type EmployeeQuotaLayerScope,
} from "../quota-layers/entities/employee-quota-layer.entity";
import {
  EmployeeScopeEvaluation,
  EmployeeScopePolicyLayers,
  EmployeeScopeQuotaLayer,
  evaluateEmployeeScope,
} from "./employee-scope-evaluator";

/**
 * 数字员工 Phase 1 切片 3a：求值服务（双身份解析 + E/G 快照加载 + audit_action 落库）。
 *
 * ## 数据来源与边界
 *
 * - **actor**：入参 `employeeId`（= `employee.id`），取 `employee` 行与
 *   `current_version_id → employee_version.capability_set` 作为 E。员工不存在 / 非
 *   published / 无当前版本都由纯函数判 `EMPLOYEE_NOT_ACTIVE`（fail-closed）。
 * - **subject**：只解析 `user:<int>`（`users.id` 是 integer）。`system:schedule` 走
 *   `evaluateSystemEmployeeRun`（见下「系统主体授权行已落地」）；本方法对该主体仍
 *   按 `NO_GRANT` + `SYSTEM_PRINCIPAL_PENDING_SLICE_3B` fail-closed（细节串保留兼容）。
 * - **grant**：`employeeRepository/grantRepository` 查 `(employee_id, user_id, status='active')`
 *   唯一 active 行（部分唯一索引保证至多一条）；system 主体行由 `evaluateSystemEmployeeRun`
 *   按 `(employee_id, principal_kind='system', principal_ref, status='active')` 读；过期判定在纯函数。
 * - **node / thread**：`node` 仍以参数化 SQL 读最小列集（表无实体）；`agent_thread`
 *   自切片 3b-1 起有实体与 `EmployeeThreadService`，thread 归属校验与 S 读取统一走
 *   `EmployeeThreadService.getForEvaluation`：
 *   - thread 必须存在且 `employee_id` / `user_id` 与本次双身份一致，否则按
 *     `MISSING_IDENTITY` fail-closed（details.reasonDetail=`THREAD_IDENTITY_MISMATCH`）；
 *   - `status='closed'` ⇒ 会话 S 视为空（关闭后不再授予任何能力）；
 *   - node 按 `nodeId` 读取；缺失由纯函数判 `NODE_OWNER_MISMATCH`（details 说明）。
 * - **S（会话层）**：优先级 ① 显式入参 `sessionCapabilities` / `sessionResourceScope`
 *   （过渡/测试用，逐字段覆盖）→ ② thread 持久化的 `session_capabilities` /
 *   `session_resource_scope` → ③ 空（无 thread 且无显式参数时的既有行为）。
 *   空数组 = 空会话集，请求能力会得到 `NOT_IN_SESSION`（fail-closed）。details
 *   固定输出 `sessionSource: 'thread' | 'params' | 'empty'` 标明 S 取值来源。
 *
 * ## audit_action
 *
 * 每次能解析出主体的决策都尽力写一行 `audit_action`：
 * `args_hash = sha256(stableKey(args ?? {}))`（**不存参数原值**），`decision` / `reason_code`
 * 照决策落，`result_status` 求值当下为 NULL，`principal_id` 原样存（`user:<id>` /
 * `system:schedule`）。写失败按 best-effort：`logger.warn` 后继续返回求值结果，
 * 不阻断主链（与 `EmployeeService.writeAudit` 同款纪律）。
 *
 * ## 系统主体授权行已落地（R287-B；替换点关闭）
 *
 * ADR-047 定义的系统主体授权行已由迁移 `1790000000215`（主体列/约束/唯一索引）与
 * `1790000000216`（存量 published 员工回填 `system:schedule` grant）落库。
 * `evaluateSystemEmployeeRun` 的 G 层现在**读持久化授权行**：
 * `(employee_id, principal_kind='system', principal_ref='system:schedule', status='active')`。
 * 行不存在 ⇒ deny `NO_GRANT`，`details.reasonDetail='SYSTEM_GRANT_MISSING'`，仍写审计；
 * 行存在 ⇒ `capability_subset` 作 G 收窄（空 = 不收窄，G = E）、`scope_json` 作资源边界。
 * 内存隐式 grant = E 的过渡语义已删除；不再存在「隐式 grant 变永久越权通道」的风险。
 *
 * S 层（R287-C）：有会话锚点时读持久化的会话级授予——优先显式 `threadId`，否则按
 * `sessionId` 反查 `agent_thread`（`EmployeeThreadService.findBySessionId`）；active
 * ⇒ S = `session_capabilities` / 区间 = `session_resource_scope`；closed ⇒ S = []
 * （关线程后不再授予任何能力）；无 thread ⇒ 保持过渡语义 `sessionCapabilities = E`、
 * `sessionResourceScope = projectId ? 'project:<id>' : 'global'`，details.threadSource='none'。
 * 有效能力恒为 `E ∩ G ∩ S`。四层策略中 `employee` 层自 R289 起取 capabilities
 * 注册表的治理决策（见 `resolveSystemEmployeeCapabilityDecision`），其余三层 allow；
 * 缺失声明（无行 / 查询失败 / disabled）按 Phase 1 过渡语义回退 allow。
 * `evaluate()`（user 主体路径）对 `system:schedule` 仍按 `NO_GRANT` +
 * `SYSTEM_PRINCIPAL_PENDING_SLICE_3B` fail-closed，不受本方法影响。
 */

export interface EmployeeEvaluationParams {
  employeeId: string;
  subject: string;
  threadId?: string | null;
  nodeId?: string | null;
  capabilityKey: string;
  resourceScope: string;
  sessionCapabilities?: string[];
  sessionResourceScope?: string | null;
  policyLayers?: EmployeeScopePolicyLayers | null;
  args?: unknown;
}

/**
 * `employee_run`（系统主体 `system:schedule`）的求值入参。
 *
 * `projectId` 来自会话创建时写入 `contextJson` 的员工所属项目快照（模型不可改）；
 * `null` / 缺省 = 全局范围。`args` 只用于审计摘要，**不落原值**。
 */
export interface SystemEmployeeRunEvaluationParams {
  employeeId: string;
  projectId?: string | null;
  capabilityKey: string;
  args?: unknown;
  /**
   * R287-C：会话锚点 id（显式优先）；`employee_run` 的工具调用方通常只持有
   * `sessionId`，此时传 `sessionId` 让本方法反查 thread 取 S。
   */
  threadId?: string | null;
  sessionId?: string | null;
  /** A 切片（evaluateEmployeeRunTool）保留字段：是否写 audit_action（缺省 true）。 */
  audit?: boolean;
}

/** `user:<id>` / `system:schedule` / 其它（invalid）。 */
export type ParsedSubjectPrincipal =
  | { kind: "user"; userId: number }
  | { kind: "system"; principal: string }
  | { kind: "invalid" };

const USER_PRINCIPAL_RE = /^user:(\d+)$/;
const SYSTEM_SCHEDULE = "system:schedule";

/** 解析 subject principal 字符串；不合法 → invalid（服务按 MISSING_IDENTITY fail-closed）。 */
export function parseSubjectPrincipal(
  subject: string | null | undefined,
): ParsedSubjectPrincipal {
  if (typeof subject !== "string") return { kind: "invalid" };
  const raw = subject.trim();
  const userMatch = USER_PRINCIPAL_RE.exec(raw);
  if (userMatch) {
    const userId = Number(userMatch[1]);
    if (!Number.isSafeInteger(userId) || userId <= 0) {
      return { kind: "invalid" };
    }
    return { kind: "user", userId };
  }
  if (raw === SYSTEM_SCHEDULE) {
    return { kind: "system", principal: raw };
  }
  return { kind: "invalid" };
}

interface NodeRow {
  id: string;
  capabilityProfile: string;
  ownerUserId: number | null;
}

@Injectable()
export class EmployeeEvaluationService {
  private readonly logger = new Logger(EmployeeEvaluationService.name);

  constructor(
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee>,
    @InjectRepository(EmployeeVersion)
    private readonly versionRepo: Repository<EmployeeVersion>,
    @InjectRepository(EmployeeGrant)
    private readonly grantRepo: Repository<EmployeeGrant>,
    @InjectRepository(AuditAction)
    private readonly auditActionRepo: Repository<AuditAction>,
    private readonly threadService: EmployeeThreadService,
    private readonly dataSource: DataSource,
  ) {}

  async evaluate(
    params: EmployeeEvaluationParams,
  ): Promise<EmployeeScopeEvaluation> {
    const subject =
      typeof params.subject === "string" ? params.subject.trim() : "";
    const parsedSubject = parseSubjectPrincipal(subject);
    const identity = {
      actorEmployeeId: params.employeeId || null,
      // invalid subject 置 null，让纯函数走 MISSING_IDENTITY（不把垃圾字符串当身份）。
      subjectPrincipal: parsedSubject.kind === "invalid" ? null : subject,
      threadId: params.threadId ?? null,
      nodeId: params.nodeId ?? null,
    };

    const employee = params.employeeId
      ? await this.employeeRepo.findOne({ where: { id: params.employeeId } })
      : null;

    let currentVersion: EmployeeVersion | null = null;
    if (employee?.currentVersionId) {
      currentVersion = await this.versionRepo.findOne({
        where: { id: employee.currentVersionId, employeeId: employee.id },
      });
    }

    let grant: EmployeeGrant | null = null;
    if (employee && parsedSubject.kind === "user") {
      grant = await this.grantRepo.findOne({
        where: {
          employeeId: employee.id,
          userId: parsedSubject.userId,
          status: "active",
        },
      });
    }

    // thread 归属校验 + S 快照读取（切片 3b-1：agent_thread 有实体，读面走
    // EmployeeThreadService；thread 不存在 / 跨员工 / 跨用户均 MISSING_IDENTITY）。
    let threadIdentityMismatch = false;
    let threadExists = false;
    let threadSnapshot: EmployeeThreadEvaluationSnapshot | null = null;
    if (params.threadId) {
      threadSnapshot = await this.threadService.getForEvaluation(
        params.threadId,
      );
      if (!threadSnapshot) {
        threadIdentityMismatch = true;
      } else {
        threadExists = true;
        if (threadSnapshot.employeeId !== params.employeeId) {
          threadIdentityMismatch = true;
        } else if (parsedSubject.kind !== "user") {
          threadIdentityMismatch = true;
        } else if (Number(threadSnapshot.userId) !== parsedSubject.userId) {
          threadIdentityMismatch = true;
        }
      }
    }

    // S 来源优先级（切片 3b-1）：显式 params 逐字段优先（过渡/测试），否则取
    // thread 持久化值（closed ⇒ 空），无 thread 且无显式参数时保持切片 3a 的空集行为。
    const paramsProvideCapabilities = params.sessionCapabilities !== undefined;
    const paramsProvideResourceScope =
      params.sessionResourceScope !== undefined;
    let sessionCapabilities: string[];
    let sessionResourceScope: string | null;
    let sessionSource: "thread" | "params" | "empty";
    if (paramsProvideCapabilities) {
      sessionCapabilities = params.sessionCapabilities ?? [];
      sessionSource = "params";
    } else if (threadSnapshot) {
      sessionCapabilities =
        threadSnapshot.status === "closed"
          ? []
          : threadSnapshot.sessionCapabilities;
      sessionSource = "thread";
    } else {
      sessionCapabilities = [];
      sessionSource = "empty";
    }
    if (paramsProvideResourceScope) {
      sessionResourceScope = params.sessionResourceScope ?? null;
    } else if (threadSnapshot) {
      sessionResourceScope =
        threadSnapshot.status === "closed"
          ? null
          : threadSnapshot.sessionResourceScope;
    } else {
      sessionResourceScope = null;
    }

    // node 快照（缺失时保持 null，由纯函数 fail-closed）。
    let node: { capabilityProfile: string; ownerUserId: number | null } | null =
      null;
    if (params.nodeId) {
      const rows = (await this.dataSource.query(
        `SELECT "id", "capability_profile" AS "capabilityProfile",
                "owner_user_id" AS "ownerUserId"
           FROM "node" WHERE "id" = $1`,
        [params.nodeId],
      )) as NodeRow[];
      const row = rows[0];
      if (row) {
        node = {
          capabilityProfile: row.capabilityProfile,
          ownerUserId:
            row.ownerUserId === null || row.ownerUserId === undefined
              ? null
              : Number(row.ownerUserId),
        };
      }
    }

    // Q 配额层（W40-2 / X-16）：一次查询取三层配置行；无配置 / 规则全空 ⇒ 零用量查询、
    // 决策与 details 与接入前逐字一致（见 `resolveQuotaLayers` 的失败语义）。
    const quota = await this.resolveQuotaLayers({
      employeeId: employee?.id ?? null,
      userId: parsedSubject.kind === "user" ? parsedSubject.userId : null,
      nodeId: params.nodeId ?? null,
    });

    const evaluation = evaluateEmployeeScope({
      identity,
      employee: {
        status: employee?.status ?? "missing",
        currentVersion: currentVersion
          ? { capabilitySet: currentVersion.capabilitySet }
          : null,
      },
      grant: grant
        ? {
            status: grant.status,
            capabilitySubset: grant.capabilitySubset,
            scopeJson: grant.scopeJson,
            deviceBinding: grant.deviceBinding,
            expiryAt: grant.expiryAt,
          }
        : null,
      sessionCapabilities,
      sessionResourceScope,
      policyLayers: params.policyLayers ?? null,
      request: {
        capabilityKey: params.capabilityKey,
        resourceScope: params.resourceScope,
      },
      node,
      principalUserId:
        parsedSubject.kind === "user" ? parsedSubject.userId : null,
      quotaLayers: quota.layers,
      quotaLookupFailed: quota.lookupFailed,
      now: new Date(),
    });

    let result = evaluation;
    if (threadIdentityMismatch) {
      result = {
        decision: "deny",
        reasonCode: "MISSING_IDENTITY",
        effectiveCapabilities: [],
        details: {
          ...evaluation.details,
          reasonDetail: "THREAD_IDENTITY_MISMATCH",
        },
      };
    }
    if (
      parsedSubject.kind === "system" &&
      result.details.reasonDetail === undefined
    ) {
      // 切片 3b 待接入：系统主体授权行尚无存储列，本轮明确 NO_GRANT（fail-closed）。
      result = {
        ...result,
        details: {
          ...result.details,
          reasonDetail: "SYSTEM_PRINCIPAL_PENDING_SLICE_3B",
        },
      };
    }

    // details.sessionSource 统一覆盖所有分支（含 MISSING_IDENTITY / system 分支），
    // 便于调用侧与测试断言本次 S 到底取自 thread 持久化、显式 params 还是空集。
    result = {
      ...result,
      details: {
        ...result.details,
        sessionSource,
      },
    };

    // audit_action：只有 actor（employee 行）与可解析 subject 同时存在才落行；
    // 匿名 / 员工不存在无法满足 FK/NOT NULL，按 D-27 不落匿名路径。
    if (employee && parsedSubject.kind !== "invalid") {
      await this.writeAuditAction({
        employeeId: employee.id,
        // principal 原样存（不 trim）：审计要保留调用方传入的主体快照。
        principalId: params.subject,
        capabilityId: params.capabilityKey,
        // 桥接列只写「真实存在」的 id：node/thread 缺失时 FK 会拒绝插入，
        // 而审计必须留下本次决策（缺失事实已在 details.reasonDetail 说明）。
        nodeId: node ? (params.nodeId ?? null) : null,
        threadId: threadExists ? (params.threadId ?? null) : null,
        argsHash: sha256OfArgs(params.args),
        decision: result.decision,
        reasonCode: result.reasonCode,
      });
    }

    return result;
  }

  /**
   * W40-2（X-16）：取三层配额行（user / employee / node）并聚合命中层的用量。
   *
   * ## 为什么只查一次
   *
   * `where` 传数组时 TypeORM 生成 `… WHERE (scope='user' AND scope_id=$1) OR
   * (scope='employee' AND scope_id=$2) OR (scope='node' AND scope_id=$3)`，一条 SQL
   * 拿全三层；每一次能力判定都会过这里，按层查三次是纯浪费往返。
   *
   * ## 为什么不注入 `EmployeeQuotaLayerService`
   *
   * 注入会让 evaluation 域反向依赖 quota-layers 域，而 quota-layers 的写面回头要读
   * employee / node 校验目标存在（`requireTarget`）——两域互指，Nest 侧得靠
   * forwardRef 才能装配。为两个只读 select 建环不值得：这里用
   * `DataSource.getRepository` 现取，与 `EmployeeOffboardingService` /
   * `EmployeeDeskReadService` 的跨域只读写法一致（实体在 DataSource 的全局实体 glob 里注册）。
   *
   * ## 失败语义：fail-open + 可诊断
   *
   * 取行或聚合用量抛错时 warn 后返回空集合（= 本次不接 Q 层），**不**把基础设施故障
   * 报成 `QUOTA_LAYER_EXCEEDED`——那是错误根因归因，会把排障带偏。上限本身没有因此
   * 消失：会话创建闸门（`EmployeeDeskService.startSession` 的 Redis 锁 + 429）仍是
   * 权威点，本条路径只是把同一份配置接进「每一次能力判定」。`lookupFailed` 透到
   * `details.quotaLookupFailed`，让「这次闸门没生效」在审计里可查。
   */
  private async resolveQuotaLayers(input: {
    employeeId: string | null;
    userId: number | null;
    nodeId: string | null;
  }): Promise<{ layers: EmployeeScopeQuotaLayer[]; lookupFailed: boolean }> {
    const targets: FindOptionsWhere<EmployeeQuotaLayer>[] = [];
    if (input.userId !== null) {
      targets.push({ scope: "user", scopeId: String(input.userId) });
    }
    // 写入侧 uuid 统一小写存（quota-layers.service `normalizeScopeId`），读侧同样小写。
    if (input.employeeId) {
      targets.push({
        scope: "employee",
        scopeId: input.employeeId.toLowerCase(),
      });
    }
    if (input.nodeId) {
      targets.push({ scope: "node", scopeId: input.nodeId.toLowerCase() });
    }
    if (targets.length === 0) return { layers: [], lookupFailed: false };

    try {
      const rows = await this.dataSource
        .getRepository(EmployeeQuotaLayer)
        .find({ where: targets });
      const configured = rows
        .map((row) => ({
          scope: row.scope,
          scopeId: row.scopeId,
          rules: parseQuota(row.rules),
        }))
        .filter((row) => hasQuotaRule(row.rules));
      // 无行 / 行存在但三键全空 ⇒ 零用量查询，决策与 details 与接入前逐字一致。
      if (configured.length === 0) return { layers: [], lookupFailed: false };

      const layers: EmployeeScopeQuotaLayer[] = [];
      for (const row of configured) {
        layers.push({
          ...row,
          usage: await this.aggregateQuotaUsage(row.scope, row.scopeId),
        });
      }
      return { layers, lookupFailed: false };
    } catch (error) {
      this.logger.warn(
        `employee quota: layer lookup failed, Q gate skipped (fail-open): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return { layers: [], lookupFailed: true };
    }
  }

  /** 按层取用量桶：三层计量的对象不同，不能跨层套用（见 `EmployeeScopeQuotaLayer`）。 */
  private async aggregateQuotaUsage(
    scope: EmployeeQuotaLayerScope,
    scopeId: string,
  ): Promise<EmployeeQuotaUsage> {
    if (scope === "user") {
      return this.threadService.aggregateUserQuotaUsage(Number(scopeId));
    }
    if (scope === "employee") {
      return this.threadService.aggregateEmployeeQuotaUsage(scopeId);
    }
    return this.threadService.aggregateNodeQuotaUsage(scopeId);
  }
  /**
   * R289：把 capabilities 注册表的治理决策映射到 employee 策略层。
   *
   * 消毒与四语义层聚合全部交给既有纯函数 `classifyCapabilityPermission(row, "write")`
   * （ADR-041/040 口径），这里不重写策略。**注册来源守卫（registration provenance
   * guard）**：只有经 `CapabilityService.create` 落库（`createdBy` 非空）的能力行才参与
   * 治理策略；**Phase 1 过渡语义**：查不到行 / 查询失败 / enabled=false / createdBy 为空
   * （raw SQL seed 或迁移行）一律回退 allow 并 warn——历史真 PG 夹具只 seed
   * `employee_version.capability_set`，另有夹具用裸 INSERT 造 capabilities 行且没有
   * 创建人；把它们打成 ask/deny 会破坏既有授权路径。不可逆点见 ADR-047「R289：ask
   * 策略来源」小节。
   */
  private async resolveSystemEmployeeCapabilityDecision(
    capabilityKey: string,
  ): Promise<{
    decision: "allow" | "ask" | "deny";
    source: "capability" | "transition-allow";
  }> {
    const key = typeof capabilityKey === "string" ? capabilityKey.trim() : "";
    const fallback = (why: string) => {
      this.logger.warn(
        `evaluateSystemEmployeeRun: capability ${key || "(empty)"} ${why}，` +
          `R289 过渡回退 allow（policySource=transition-allow）`,
      );
      return {
        decision: "allow" as const,
        source: "transition-allow" as const,
      };
    };
    if (!key || !this.dataSource) return fallback("key 为空 / DataSource 缺失");

    try {
      const rows = (await this.dataSource.query(
        `SELECT "key", "kind", "scope", "attestation", "enabled", "createdBy"
           FROM "capabilities" WHERE "key" = $1 LIMIT 1`,
        [key],
      )) as Array<Record<string, unknown>>;
      const row = rows?.[0];
      if (!row) return fallback("无 capabilities 行");
      if (row.enabled !== true) return fallback("capabilities 行 disabled");
      if (
        typeof row.createdBy !== "string" ||
        row.createdBy.trim().length === 0
      ) {
        return fallback("capabilities 行无 createdBy（非注册链路写入）");
      }
      // 落库行（scope/attestation 为 jsonb 对象）直接投影；纯函数内部自消毒，
      // 畸形声明按 ADR-041 fail-closed，不在服务层复制策略。
      return {
        decision: classifyCapabilityPermission(
          row as unknown as InProcessCapability,
          "write",
        ),
        source: "capability",
      };
    } catch (err: unknown) {
      this.logger.warn(
        `evaluateSystemEmployeeRun: capabilities 查询失败 for ${key}: ` +
          (err instanceof Error ? err.message : String(err)) +
          `，R289 过渡回退 allow（policySource=transition-allow）`,
      );
      return { decision: "allow", source: "transition-allow" };
    }
  }

  /**
   * Phase 1 切片 3b-2 / R287-B：系统主体（`system:schedule`）发起 `employee_run` 时的求值。
   *
   * 与 `evaluate()`（user 主体）共享同一个纯函数与同一张 `audit_action` 表；G 层读取
   * 持久化 system 主体授权行（迁移 1790000000215/216），不再内存构造隐式 grant。
   *
   * 判定：
   *   · 员工不存在 / 非 published / 无当前版本 → `EMPLOYEE_NOT_ACTIVE`（纯函数）；
   *   · 无 active system grant 行 → `NO_GRANT`，`details.reasonDetail='SYSTEM_GRANT_MISSING'`；
   *   · G 子集（capability_subset，空 = 不收窄 ⇒ G = E）不含请求能力 → `NOT_IN_GRANT`；
   *   · E 不含请求能力 → `NOT_IN_EMPLOYEE`（policy 四层除 employee 外均 allow）；
   *   · 能力注册表有启用行 ⇒ employee 层取 `classifyCapabilityPermission(row, "write")`；
   *     无行 / 查询失败 / disabled ⇒ 过渡回退 allow（details.policySource 归因）；
   *   · 通过且策略 ask → `ASK_PENDING_APPROVAL`；全 allow → `allow`。
   * grant 行的 `scope_json` 作为资源边界。
   *
   * 审计：employee 行存在时尽力写 `audit_action`（`principal_id='system:schedule'`、
   * `node_id/thread_id` 为 NULL、`args_hash=sha256(stableKey(args ?? {}))`）；
   * employee 不存在时无合法 FK 目标，按 D-27 **skip 审计并 warn**（fail-closed
   * 仍返回 deny）。
   */
  async evaluateSystemEmployeeRun(
    params: SystemEmployeeRunEvaluationParams,
  ): Promise<EmployeeScopeEvaluation> {
    const employeeId =
      typeof params.employeeId === "string" ? params.employeeId.trim() : "";

    const employee = employeeId
      ? await this.employeeRepo.findOne({ where: { id: employeeId } })
      : null;

    let currentVersion: EmployeeVersion | null = null;
    if (employee?.currentVersionId) {
      currentVersion = await this.versionRepo.findOne({
        where: { id: employee.currentVersionId, employeeId: employee.id },
      });
    }

    // E = 员工当前发布版本的 capabilitySet；非数组按空集（纯函数判 EMPLOYEE_NOT_ACTIVE）。
    const capabilitySet = currentVersion?.capabilitySet;
    const employeeCapabilities = Array.isArray(capabilitySet)
      ? [...new Set(capabilitySet)]
      : [];

    const projectId =
      typeof params.projectId === "string" && params.projectId.trim()
        ? params.projectId.trim()
        : null;

    // R287-B：G = 持久化 system 主体授权行（而不是内存隐式 grant = E）。
    // 只认 status='active' / principal_kind='system' / principal_ref='system:schedule'；
    // 部分唯一索引保证同一员工至多一条，空 capability_subset = 不额外收窄（G=E）。
    const systemGrant = employee
      ? await this.grantRepo.findOne({
          where: {
            employeeId: employee.id,
            principalKind: "system",
            principalRef: SYSTEM_SCHEDULE,
            status: "active",
          },
        })
      : null;

    // R287-C：S 来源（会话锚点）。G 段（systemGrant）由 R287-B 负责，不在此处改动。
    //
    // 优先级：显式 threadId → sessionId 反查 thread → 无 thread（保持 Phase 1
    // 过渡语义 S = E∩G）。thread 存在且 active ⇒ 用持久化的会话级 S + 会话区间；
    // closed ⇒ S=[]（关闭后不再授予任何能力，请求任何 key 都 NOT_IN_SESSION）。
    // 跨员工 thread 一律视为**不存在**（fail-closed：不拿别人的会话授予给自己用）。
    const threadSnapshot = params.threadId
      ? await this.threadService.getForEvaluation(params.threadId)
      : params.sessionId
        ? await this.threadService.findBySessionId(params.sessionId)
        : null;
    const threadForEmployee =
      threadSnapshot && threadSnapshot.employeeId === employeeId
        ? threadSnapshot
        : null;
    const threadSource: "thread" | "none" = threadForEmployee
      ? "thread"
      : "none";

    const sessionCapabilities =
      threadSource === "thread"
        ? threadForEmployee.status === "closed"
          ? []
          : threadForEmployee.sessionCapabilities
        : employeeCapabilities;
    const sessionResourceScope =
      threadSource === "thread"
        ? threadForEmployee.status === "closed"
          ? null
          : (threadForEmployee.sessionResourceScope ??
            (projectId ? `project:${projectId}` : "global"))
        : projectId
          ? `project:${projectId}`
          : "global";

    // R289：ask 策略来源。缺失声明（无行/查询失败/disabled）走过渡回退 allow，
    // 其余三层保持 allow；ask 由纯函数聚合后自然产出 ASK_PENDING_APPROVAL。
    const capabilityPolicy = await this.resolveSystemEmployeeCapabilityDecision(
      params.capabilityKey,
    );

    const evaluation = evaluateEmployeeScope({
      identity: {
        // employee 不存在时仍保留请求的 actor id（纯函数会因 employee 快照为 null 判
        // EMPLOYEE_NOT_ACTIVE，而不是把缺失的 actor 误报成 MISSING_IDENTITY）。
        actorEmployeeId: employee?.id ?? (employeeId || null),
        subjectPrincipal: SYSTEM_SCHEDULE,
        threadId: threadForEmployee?.id ?? null,
        nodeId: null,
      },
      employee: employee
        ? {
            status: employee.status,
            currentVersion: currentVersion
              ? { capabilitySet: currentVersion.capabilitySet }
              : null,
          }
        : null,
      grant: systemGrant
        ? {
            status: systemGrant.status,
            capabilitySubset: systemGrant.capabilitySubset,
            scopeJson: systemGrant.scopeJson,
            deviceBinding: systemGrant.deviceBinding,
            expiryAt: systemGrant.expiryAt,
          }
        : null,
      // S：有会话锚点用其持久化授予（closed ⇒ 空集）；无锚点保持 E∩G 过渡语义。
      sessionCapabilities,
      sessionResourceScope,
      // R289：employee 层取能力治理决策；其余三层保持 allow。
      policyLayers: {
        managed: "allow",
        employee: capabilityPolicy.decision,
        grant: "allow",
        session: "allow",
      },
      request: {
        capabilityKey: params.capabilityKey,
        resourceScope: sessionResourceScope,
      },
      node: null,
      principalUserId: null,
      now: new Date(),
    });

    const result: EmployeeScopeEvaluation = {
      ...evaluation,
      details: {
        ...evaluation.details,
        // R287-C：S 来源归因。thread → 会话锚点持久化授予；none → 过渡语义 E∩G。
        sessionSource: threadSource,
        threadSource,
        // R289：ask 策略来源归因（capability 行治理决策 vs 过渡回退 allow）。
        policySource: capabilityPolicy.source,
        // 缺失持久化 system grant → NO_GRANT 的可归因细节（与 user 路径的
        // SYSTEM_PRINCIPAL_PENDING_SLICE_3B 区分：行已落表，这里是真的没授权）。
        ...(systemGrant === null && evaluation.reasonCode === "NO_GRANT"
          ? { reasonDetail: "SYSTEM_GRANT_MISSING" }
          : {}),
      },
    };

    if (employee && params.audit !== false) {
      // R287-A：executor 侧门禁已对同一调用写唯一审计行时，binder 纵深防御
      // 调用传 audit:false，避免一次调用产生两条审计。
      await this.writeAuditAction({
        employeeId: employee.id,
        principalId: SYSTEM_SCHEDULE,
        capabilityId: params.capabilityKey,
        nodeId: null,
        // R287-C：有 thread 锚点时把决策归因到真实行（audit_action.thread_id FK
        // → agent_thread SET NULL）；无锚点保持 NULL（过渡路径）。
        threadId: threadForEmployee?.id ?? null,
        argsHash: sha256OfArgs(params.args),
        decision: result.decision,
        reasonCode: result.reasonCode,
      });
    } else {
      // employee 不存在 ⇒ audit_action.employee_id 的 FK 无法满足，禁止写非法行
      // （D-27：匿名路径不落审计）。fail-closed 的判定仍在内存返回。
      this.logger.warn(
        `evaluateSystemEmployeeRun: employee ${employeeId || "(empty)"} 不存在，` +
          `跳过 audit_action（FK 无法满足）`,
      );
    }

    return result;
  }

  /**
   * v2 切片 D：`employee_chat`（user 主体）受控工具的只读求值入口。
   *
   * 与 `evaluateSystemEmployeeRun`（system 主体）平行，但走 `evaluate()` 的
   * user 主体路径：G 读该用户的 active grant，S 从会话锚点 thread 持久化值取。
   *
   * 口径（契约 §2.2）：
   *   · `threadId` 按 `sessionId` 反查 thread；thread 不存在 ⇒ 传 null，
   *     `evaluate()` 按「无 thread」处理，S 取空集——**不** fail-open 成 E∩G 全量；
   *   · 能力策略复用 `resolveSystemEmployeeCapabilityDecision`（与 system 路径
   *     同一实现，逐字不变），`policySource` 归因写进 details；
   *   · `policyLayers = { managed: "allow", employee: policy.decision,
   *     grant: "allow", session: "allow" }`；
   *   · `sessionCapabilities` / `sessionResourceScope` 只取 thread 持久化值，
   *     缺 thread 不退回 E∩G；`resourceScope = thread.sessionResourceScope ?? "global"`；
   *   · `evaluate()` 内部已写 `audit_action`（`principal_id = subject`），本方法
   *     不新增第二张表、不重复写行。
   */
  async evaluateUserEmployeeChatTool(params: {
    employeeId: string;
    subject: string;
    sessionId: string;
    capabilityKey: string;
    args?: unknown;
  }): Promise<EmployeeScopeEvaluation> {
    const employeeId =
      typeof params.employeeId === "string" ? params.employeeId.trim() : "";
    const subject =
      typeof params.subject === "string" ? params.subject.trim() : "";

    // thread 锚点：按 sessionId 反查；不存在 ⇒ null（不臆造 thread）。
    const threadSnapshot = params.sessionId
      ? await this.threadService.findBySessionId(params.sessionId)
      : null;
    const threadId = threadSnapshot?.id ?? null;

    // 能力治理决策（与 system 路径同一实现；缺行/失败/disabled 过渡回退 allow）。
    const capabilityPolicy = await this.resolveSystemEmployeeCapabilityDecision(
      params.capabilityKey,
    );

    // S 只取 thread 持久化值；closed ⇒ 空集；缺 thread ⇒ 空集（不退回 E∩G）。
    const threadActive =
      threadSnapshot !== null && threadSnapshot.status !== "closed";
    const sessionCapabilities = threadActive
      ? threadSnapshot.sessionCapabilities
      : [];
    const sessionResourceScope = threadActive
      ? threadSnapshot.sessionResourceScope
      : null;
    const resourceScope = sessionResourceScope ?? "global";

    const evaluation = await this.evaluate({
      employeeId,
      subject,
      threadId,
      capabilityKey: params.capabilityKey,
      resourceScope,
      sessionCapabilities,
      sessionResourceScope,
      policyLayers: {
        managed: "allow",
        employee: capabilityPolicy.decision,
        grant: "allow",
        session: "allow",
      },
      args: params.args,
    });

    return {
      ...evaluation,
      details: {
        ...evaluation.details,
        policySource: capabilityPolicy.source,
      },
    };
  }

  /**
   * R288-A：审批单键 → `agent_approvals.id`（uuid）。
   *
   * `audit_action.approval_id` 是 uuid（迁移 212），存的是审批**行 id**，
   * 不是 `apr-...` 键。用已有 DataSource 直查，避免 employee ↔ agent 模块
   * 反向注入；读不到（缺表/缺行/驱动异常）返回 null，由调用方 best-effort no-op。
   */
  private async resolveApprovalId(approvalKey: string): Promise<string | null> {
    if (!approvalKey || !this.dataSource) return null;
    try {
      const rows = (await this.dataSource.query(
        `SELECT id FROM agent_approvals WHERE "approvalKey" = $1 LIMIT 1`,
        [approvalKey],
      )) as Array<{ id?: string }>;
      const id = rows?.[0]?.id;
      return typeof id === "string" ? id : null;
    } catch (err: unknown) {
      this.logger.warn(
        `approval id lookup failed for ${approvalKey}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
      return null;
    }
  }

  /**
   * R288-A：ask 建单后把审批行 uuid 桥接到**本次求值**的审计行。
   *
   * 定位四元组 `(employee_id, principal_id, capability_id, args_hash)` +
   * `result_status IS NULL AND approval_id IS NULL`，按创建时间倒序取 1 条。
   * 条件 UPDATE 再钉一次 `approval_id IS NULL`，所以：
   *   · 一次求值调用仍只有一条 audit_action（不 insert、不复制行）；
   *   · 同一 (会话, 工具, 参数) 的并发调用由稳定审批键 + 唯一约束共用同一张
   *     审批单；各次调用的审计行**各自**桥接到该 uuid（`IS NULL` 只防覆盖，
   *     不是竞选唯一一行），expire 批量回填对两条都可见。R289 真 PG 并发
   *     e2e 已实测钉住；R288 初稿「只有先到者拿到桥接」的推测不成立。
   */
  async linkEmployeeRunAuditApproval(input: {
    approvalKey: string;
    employeeId: string;
    capabilityKey: string;
    args?: unknown;
    /**
     * 审计行主体。`employee_run` 缺省 `system:schedule`（既有行为逐字不变）；
     * `employee_chat` 传 `user:<id>` 以桥接到 user 主体写入的那一行。
     */
    principalId?: string;
  }): Promise<boolean> {
    try {
      const approvalId = await this.resolveApprovalId(input.approvalKey);
      if (!approvalId) return false;
      const principalId = input.principalId ?? SYSTEM_SCHEDULE;
      const row = await this.auditActionRepo.findOne({
        where: {
          employeeId: input.employeeId,
          principalId,
          capabilityId: input.capabilityKey,
          argsHash: sha256OfArgs(input.args ?? {}),
          resultStatus: IsNull(),
          approvalId: IsNull(),
        },
        order: { createdAt: "DESC", id: "DESC" },
      });
      if (!row) return false;
      const updated = await this.auditActionRepo
        .createQueryBuilder()
        .update(AuditAction)
        .set({ approvalId })
        .where('"id" = :id', { id: row.id })
        .andWhere('"result_status" IS NULL')
        .andWhere('"approval_id" IS NULL')
        .execute();
      return (updated.affected ?? 0) > 0;
    } catch (err: unknown) {
      this.logger.warn(
        `audit_action approval bridge failed for ${input.approvalKey}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
      return false;
    }
  }

  /**
   * R288-A：工具调用终态回填 `result_status`（+ 可选审批桥接列）。
   *
   * 只更新最近一条**尚未回填**的审计行（`result_status IS NULL`），条件写保证
   * 同一行只回填一次（并发第二次命中 0 行）。查不到行/no-op、写失败都只 warn，
   * 绝不阻断工具主流程；返回是否真的回填了一行供测试断言。
   */
  async backfillEmployeeRunAudit(input: {
    employeeId: string;
    capabilityKey: string;
    args?: unknown;
    resultStatus: AuditActionResultStatus;
    approvalId?: string | null;
    /** 审计行主体；`employee_run` 缺省 `system:schedule`，`employee_chat` 传 `user:<id>`。 */
    principalId?: string;
  }): Promise<boolean> {
    try {
      const principalId = input.principalId ?? SYSTEM_SCHEDULE;
      const row = await this.auditActionRepo.findOne({
        where: {
          employeeId: input.employeeId,
          principalId,
          capabilityId: input.capabilityKey,
          argsHash: sha256OfArgs(input.args ?? {}),
          resultStatus: IsNull(),
        },
        order: { createdAt: "DESC", id: "DESC" },
      });
      if (!row) return false;
      const updated = await this.auditActionRepo
        .createQueryBuilder()
        .update(AuditAction)
        .set({
          resultStatus: input.resultStatus,
          ...(input.approvalId ? { approvalId: input.approvalId } : {}),
        })
        .where('"id" = :id', { id: row.id })
        .andWhere('"result_status" IS NULL')
        .execute();
      return (updated.affected ?? 0) > 0;
    } catch (err: unknown) {
      this.logger.warn(
        `audit_action result backfill failed for ${input.employeeId}/${input.capabilityKey}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
      return false;
    }
  }

  /**
   * R288-A：按审批键回填 rejected（人工 deny / replay 后拒绝）。
   * 审批行不存在或审计行尚未建立 ⇒ no-op 返回 0，不抛错。
   */
  async backfillByApprovalKey(
    approvalKey: string,
    resultStatus: AuditActionResultStatus,
  ): Promise<number> {
    try {
      const approvalId = await this.resolveApprovalId(approvalKey);
      if (!approvalId) return 0;
      const updated = await this.auditActionRepo
        .createQueryBuilder()
        .update(AuditAction)
        .set({ resultStatus })
        .where('"approval_id" = :approvalId', { approvalId })
        .andWhere('"result_status" IS NULL')
        .execute();
      return updated.affected ?? 0;
    } catch (err: unknown) {
      this.logger.warn(
        `audit_action approval backfill failed for ${approvalKey}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
      return 0;
    }
  }

  /**
   * R288-A：expire 扫描批量回填 rejected。
   *
   * `expireStalePending` 只返回 `{expired, sessionIds}`，没有 approvalKey，
   * 因此按 `audit_action.approval_id → agent_approvals.id` 关联，谓词钉住
   * `ap.status='expired'` + `a.result_status IS NULL`（幂等，一次调用一条行）。
   * 若 ask 建单时桥接没成功（或审计行还没写），这里自然命中 0 行——no-op。
   */
  async backfillRejectedBySessionIds(
    sessionIds: string[],
    now?: Date,
  ): Promise<number> {
    const UUID_RE =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const ids = (sessionIds ?? []).filter((id) => UUID_RE.test(id));
    if (ids.length === 0) return 0;
    try {
      const rawRows: unknown = await this.dataSource.query(
        `UPDATE audit_action a SET result_status = 'rejected'
         FROM agent_approvals ap
         WHERE a.approval_id = ap.id
           AND ap.status = 'expired'
           AND ap."sessionId" = ANY($1::uuid[])
           AND a.result_status IS NULL
           ${now ? 'AND ap."decidedAt" >= $2' : ""}
         RETURNING a.id`,
        now ? [ids, now.toISOString()] : [ids],
      );
      return unwrapPgReturningRows<{ id: string }>(rawRows).length;
    } catch (err: unknown) {
      this.logger.warn(
        `audit_action expired-approval backfill failed: ` +
          (err instanceof Error ? err.message : String(err)),
      );
      return 0;
    }
  }

  private async writeAuditAction(payload: {
    employeeId: string;
    principalId: string;
    capabilityId: string;
    nodeId: string | null;
    threadId: string | null;
    argsHash: string;
    decision: AuditActionDecision;
    reasonCode: string | null;
  }): Promise<void> {
    try {
      await this.auditActionRepo.insert({
        employeeId: payload.employeeId,
        principalId: payload.principalId,
        capabilityId: payload.capabilityId,
        nodeId: payload.nodeId,
        threadId: payload.threadId,
        argsHash: payload.argsHash,
        decision: payload.decision,
        reasonCode: payload.reasonCode,
        resultStatus: null,
        approvalId: null,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `audit_action write failed for employee ${payload.employeeId} ` +
          `capability ${payload.capabilityId}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}

/** 参数摘要：`sha256(stableKey(args ?? {}))`，hex 长度恒 64。 */
export function sha256OfArgs(args: unknown): string {
  return createHash("sha256")
    .update(stableKey(args ?? {}))
    .digest("hex");
}
