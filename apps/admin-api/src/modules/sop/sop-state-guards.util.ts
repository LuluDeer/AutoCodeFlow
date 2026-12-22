import { In, type Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { Sop } from "./entities/sop.entity";
import { SopAssignment } from "./entities/sop-assignment.entity";

const OPEN_CLARIFICATION_STATUSES = ["assigned", "in_progress", "blocked"];
const TERMINAL_ASSIGNMENT_STATUSES = ["completed", "failed", "cancelled"];

/** R37-A2：归档是治理动作，唯一官方复活路径是 restore()（含 sop.restore 审计）。 */
export function assertSopPublishable(sop: Sop): void {
  if (sop.status === "deprecated") {
    throw new AppError(ErrorCode.SOP_ALREADY_DEPRECATED, { slug: sop.slug });
  }
}

/**
 * R37-A1：只允许 published（且已有版本指针）的 SOP 派新单。
 * deprecated → 409 SOP_ALREADY_DEPRECATED；其余非 published → 400 SOP_NOT_PUBLISHED。
 */
export function assertSopAssignable(sop: Sop): void {
  if (sop.status === "deprecated") {
    throw new AppError(ErrorCode.SOP_ALREADY_DEPRECATED, { slug: sop.slug });
  }
  if (sop.status !== "published" || !sop.currentVersion) {
    throw new AppError(ErrorCode.SOP_NOT_PUBLISHED, {
      slug: sop.slug,
      status: sop.status,
    });
  }
}

/**
 * R37-A2：CAS affected=0 的真实冲突分类——并发归档胜出 → 409，行被删除 → 404。
 * 不再一律报 404，也不让调用方以为发布成功。
 */
export async function throwPublishConflict(
  sops: Repository<Sop>,
  sopId: string,
  slug: string,
): Promise<never> {
  const latest = await sops.findOne({ where: { id: sopId } });
  if (latest?.status === "deprecated") {
    throw new AppError(ErrorCode.SOP_ALREADY_DEPRECATED, { slug });
  }
  throw new AppError(ErrorCode.SOP_NOT_FOUND, { id: sopId });
}

/**
 * R37-A3：maxRounds 触顶分支的**先 CAS 后写澄清**闸门。
 *
 * 条件 UPDATE 命中 0 行意味着并发终态（completed/failed/cancelled）已胜出：
 * 此时让位（400/409），调用方不得落 `escalated_to_human` 澄清行、不得发
 * 升级通知/审计、不得回 escalated:true。命中 1 行才由调用方写澄清与通知。
 */
export async function claimMaxRoundsEscalation(
  assignments: Repository<SopAssignment>,
  assignment: SopAssignment,
  snapshot: SopAssignment,
  targetAgentSessionId?: string | null,
): Promise<void> {
  const claim = await assignments.update(
    { id: assignment.id, status: In(OPEN_CLARIFICATION_STATUSES) },
    {
      status: "blocked",
      targetAgentSessionId:
        targetAgentSessionId ?? snapshot.targetAgentSessionId,
    },
  );
  if (claim.affected === 1) return;
  const fresh = await assignments.findOne({ where: { id: assignment.id } });
  if (fresh && TERMINAL_ASSIGNMENT_STATUSES.includes(fresh.status)) {
    throw new AppError(ErrorCode.SOP_ASSIGNMENT_TERMINAL_CLARIFICATION, {
      status: fresh.status,
    });
  }
  throw new AppError(ErrorCode.SOP_CLARIFICATION_ROUND_CONFLICT);
}
