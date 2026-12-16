import {
  isApiKeyUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";

/**
 * P4-E · 机器面上报 `wait_event` 事件的**纯决策层**。
 *
 * ## 为什么需要机器面（产品缺口）
 *
 * 闸门 HTTP 面原本只认 JWT + ADMIN，于是真实场景里由 CI 流水线 / 外部系统送达的
 * 事件根本没有可用的凭据：上报端 401/403，节点只能等到 `sla_at` 过期被
 * `sweepSlaBreaches` 升级成 `escalated` 再由人接手。这是「机器事实必须有人
 * 按一下」的产品级缺口。
 *
 * ## 复用面（**不新造第二套令牌体系**）
 *
 * 机器凭据直接复用仓库既有的 **API Key**（`acf_…`，表 `api_keys`，
 * `Authorization: Bearer` 分流见 `common/guards/jwt-auth.guard.ts` 的
 * `API_KEY_PREFIX` 分支）：
 *   · 认证/过期/吊销/审计/bearer 解析全部是既有 `ApiKeyAuth`（`API_KEY_AUTH_FACADE`）；
 *   · scope 矩阵也是既有的 `api-key-scope.util.ts`：本端点是 POST 写面，只有
 *     `manage` 档能过（readonly / trigger 一律 403），因此**不需要**新的 scope 词、
 *     不需要加迁移、也没有第二套凭据；
 *   · 租户锚点用既有的 `orchestration_node_run.owner_user_id`（不是新列）：
 *     key 属主 `userId` 必须等于节点属主。跨租户/跨 run ⇒ 403 零写入。
 *
 * ## 边界（机器面**只**能上报事件）
 *
 * `human_approval` 的 allow/deny 仍然只走人工 JWT 面（红档还要求 ADMIN）：机器
 * 凭据在 `orchestration-node-gates/:nodeRunId/approval` 上会被 RolesGuard 以
 * 「ApiKeyUser 没有 role」拒掉。机器面路由也不暴露任何处置入口——「谁能放行一次
 * 人工审批」不能由流水线决定。
 *
 * 本文件只做纯判定（无 IO、无时钟），便于单测逐格钉死；取数/抛错留在
 * `GateMachineReportGuard` 与 `WaitEventTransportAdapter`。
 */

/** 机器上报入口（route-authz-matrix 的 `declared-token` 形态：@Public + token 声明）。 */
export const GATE_MACHINE_REPORT_PATH = "machine/:nodeRunId/event";

/** 拒绝原因（进 `AppError` 的 details，便于审计与测试断言）。 */
export const GATE_REPORT_DENY = {
  /** 节点没有属主（org 级 run）⇒ 机器凭据没有可对齐的租户，fail-closed。 */
  ownerMissing: "node_owner_missing",
  /** key 属主 ≠ 节点属主。 */
  notOwner: "machine_credential_not_node_owner",
} as const;

/** 归一后的机器上报主体（来源 `req.user` 的 ApiKeyUser）。 */
export interface GateMachineReporter {
  readonly kind: "machine";
  /** `api_keys.id`——审计/留痕用。 */
  readonly apiKeyId: number;
  /** key 属主 `userId`——租户/项目归属判定的主体。 */
  readonly userId: number;
  /** key 展示前缀（`acf_` + 4 hex），写进节点 result 的来源标识。 */
  readonly keyPrefix: string;
  /** 认证层已强制的 scope 档（本端点只放行 `manage`）。 */
  readonly scope: string;
}

/** 本端点要求的 scope 档（写面 ⇒ manage；见 api-key-scope.util.ts）。 */
export const GATE_MACHINE_REQUIRED_SCOPE = "manage";

/**
 * `req.user` → 机器上报主体。
 *
 * API-Key 主体的 id 归一在此收口（与 `task-log-read-scope.util.ts` 的
 * `resolveTaskLogReadActor` 同一教训：`ApiKeyUser` 只有 `userId` 没有 `id`，
 * 任何直接读 `user.id` 的判定都会把它当成「无主体」而旁路掉）。
 */
export function gateMachineReporterOf(
  user: RequestUser | null | undefined,
): GateMachineReporter | null {
  if (!isApiKeyUser(user)) return null;
  const userId = Number(user.userId);
  const apiKeyId = Number(user.apiKeyId);
  if (!Number.isFinite(userId) || !Number.isFinite(apiKeyId)) return null;
  return {
    kind: "machine",
    apiKeyId,
    userId,
    keyPrefix: typeof user.keyPrefix === "string" ? user.keyPrefix : "",
    scope: typeof user.scope === "string" ? user.scope : "",
  };
}

/**
 * 跨租户判定：机器凭据只能上报**自己属主**的节点。
 *
 * - 节点无属主（`owner_user_id IS NULL`，org 级 run）：机器凭据没有可对齐的
 *   租户 ⇒ 拒绝（fail-closed，方向保守：宁可让 ADMIN 人肉上报，也不让任意
 *   manage key 改写别人的运行事实）。
 * - 属主不一致 ⇒ 拒绝。
 * - 一致 ⇒ 放行。
 */
export function canMachineReportNode(
  reporter: GateMachineReporter,
  nodeOwnerUserId: number | null | undefined,
): { allowed: boolean; reason?: string } {
  const owner =
    nodeOwnerUserId === null || nodeOwnerUserId === undefined
      ? null
      : Number(nodeOwnerUserId);
  if (owner === null || !Number.isFinite(owner)) {
    return { allowed: false, reason: GATE_REPORT_DENY.ownerMissing };
  }
  if (reporter.userId !== owner) {
    return { allowed: false, reason: GATE_REPORT_DENY.notOwner };
  }
  return { allowed: true };
}

/**
 * 来源标识（写进 `node_run.result.reportedBy` / 等待检查点 `cursor.reportedBy`）。
 *
 * 形如 `api-key:acf_1a2b#12`：前缀可被人肉认领，id 可反查 `api_keys` 行。
 * 人工 JWT 面不传 reporter ⇒ `null`（既有路径的 result 形状逐字节不变）。
 */
export function gateReportedBy(
  reporter: GateMachineReporter | null | undefined,
): string | null {
  if (!reporter) return null;
  return `api-key:${reporter.keyPrefix}#${reporter.apiKeyId}`;
}
