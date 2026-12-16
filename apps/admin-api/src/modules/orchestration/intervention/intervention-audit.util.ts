import type { AuditLogPayload } from "../../audit/audit.service";
import { recordRuntime } from "../../metrics/runtime-metrics-entry";
import type { RuntimeCounterName } from "../../metrics/runtime-metrics";
import type { InterventionActor } from "./dto/intervention.dto";

/**
 * S3-2（OBS-03 / OBS-07）：干预动作与升级处置的审计 / 指标口径。
 *
 * 两类事件各自落一条 `audit_logs`：
 *   · `orchestration.intervention`            —— 六类干预动作（pause / resume /
 *     cancel / retry / reassign / takeover），节点级与 run 级共用；
 *   · `orchestration.escalation_disposition`  —— 升级处置（takeover / cancel /
 *     resume，escalated 节点走独立处置路径）。
 *
 * `detail` 只放事实：动作两端状态、actor、归属员工、幂等键、干预行 id；不放正文
 * （澄清问题 / 答复 / 交付结果 / 密钥）。actor 以 `detail.actor` 留痕——机器面 /
 * 无 JWT 主体时 `userId` 仍记干预行上的 `actor_user_id`。
 */

/** 审计 action 码（与 audit.md「谁在写审计」表格同源，勿改形状）。 */
export const ORCH_INTERVENTION_AUDIT_ACTION = "orchestration.intervention";
export const ORCH_ESCALATION_DISPOSITION_AUDIT_ACTION =
  "orchestration.escalation_disposition";

/**
 * 指标名。
 *
 * 注册侧（`runtime-metrics.ts` 的 `RuntimeCounterName` 联合 + `RUNTIME_COUNTERS`，
 * labelNames `["action"]`）由 S3-1 切片落地；本文件只按既有 `recordRuntime` API
 * 调用。在 S3-1 注册完成前，`recordRuntime` 按既有契约静默忽略未知名（见其源码
 * 注释），调用点不受影响。
 */
export const INTERVENTION_METRIC_NAME =
  "autoflow_orchestration_intervention_total";
export const ESCALATION_DISPOSITION_METRIC_NAME =
  "autoflow_orchestration_escalation_disposition_total";

/** 审计写入窄面：解耦干预层与 `AuditService` 具体类，`@Optional` 缺席时为 null。 */
export interface InterventionAuditSink {
  log(payload: AuditLogPayload): Promise<void>;
}

/** 落审计行所需的事实（由 InterventionSupport 两处唯一写入点汇总）。 */
export interface InterventionAuditFacts {
  scope: "node" | "run";
  /** 具体动作：pause / resume / cancel / retry / reassign / takeover。 */
  action: string;
  runId: string;
  nodeRunId: string | null;
  beforeState: string;
  afterState: string;
  reason: string;
  actor: InterventionActor;
  fromEmployeeId: string | null;
  toEmployeeId: string | null;
  interventionId: string;
  idempotencyKey: string;
  /** 是否为升级处置路径（escalated 节点的独立处置）。 */
  disposition: boolean;
  extra: Record<string, unknown>;
}

/** 组装一条干预 / 处置审计行；`before / after / actor` 全部来自已校验事实。 */
export function buildInterventionAuditPayload(
  facts: InterventionAuditFacts,
): AuditLogPayload {
  const { actor, extra } = facts;
  return {
    action: facts.disposition
      ? ORCH_ESCALATION_DISPOSITION_AUDIT_ACTION
      : ORCH_INTERVENTION_AUDIT_ACTION,
    resource:
      facts.scope === "node" ? "orchestration_node_run" : "orchestration_run",
    resourceId: facts.nodeRunId ?? facts.runId,
    userId: actor.userId,
    username: actor.username,
    result: "success",
    detail: {
      action: facts.action,
      scope: facts.scope,
      runId: facts.runId,
      before: facts.beforeState,
      after: facts.afterState,
      reason: facts.reason,
      actor: {
        userId: actor.userId,
        role: actor.role,
        employeeId: actor.employeeId ?? null,
        username: actor.username ?? null,
      },
      fromEmployeeId: facts.fromEmployeeId,
      toEmployeeId: facts.toEmployeeId,
      interventionId: facts.interventionId,
      idempotencyKey: facts.idempotencyKey,
      ...(facts.disposition ? { disposition: facts.action } : {}),
      ...extra,
    },
  };
}

/**
 * 埋干预计数：所有干预路径计入 `intervention_total{action}`；升级处置路径再
 * 叠加 `escalation_disposition_total{action}`。纯内存自增，不抛错。
 *
 * 类型断言：S3-1 注册后这两个名字即进入 `RuntimeCounterName` 联合；此前用
 * `as unknown as` 绕过闭联合类型校验，运行时由 `recordRuntime` 的未知名兜底。
 */
export function recordInterventionMetrics(
  action: string,
  disposition: boolean,
): void {
  recordRuntime(INTERVENTION_METRIC_NAME as unknown as RuntimeCounterName, {
    action,
  });
  if (disposition) {
    recordRuntime(
      ESCALATION_DISPOSITION_METRIC_NAME as unknown as RuntimeCounterName,
      { action },
    );
  }
}
