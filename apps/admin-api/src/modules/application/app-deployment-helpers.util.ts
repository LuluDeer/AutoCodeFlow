import { Logger } from "@nestjs/common";
import { Repository } from "typeorm";
import {
  AppDeployment,
  DeploymentStatus,
} from "./entities/app-deployment.entity";
import { Application } from "./entities/application.entity";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  DOMAIN_EVENTS,
  DeploymentCompletedEventPayload,
} from "../../common/events/domain-events";
import { DomainEventBus } from "../../common/services/domain-event-bus.service";

/** R88-B3: 读面掩码只需要 ApplicationService 的这两个方法（最小接口）。 */
export interface DeploymentMaskSource {
  maskEnvForRead(
    env: Record<string, string> | null | undefined,
  ): Record<string, string> | null | undefined;
  maskReadSurface(app: Application): Application;
}

/** 读面掩码：行 env 与嵌套 application.env 都掩（同一份 raw secret 不得经兄弟路径泄漏）。 */
export function maskDeploymentForRead(
  d: AppDeployment,
  appService: DeploymentMaskSource,
): AppDeployment {
  const masked: AppDeployment = {
    ...d,
    env: (appService.maskEnvForRead(d.env) ?? d.env) as Record<
      string,
      string
    > | null,
  };
  if (masked.application) {
    masked.application = appService.maskReadSurface(masked.application);
  }
  return masked;
}

/** 审批人类型（owner/admin）落 approvalMeta：best-effort，失败仅 warn。 */
export async function stampApproverKind(
  repo: Repository<AppDeployment>,
  logger: Logger,
  deploymentId: string,
  row: AppDeployment,
  kind?: "owner" | "admin",
): Promise<void> {
  if (!kind) return;
  const approvalMeta: Record<string, any> = {
    ...(row.approvalMeta ?? {}),
    approverKind: kind,
  };
  row.approvalMeta = approvalMeta;
  try {
    // adr-026-exempt: 审批决策本身已由协作者 CAS（approvalStatus=PENDING_APPROVAL
    // 谓词）提交；这里只补 jsonb 审计标记 approverKind（非状态列），best-effort
    // 不回滚已生效决策——按 id 单键更新不会覆盖并发写入的状态列。
    await repo.update({ id: deploymentId }, { approvalMeta });
  } catch (err: unknown) {
    logger.warn(
      `Approver kind stamp failed for deployment ${deploymentId}: ` +
        (err instanceof Error ? err.message : String(err)),
    );
  }
}

/** FEAT-07: 部署终态落库后发布 deployment.completed（fail-open）。 */
export function emitDeploymentCompleted(
  deployment: AppDeployment,
  eventBus: DomainEventBus | null,
): void {
  if (!eventBus) return;
  if (deployment.status !== DeploymentStatus.RUNNING) return;
  const payload: DeploymentCompletedEventPayload = {
    deploymentId: deployment.id,
    applicationId: deployment.applicationId,
    executorAddress: deployment.executorAddress,
    status: deployment.status,
    deployedVersion: deployment.deployedVersion ?? null,
    deployedCommit: deployment.deployedCommit ?? null,
    occurredAt: new Date().toISOString(),
  };
  try {
    eventBus.emit(DOMAIN_EVENTS.DEPLOYMENT_COMPLETED, payload);
  } catch {
    /* bus contract is fail-open; second fuse */
  }
}

/** R5: 23505 唯一冲突按约束名归因（只认指定约束，别的唯一冲突不得误报）。 */
export function isUniqueViolationWithConstraint(
  err: unknown,
  constraint: string,
): boolean {
  const candidates: Array<Record<string, unknown> | unknown> = [err];
  if (err && typeof err === "object") {
    candidates.push((err as any).driverError, (err as any).cause);
  }
  for (const e of candidates) {
    if (!e || typeof e !== "object") continue;
    const anyErr = e as {
      code?: string;
      constraint?: string;
      message?: string;
    };
    if (anyErr.constraint === constraint) return true;
    if (
      anyErr.code === "23505" &&
      typeof anyErr.message === "string" &&
      anyErr.message.includes(constraint)
    ) {
      return true;
    }
  }
  return false;
}

/** 执行器地址必须是 host:port（SSRF 闸）。 */
export function validateExecutorAddress(address: string): void {
  // Must match host:port where port is numeric 1-65535
  const re = /^(\[?[a-zA-Z0-9._:-]+\]?):([0-9]{1,5})$/;
  const m = address.match(re);
  if (!m) {
    throw new AppError(ErrorCode.EXECUTOR_ADDRESS_FORMAT_INVALID, {
      address,
    });
  }
  const port = parseInt(m[2], 10);
  if (port < 1 || port > 65535) {
    throw new AppError(ErrorCode.EXECUTOR_ADDRESS_PORT_OUT_OF_RANGE, {
      port,
    });
  }
}

/** 版本快照（version 行 snapshot 列）的应用投影。 */
export function buildSnapshot(app: Application): Record<string, any> {
  return {
    id: app.id,
    name: app.name,
    description: app.description,
    version: app.version,
    runtime: app.runtime,
    status: app.status,
    gitRepo: app.gitRepo,
    gitBranch: app.gitBranch,
    gitCommit: app.gitCommit,
    packageUrl: app.packageUrl,
    manifest: app.manifest,
    env: app.env,
    entrypoint: app.entrypoint,
  };
}

/** 复用既有部署行：条件 UPDATE（version + status 双谓词）认领，失败抛并发冲突。 */
export async function claimReusableDeployment(
  repo: Repository<AppDeployment>,
  reusable: AppDeployment,
  originalStatus: DeploymentStatus,
): Promise<void> {
  const expectedVersion = reusable.version;
  const claim = await repo
    .createQueryBuilder()
    .update(AppDeployment)
    .set({
      executorAddress: reusable.executorAddress,
      runMode: reusable.runMode,
      env: reusable.env,
      startCommand: reusable.startCommand,
      status: reusable.status,
      statusMessage: reusable.statusMessage,
      triggerType: reusable.triggerType,
      operator: reusable.operator,
      pid: reusable.pid,
      approvalStatus: reusable.approvalStatus,
      approvalMeta: reusable.approvalMeta,
      rolloutState: reusable.rolloutState,
      rolloutMeta: reusable.rolloutMeta,
      rolloutBatchClaimId: reusable.rolloutBatchClaimId,
      version: () => '"version" + 1',
    })
    .where('"id" = :id', { id: reusable.id })
    .andWhere('"version" = :expected', { expected: expectedVersion })
    .andWhere('"status" = :expectedStatus', {
      expectedStatus: originalStatus,
    })
    .execute();
  if ((claim?.affected ?? 0) === 0) {
    throw new AppError(ErrorCode.APP_DEPLOYMENT_CONCURRENT_MODIFICATION, {
      deploymentId: reusable.id,
    });
  }
  reusable.version = expectedVersion + 1;
}
