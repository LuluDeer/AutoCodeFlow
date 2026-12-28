import type { DataSource } from "typeorm";
import type { AgentApprovalDecisionValue } from "./entities/agent-approval-decision.entity";
import type { CosignDecisionDto } from "./dto/approval-cosign.dto";

/** `agent_approval_decisions` 原始行（列名与迁移 327 逐字一致）。 */
export interface CosignDecisionRow {
  id: string;
  approvalKey: string;
  userId: number;
  username: string;
  decision: AgentApprovalDecisionValue;
  note: string | null;
  createdAt: Date | string;
}

/** TypeORM/PG 对带 RETURNING 的语句可能返回行数组或 `[rows, rowCount]` 二元组。 */
export function returningRows<T>(raw: unknown): T[] {
  if (!Array.isArray(raw)) return [];
  if (raw.length === 2 && Array.isArray(raw[0]) && typeof raw[1] === "number") {
    return raw[0] as T[];
  }
  return raw as T[];
}

/** 按时间升序读取一张审批单的全部决策轨迹。 */
export async function readCosignDecisions(
  dataSource: DataSource,
  approvalKey: string,
): Promise<CosignDecisionRow[]> {
  const rows = await dataSource.query(
    `SELECT "id", "approvalKey", "userId", "username", "decision", "note", "createdAt"
       FROM "agent_approval_decisions"
      WHERE "approvalKey" = $1
      ORDER BY "createdAt" ASC, "id" ASC`,
    [approvalKey],
  );
  return returningRows<CosignDecisionRow>(rows).map((row) => ({
    ...row,
    userId: Number(row.userId),
  }));
}

/** 幂等写入一票；`UNIQUE ("approvalKey", "userId")` 兜住并发重投。 */
export async function insertCosignDecision(
  dataSource: DataSource,
  input: {
    approvalKey: string;
    userId: number;
    username: string;
    decision: AgentApprovalDecisionValue;
    note?: string | null;
  },
): Promise<void> {
  const note =
    typeof input.note === "string" && input.note.trim() !== ""
      ? input.note.trim().slice(0, 1000)
      : null;
  await dataSource.query(
    `INSERT INTO "agent_approval_decisions"
       ("approvalKey", "userId", "username", "decision", "note")
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT ("approvalKey", "userId") DO NOTHING`,
    [input.approvalKey, input.userId, input.username, input.decision, note],
  );
}

/** 条件写会签状态（CAS：必须命中旧状态且审批单仍 pending）。 */
export async function transitionCosignStatus(
  dataSource: DataSource,
  approvalKey: string,
  fromStatus: string,
  toStatus: string,
): Promise<boolean> {
  const rows = await dataSource.query(
    `UPDATE "agent_approvals"
        SET "cosignStatus" = $1
      WHERE "approvalKey" = $2
        AND "cosignStatus" = $3
        AND "status" = 'pending'
      RETURNING "approvalKey"`,
    [toStatus, approvalKey, fromStatus],
  );
  return returningRows<{ approvalKey: string }>(rows).length > 0;
}

/** 轨迹行 → 响应 DTO。 */
export function toCosignDecisionDto(row: CosignDecisionRow): CosignDecisionDto {
  return {
    id: row.id,
    approvalKey: row.approvalKey,
    userId: row.userId,
    username: row.username,
    decision: row.decision,
    note: row.note ?? null,
    createdAt:
      row.createdAt instanceof Date
        ? row.createdAt.toISOString()
        : String(row.createdAt),
  };
}
