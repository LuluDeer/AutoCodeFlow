import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import type { Repository } from "typeorm";

import { EmployeeDelegation } from "./entities/employee-delegation.entity";

/**
 * W59 圆桌决议行动项 → 委派单的增量契约（净室实现）。
 *
 * 独立成文件是为了让既有 `EmployeeDelegationService` 保持状态机单一事实源，
 * 不因圆桌闭环扩张既有服务体积：这里只声明可选交接上下文与幂等来源键，
 * 由 `propose` 在 INSERT 时一次性落库（唯一索引仲裁并发）。
 */

/** 圆桌决议行动项来源（仅「转为委派」写入，可空）。 */
export interface DelegationRoundtableLink {
  projectId: string | null;
  roomId: string;
  turnId: string | null;
  actionItemId: string;
}

/**
 * `propose` 的可选交接上下文（既有调用方不传则行为与旧版逐字一致）。
 * 圆桌决议闭环用它附带 `sourceSessionId` / 交付物引用 / 结构化上下文 / 圆桌来源。
 */
export interface ProposeDelegationOptions {
  sourceSessionId?: string | null;
  deliverableIds?: string[];
  structuredContext?: Record<string, unknown>;
  roundtable?: DelegationRoundtableLink;
}

/** 圆桌行动项 → 委派单的只读链接投影（圆桌详情 / 纪要读面回填徽标）。 */
export interface RoundtableActionItemDelegationLink {
  actionItemId: string;
  delegationId: string;
  status: EmployeeDelegation["status"];
  projectId: string | null;
  turnId: string | null;
}

function normalizeOptionalId(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

export function normalizeRoundtableLink(
  raw: DelegationRoundtableLink | null | undefined,
): DelegationRoundtableLink | null {
  if (!raw) return null;
  const roomId = normalizeOptionalId(raw.roomId);
  const actionItemId = normalizeOptionalId(raw.actionItemId);
  if (!roomId || !actionItemId || actionItemId.length > 64) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail:
        "圆桌委派来源缺少 roomId/actionItemId，或 actionItemId 超过 64 字符",
    });
  }
  return {
    roomId,
    actionItemId,
    projectId: normalizeOptionalId(raw.projectId),
    turnId: normalizeOptionalId(raw.turnId),
  };
}

/** 生成 `propose` INSERT 的可选交接列；普通委派全为 null。 */
export function buildProposeContextColumns(
  options: ProposeDelegationOptions | undefined,
  roundtable: DelegationRoundtableLink | null,
): Partial<EmployeeDelegation> {
  return {
    sourceSessionId: options?.sourceSessionId ?? null,
    deliverableIds: options?.deliverableIds ?? null,
    structuredContext: options?.structuredContext ?? null,
    roundtableProjectId: roundtable?.projectId ?? null,
    roundtableRoomId: roundtable?.roomId ?? null,
    roundtableTurnId: roundtable?.turnId ?? null,
    roundtableActionItemId: roundtable?.actionItemId ?? null,
  };
}

export async function findRoundtableActionItemDelegation(
  repo: Repository<EmployeeDelegation>,
  roundtable: DelegationRoundtableLink,
): Promise<EmployeeDelegation | null> {
  return repo.findOne({
    where: {
      roundtableRoomId: roundtable.roomId,
      roundtableActionItemId: roundtable.actionItemId,
    },
  });
}

export function assertRoundtableProjectMatches(
  existing: EmployeeDelegation,
  projectId: string | null,
): void {
  if ((existing.roundtableProjectId ?? null) !== projectId) {
    throw new AppError(ErrorCode.VALIDATION_FAILED, {
      detail: "圆桌行动项委派已绑定到其他项目，拒绝跨项目复用既有委派单",
    });
  }
}

export function toRoundtableActionItemDelegationLink(
  row: EmployeeDelegation,
): RoundtableActionItemDelegationLink | null {
  const actionItemId = normalizeOptionalId(row.roundtableActionItemId);
  if (!actionItemId) return null;
  return {
    actionItemId,
    delegationId: row.id,
    status: row.status,
    projectId: row.roundtableProjectId ?? null,
    turnId: row.roundtableTurnId ?? null,
  };
}
