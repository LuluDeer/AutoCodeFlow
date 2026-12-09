import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { createHash } from "node:crypto";
import { DataSource, Repository } from "typeorm";

import { stableKey } from "../../capability/scope/merge-rules";
import {
  EmployeeThreadEvaluationSnapshot,
  EmployeeThreadService,
} from "../employee-thread.service";
import {
  AuditAction,
  AuditActionDecision,
} from "../entities/audit-action.entity";
import { Employee } from "../entities/employee.entity";
import { EmployeeGrant } from "../entities/employee-grant.entity";
import { EmployeeVersion } from "../entities/employee-version.entity";
import {
  EmployeeScopeEvaluation,
  EmployeeScopePolicyLayers,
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
 * - **subject**：只解析 `user:<int>`（`users.id` 是 integer）。`system:schedule` 属于
 *   Phase 1 G 层「系统主体授权行」，本轮**不发明 grant 列**：显式返回 `NO_GRANT` 并在
 *   details 登记 `SYSTEM_PRINCIPAL_PENDING_SLICE_3B`，留给切片 3b 接入。
 * - **grant**：`employeeRepository/grantRepository` 查 `(employee_id, user_id, status='active')`
 *   唯一 active 行（部分唯一索引保证至多一条）；过期判定在纯函数。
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
