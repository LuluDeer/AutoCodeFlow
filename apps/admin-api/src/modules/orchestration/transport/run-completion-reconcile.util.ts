import type { DataSource, EntityManager } from "typeorm";

import { rowsOf } from "../join/orchestration-shared.util";
import { writeGraphEndIfComplete } from "../trace-writer.util";

export interface RunCompletionCursor {
  state: string;
  createdAt: string;
  runId: string;
  through: string;
}

// 先沿 idx_orch_run_state 取一页，再查同一 run 的 graph.end。游标按整页推进，
// 需要补建后继或仍待人工的旧图不会占住队首。固定本轮时间上界，持续新增的
// created 不会挡住 running。时间用 PG 原文往返，避免截断微秒后反复读同一行。
const RUN_PAGE_SQL = `
  WITH active_run_page AS (
    SELECT "id", "trace_id", "state", "created_at"
      FROM "orchestration_run"
     WHERE "state" IN ('created', 'running')
       AND ($1::varchar IS NULL OR
            ("state", "created_at", "id") > ($1, $2::timestamptz, $3::uuid))
       AND "created_at" <= COALESCE($4::timestamptz, statement_timestamp())
     ORDER BY "state", "created_at", "id"
     LIMIT $5::int
  )
  SELECT r."id" AS "runId", r."state", r."created_at"::text AS "createdAt",
         COALESCE($4::timestamptz, statement_timestamp())::text AS "through",
         EXISTS (
           SELECT 1 FROM "orchestration_trace_span" s
            WHERE s."run_id" = r."id" AND s."trace_id" = r."trace_id" AND s."kind" = 'graph.end'
         ) AS "hasEnd"
    FROM active_run_page r ORDER BY r."state", r."created_at", r."id"
`;

async function restoreRun(
  manager: EntityManager,
  runId: string,
): Promise<void> {
  const [run] = rowsOf<{ traceId: string }>(
    await manager.query(
      `SELECT "trace_id" AS "traceId" FROM "orchestration_run"
        WHERE "id" = $1 AND "state" IN ('created', 'running')
        FOR NO KEY UPDATE SKIP LOCKED`,
      [runId],
    ),
  );
  if (!run) return;

  // 重试可能已删除旧汇总，取得 run 锁后重读。旧图也可能在首次 graph.end 后
  // 还有其它尝试结束，取较晚的实际时刻。节点终态和未建行的后继由公共写者重验。
  const [end] = rowsOf<{ finishedAt: string }>(
    await manager.query(
      `SELECT GREATEST(max(COALESCE("ended_at", "started_at")),
              (SELECT max("finished_at") FROM "orchestration_node_run" WHERE "run_id" = $1)
              )::text AS "finishedAt"
         FROM "orchestration_trace_span"
        WHERE "run_id" = $1 AND "trace_id" = $2 AND "kind" = 'graph.end'
        GROUP BY "run_id"`,
      [runId, run.traceId],
    ),
  );
  if (!end) return;
  await writeGraphEndIfComplete(manager, {
    runId,
    traceId: run.traceId,
    historicalFinishedAt: end.finishedAt,
  });
}

export async function reconcileCompletedRuns(
  db: DataSource,
  limit: number,
  cursor: RunCompletionCursor | undefined,
  warn: (message: string) => void,
): Promise<RunCompletionCursor | undefined> {
  const page = rowsOf<RunCompletionCursor & { hasEnd: boolean }>(
    await db.query(RUN_PAGE_SQL, [
      cursor?.state,
      cursor?.createdAt,
      cursor?.runId,
      cursor?.through,
      limit,
    ]),
  );
  for (const row of page) {
    if (!row.hasEnd) continue;
    try {
      await db.transaction((manager) => restoreRun(manager, row.runId));
    } catch (err: unknown) {
      warn(`Orchestration run ${row.runId} recovery skipped: ${String(err)}`);
    }
  }
  return page.length === limit ? page[page.length - 1] : undefined;
}
