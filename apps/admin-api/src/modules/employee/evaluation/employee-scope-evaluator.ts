import type { Decision } from "../../capability/scope/scope-engine";
import { aggregateDecisions } from "../../capability/scope/merge-rules";

/**
 * 数字员工 Phase 1 切片 3a：E ∩ G ∩ S 求值纯函数（ADR-047 §3）。
 *
 * 本文件零 Nest / IO / DB 依赖：输入是「已解析的快照」，输出是决策 + reason 码 +
 * 生效能力集 + 归因细节。服务层（`employee-evaluation.service.ts`）负责解析
 * `user:<id>`、加载 employee/current version/grant/node/thread 并落 `audit_action`。
 *
 * ## 求值顺序（fail-closed，reason 码逐层可归因）
 *
 * 1. **身份**：缺 actor（`identity.actorEmployeeId`）或缺 subject
 *    （`identity.subjectPrincipal`）→ deny `MISSING_IDENTITY`。
 * 2. **E 员工层**：`employee.status !== 'published'` 或没有 currentVersion
 *    （`capabilitySet` 非数组视为无发布版本）→ deny `EMPLOYEE_NOT_ACTIVE`。
 * 3. **G grant 层**：无 grant / `status !== 'active'` → deny `NO_GRANT`；
 *    `expiryAt <= now` → deny `GRANT_EXPIRED`。
 * 4. **G 只能收窄（D-42）**：`capabilitySubset` 空数组 = 不额外收窄（G = E，与
 *    ADR-046 §3 / ADR-047 §2.1 逐字一致）；非空子集必须 ⊆ E，出现岗位外 key 时整次
 *    求值 fail-closed → deny `NOT_IN_EMPLOYEE`（防「发布收窄后旧 grant 瞬间越岗」）。
 * 5. **能力交集**：`effective = E ∩ G ∩ S`；请求 capability 依次查 E → G → S，
 *    不在对应集合 → deny `NOT_IN_EMPLOYEE` / `NOT_IN_GRANT` / `NOT_IN_SESSION`。
 * 6. **策略层**：`aggregateDecisions([managed, employee, grant, session])`（不改
 *    ADR-040 算法：any-deny；空集/全 undefined 回落 `ask`）。deny 时 managed 层为
 *    deny → `MANAGED_DENY`，否则 → `POLICY_DENY`；ask 在能力/资源/节点全部通过后
 *    返回 `ASK_PENDING_APPROVAL`。
 * 7. **资源 scope**：请求先过 G 的 `scopeJson = { projects: string[], resources: string[] }`，
 *    再过 `sessionResourceScope`。支持 `global` / `project:<id>` / `resource:<type>:<id>`；
 *    未知/越界 fail-closed → `SCOPE_OUT_OF_GRANT_RANGE` / `SCOPE_OUT_OF_SESSION_RANGE`。
 *    **空 `scopeJson`（缺失 / `{}` / 两数组均为空）视为不额外限制**，与空 grant 子集
 *    同语义；一旦 `projects` / `resources` 任一非空，则 `global` 不再被覆盖（只能
 *    命中列出的 project / resource），未列出的资源一律拒绝。
 * 8. **节点归属**：`identity.nodeId` 有值时必须提供 node 快照；personal 节点要求
 *    `principalUserId === node.ownerUserId`，否则（含 node 缺失）deny
 *    `NODE_OWNER_MISMATCH`。shared 节点不做单人归属校验。
 *
 * 只有 7/8 均通过、策略层无 deny/ask 才 allow（reason = null）。
 *
 * ## 本切片明确的边界
 *
 * - **`deviceBinding` 不参与求值**：输入里保留 grant 快照但 identity 没有设备指纹；
 *   设备绑定属于节点注册/会话切片（3b/4），本轮不发明设备身份。
 * - **thread 归属**不在纯函数内：服务层按 threadId 加载 `agent_thread` 并校验
 *   `employee_id` / `user_id`，不匹配按 `MISSING_IDENTITY` fail-closed。
 * - **`system:schedule`**：Phase 1 系统主体授权行（G 层的系统主体）尚属切片 3b；
 *   服务层本轮对 `system:schedule` 返回 `NO_GRANT` 并登记待接入，不发明 grant 列。
 * - **时间**：`now` 是显式输入（默认 `new Date()`），仅用于 `expiryAt` 判定，便于单测。
 */

export type EmployeeScopeDecision = "allow" | "ask" | "deny";

export type EmployeeScopeReasonCode =
  | "MISSING_IDENTITY"
  | "EMPLOYEE_NOT_ACTIVE"
  | "NO_GRANT"
  | "GRANT_EXPIRED"
  | "NOT_IN_EMPLOYEE"
  | "NOT_IN_GRANT"
  | "NOT_IN_SESSION"
  | "MANAGED_DENY"
  | "POLICY_DENY"
  | "ASK_PENDING_APPROVAL"
  | "SCOPE_OUT_OF_GRANT_RANGE"
  | "SCOPE_OUT_OF_SESSION_RANGE"
  | "NODE_OWNER_MISMATCH";

/** 双身份 + 会话/节点锚点（缺 actor 或 subject 即 fail-closed）。 */
export interface EmployeeScopeIdentity {
  actorEmployeeId?: string | null;
  subjectPrincipal?: string | null;
  threadId?: string | null;
  nodeId?: string | null;
}

/** 员工快照：只需状态与当前发布版本的能力集。 */
export interface EmployeeScopeEmployeeSnapshot {
  status: string;
  currentVersion?: {
    capabilitySet?: string[] | null;
  } | null;
}

/** grant 快照：空 capabilitySubset = 不额外收窄；空 scopeJson = 不额外限制。 */
export interface EmployeeScopeGrantSnapshot {
  status: string;
  capabilitySubset?: string[] | null;
  scopeJson?: Record<string, unknown> | null;
  deviceBinding?: string[] | null;
  expiryAt?: Date | string | null;
}

/** 四层策略决策；缺省 = undefined（aggregateDecisions 空集回落 ask）。 */
export interface EmployeeScopePolicyLayers {
  managed?: Decision;
  employee?: Decision;
  grant?: Decision;
  session?: Decision;
}

export interface EmployeeScopeRequest {
  capabilityKey: string;
  resourceScope: string;
}

export interface EmployeeScopeNodeSnapshot {
  capabilityProfile: string;
  ownerUserId?: number | null;
}

export interface EmployeeScopeEvaluatorInput {
  identity: EmployeeScopeIdentity;
  employee: EmployeeScopeEmployeeSnapshot | null;
  grant?: EmployeeScopeGrantSnapshot | null;
  sessionCapabilities?: string[] | null;
  sessionResourceScope?: string | null;
  policyLayers?: EmployeeScopePolicyLayers | null;
  request: EmployeeScopeRequest;
  node?: EmployeeScopeNodeSnapshot | null;
  principalUserId?: number | null;
  /** 时间注入点（仅用于 expiry 判定）；缺省取当前时刻。 */
  now?: Date;
}

export interface EmployeeScopeDetails {
  actorEmployeeId?: string | null;
  subjectPrincipal?: string | null;
  threadId?: string | null;
  nodeId?: string | null;
  capabilityKey?: string;
  resourceScope?: string;
  effectiveCapabilities?: string[];
  grantCapabilitySubset?: string[];
  grantScope?: Record<string, unknown> | null;
  sessionCapabilities?: string[];
  sessionResourceScope?: string | null;
  policyDecision?: Decision;
  layerDecisions?: EmployeeScopePolicyLayers;
  nodeCapabilityProfile?: string;
  nodeOwnerUserId?: number | null;
  principalUserId?: number | null;
  /** 更细的归因（如 THREAD_IDENTITY_MISMATCH / SYSTEM_PRINCIPAL_PENDING_SLICE_3B）。 */
  reasonDetail?: string;
  [key: string]: unknown;
}

export interface EmployeeScopeEvaluation {
  decision: EmployeeScopeDecision;
  reasonCode: EmployeeScopeReasonCode | null;
  effectiveCapabilities: string[];
  details: EmployeeScopeDetails;
}

/** 去重且保序的字符串集合（输入来自 jsonb，防御非字符串元素）。 */
function toStringSet(value: unknown): Set<string> {
  const out = new Set<string>();
  if (!Array.isArray(value)) return out;
  for (const item of value) {
    if (typeof item === "string") out.add(item);
  }
  return out;
}

function toStringArray(value: unknown): string[] {
  return [...toStringSet(value)];
}

/** 解析 scopeJson 的数组字段；非数组 / 含非字符串元素 → malformed（fail-closed）。 */
function normalizeScopeList(value: unknown): {
  values: Set<string>;
  malformed: boolean;
} {
  if (value === undefined || value === null) {
    return { values: new Set<string>(), malformed: false };
  }
  if (!Array.isArray(value)) {
    return { values: new Set<string>(), malformed: true };
  }
  const values = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") {
      return { values: new Set<string>(), malformed: true };
    }
    values.add(item);
  }
  return { values, malformed: false };
}

function deny(
  reasonCode: EmployeeScopeReasonCode,
  details: EmployeeScopeDetails,
  effectiveCapabilities: string[] = [],
): EmployeeScopeEvaluation {
  return {
    decision: "deny",
    reasonCode,
    effectiveCapabilities,
    details,
  };
}

/** 资源区间解析结果；`invalid` 表示未知格式（fail-closed）。 */
type ParsedResourceScope =
  | { kind: "global" }
  | { kind: "project"; projectId: string }
  | { kind: "resource"; resourceType: string; resourceId: string }
  | { kind: "invalid" };

/** 解析 `global` / `project:<id>` / `resource:<type>:<id>`；其余一律 invalid。 */
export function parseResourceScope(value: unknown): ParsedResourceScope {
  if (typeof value !== "string") return { kind: "invalid" };
  const raw = value.trim();
  if (raw === "global") return { kind: "global" };
  if (raw.startsWith("project:")) {
    const projectId = raw.slice("project:".length);
    if (projectId.length === 0 || projectId.includes(":")) {
      return { kind: "invalid" };
    }
    return { kind: "project", projectId };
  }
  if (raw.startsWith("resource:")) {
    const rest = raw.slice("resource:".length);
    const sep = rest.indexOf(":");
    if (sep <= 0 || sep === rest.length - 1) return { kind: "invalid" };
    const resourceType = rest.slice(0, sep);
    const resourceId = rest.slice(sep + 1);
    if (resourceType.length === 0 || resourceId.length === 0) {
      return { kind: "invalid" };
    }
    return { kind: "resource", resourceType, resourceId };
  }
  return { kind: "invalid" };
}

/**
 * 请求资源是否落在 grant 的 `scopeJson` 内。
 *
 * 语义：`scopeJson` 缺失 / `{}` / `projects` 与 `resources` 均为空 = **不额外限制**；
 * 任一数组非空 = 只允许列出的 project / resource（global 不再被覆盖）。
 */
export function isWithinGrantScope(
  scopeJson: Record<string, unknown> | null | undefined,
  request: ParsedResourceScope,
): boolean {
  const projects = normalizeScopeList(scopeJson?.projects);
  const resources = normalizeScopeList(scopeJson?.resources);
  // 结构非法（非数组 / 含非字符串元素）fail-closed，绝不因解析失败退化成「不限制」。
  if (projects.malformed || resources.malformed) return false;
  if (projects.values.size === 0 && resources.values.size === 0) return true; // 不额外限制

  if (request.kind === "invalid") return false;
  if (request.kind === "project") return projects.values.has(request.projectId);
  if (request.kind === "resource") {
    const canonical = `${request.resourceType}:${request.resourceId}`;
    return (
      resources.values.has(canonical) ||
      resources.values.has(
        `resource:${request.resourceType}:${request.resourceId}`,
      )
    );
  }
  return false; // global 在受限 scope 下越界
}

/**
 * 请求资源是否落在会话区间 `sessionResourceScope` 内。
 *
 * `undefined` / 空串 = 会话未声明额外资源限制（不额外限制）；`global` 覆盖一切；
 * `project:<id>` 只覆盖同 id 的 project 请求；`resource:<type>:<id>` 只覆盖完全相同的
 * resource 请求。未知格式/类型不匹配一律 false（fail-closed）。
 */
export function isWithinSessionScope(
  sessionResourceScope: string | null | undefined,
  request: ParsedResourceScope,
): boolean {
  if (
    sessionResourceScope === undefined ||
    sessionResourceScope === null ||
    sessionResourceScope.trim() === ""
  ) {
    return true;
  }
  const session = parseResourceScope(sessionResourceScope);
  if (session.kind === "invalid") return false;
  if (session.kind === "global") return true;
  if (request.kind === "invalid") return false;
  if (session.kind === "project") {
    return (
      request.kind === "project" && request.projectId === session.projectId
    );
  }
  return (
    request.kind === "resource" &&
    request.resourceType === session.resourceType &&
    request.resourceId === session.resourceId
  );
}

/** grant 过期判定：非法时间字符串按已过期处理（fail-closed）。 */
function isGrantExpired(
  expiryAt: Date | string | null | undefined,
  now: Date,
): boolean {
  if (expiryAt === undefined || expiryAt === null) return false;
  const expiry =
    expiryAt instanceof Date ? expiryAt : new Date(String(expiryAt));
  const time = expiry.getTime();
  if (Number.isNaN(time)) return true;
  return time <= now.getTime();
}

function policyDenyReason(
  layers: EmployeeScopePolicyLayers,
): EmployeeScopeReasonCode {
  return layers.managed === "deny" ? "MANAGED_DENY" : "POLICY_DENY";
}

/** 评估入口（纯函数：同一输入 + 同一 now 恒得同一输出）。 */
export function evaluateEmployeeScope(
  input: EmployeeScopeEvaluatorInput,
): EmployeeScopeEvaluation {
  const identity = input.identity ?? {};
  const request = input.request ?? {
    capabilityKey: "",
    resourceScope: "",
  };
  const policyLayers = input.policyLayers ?? {};
  const baseDetails: EmployeeScopeDetails = {
    actorEmployeeId: identity.actorEmployeeId ?? null,
    subjectPrincipal: identity.subjectPrincipal ?? null,
    threadId: identity.threadId ?? null,
    nodeId: identity.nodeId ?? null,
    capabilityKey: request.capabilityKey,
    resourceScope: request.resourceScope,
    principalUserId: input.principalUserId ?? null,
    layerDecisions: policyLayers,
  };

  // 1. 身份：actor 与 subject 缺一不可（D-27：不存在匿名路径）。
  if (!identity.actorEmployeeId || !identity.subjectPrincipal) {
    return deny("MISSING_IDENTITY", { ...baseDetails });
  }

  // 2. E 员工层：员工必须 published 且有当前发布版本（指针即权威）。
  if (!input.employee || input.employee.status !== "published") {
    return deny("EMPLOYEE_NOT_ACTIVE", { ...baseDetails });
  }
  const currentVersion = input.employee.currentVersion ?? null;
  if (!currentVersion || !Array.isArray(currentVersion.capabilitySet)) {
    return deny("EMPLOYEE_NOT_ACTIVE", { ...baseDetails });
  }
  const employeeSet = toStringSet(currentVersion.capabilitySet);

  // 3. G grant 层：无 active grant → NO_GRANT；过期 → GRANT_EXPIRED。
  const grant = input.grant ?? null;
  if (!grant || grant.status !== "active") {
    return deny("NO_GRANT", { ...baseDetails });
  }
  const now = input.now ?? new Date();
  if (isGrantExpired(grant.expiryAt, now)) {
    return deny("GRANT_EXPIRED", {
      ...baseDetails,
      grantCapabilitySubset: toStringArray(grant.capabilitySubset),
    });
  }

  // 4. G 只能收窄：空子集 = G = E；非空子集必须 ⊆ E（越岗 fail-closed）。
  const grantSubset = toStringArray(grant.capabilitySubset);
  const grantSet =
    grantSubset.length === 0 ? new Set(employeeSet) : new Set(grantSubset);
  if (grantSubset.some((key) => !employeeSet.has(key))) {
    return deny("NOT_IN_EMPLOYEE", {
      ...baseDetails,
      grantCapabilitySubset: grantSubset,
    });
  }

  // 5. S 会话层与能力交集：effective = E ∩ G ∩ S。
  const sessionSet = toStringSet(input.sessionCapabilities);
  const effectiveCapabilities = [...employeeSet].filter(
    (key) => grantSet.has(key) && sessionSet.has(key),
  );
  const detailsWithGrant: EmployeeScopeDetails = {
    ...baseDetails,
    effectiveCapabilities,
    grantCapabilitySubset: grantSubset,
    grantScope: grant.scopeJson ?? null,
    sessionCapabilities: [...sessionSet],
    sessionResourceScope: input.sessionResourceScope ?? null,
  };

  const capabilityKey = request.capabilityKey;
  if (!capabilityKey || !employeeSet.has(capabilityKey)) {
    return deny(
      "NOT_IN_EMPLOYEE",
      { ...detailsWithGrant },
      effectiveCapabilities,
    );
  }
  if (!grantSet.has(capabilityKey)) {
    return deny("NOT_IN_GRANT", { ...detailsWithGrant }, effectiveCapabilities);
  }
  if (!sessionSet.has(capabilityKey)) {
    return deny(
      "NOT_IN_SESSION",
      { ...detailsWithGrant },
      effectiveCapabilities,
    );
  }

  // 6. 四层策略：复用 ADR-040 aggregateDecisions（any-deny / 空集 ask）。
  const policyDecision = aggregateDecisions([
    policyLayers.managed,
    policyLayers.employee,
    policyLayers.grant,
    policyLayers.session,
  ]);
  const detailsWithPolicy: EmployeeScopeDetails = {
    ...detailsWithGrant,
    policyDecision,
  };
  if (policyDecision === "deny") {
    return deny(
      policyDenyReason(policyLayers),
      { ...detailsWithPolicy },
      effectiveCapabilities,
    );
  }

  // 7. 资源区间：先 G 的 scopeJson，再 S 的会话区间（fail-closed）。
  const parsedScope = parseResourceScope(request.resourceScope);
  if (parsedScope.kind === "invalid") {
    return deny(
      "SCOPE_OUT_OF_GRANT_RANGE",
      {
        ...detailsWithPolicy,
        reasonDetail: "UNKNOWN_RESOURCE_SCOPE",
      },
      effectiveCapabilities,
    );
  }
  if (!isWithinGrantScope(grant.scopeJson, parsedScope)) {
    return deny(
      "SCOPE_OUT_OF_GRANT_RANGE",
      { ...detailsWithPolicy },
      effectiveCapabilities,
    );
  }
  if (!isWithinSessionScope(input.sessionResourceScope, parsedScope)) {
    return deny(
      "SCOPE_OUT_OF_SESSION_RANGE",
      { ...detailsWithPolicy },
      effectiveCapabilities,
    );
  }

  // 8. 节点归属：nodeId 有值则 node 必须存在；personal 节点 principal 必须是 owner。
  if (identity.nodeId) {
    const node = input.node ?? null;
    if (!node) {
      return deny(
        "NODE_OWNER_MISMATCH",
        {
          ...detailsWithPolicy,
          reasonDetail: "NODE_NOT_FOUND",
        },
        effectiveCapabilities,
      );
    }
    if (node.capabilityProfile === "personal") {
      if (
        input.principalUserId === undefined ||
        input.principalUserId === null ||
        node.ownerUserId === undefined ||
        node.ownerUserId === null ||
        Number(node.ownerUserId) !== Number(input.principalUserId)
      ) {
        return deny(
          "NODE_OWNER_MISMATCH",
          {
            ...detailsWithPolicy,
            nodeCapabilityProfile: node.capabilityProfile,
            nodeOwnerUserId: node.ownerUserId ?? null,
          },
          effectiveCapabilities,
        );
      }
    } else if (node.capabilityProfile !== "shared") {
      return deny(
        "NODE_OWNER_MISMATCH",
        {
          ...detailsWithPolicy,
          nodeCapabilityProfile: node.capabilityProfile,
          reasonDetail: "NODE_PROFILE_UNKNOWN",
        },
        effectiveCapabilities,
      );
    }
    detailsWithPolicy.nodeCapabilityProfile = node.capabilityProfile;
    detailsWithPolicy.nodeOwnerUserId = node.ownerUserId ?? null;
  }

  // 9. 策略 ask（敏感档二次确认）在能力/资源/节点全通过后返回。
  if (policyDecision === "ask") {
    return {
      decision: "ask",
      reasonCode: "ASK_PENDING_APPROVAL",
      effectiveCapabilities,
      details: { ...detailsWithPolicy },
    };
  }

  return {
    decision: "allow",
    reasonCode: null,
    effectiveCapabilities,
    details: { ...detailsWithPolicy },
  };
}
