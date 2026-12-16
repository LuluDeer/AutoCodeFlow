/**
 * 多进程并发压测共用的断言/取值小工具（从 e2e spec 抽出，避免单文件体量失控）。
 *
 * 这里只放「同一断言在多处复用」的纯逻辑：子进程返回形状归一、RU 单位换算、
 * `reserved` 读数、租约 DELETE 审计读数、进程证据（PID / 屏障同时刻）。
 * 场景断言仍留在各自的 `*.e2e-spec.ts`，保证从 spec 能读懂每个场景断的是什么。
 */
import type { WorkerResult } from "./sweep-concurrency.worker-pool";
import { one, query, scalarCount } from "./sweep-concurrency.helper";

export function ruUnits(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    throw new Error(`invalid RU value: ${JSON.stringify(value)}`);
  }
  return Math.round(num * 10_000);
}

function expectOk(res: WorkerResult, label: string): any {
  if (!res.ok) {
    throw new Error(
      `${label} worker pid=${res.pid} 失败: ${JSON.stringify(res.error)}`,
    );
  }
  return res.result;
}

/** 兼容「子进程直调 service」与「子进程走真 HTTP 端点」两种返回形态。 */
export function extractSweepBody(res: WorkerResult, label: string): any {
  const raw = expectOk(res, label);
  const body =
    raw && typeof raw === "object" && "status" in raw && "body" in raw
      ? raw
      : null;
  if (body) {
    expect({ label, status: body.status }).toEqual({ label, status: 200 });
  }
  const payload = body ? body.body : raw;
  expect(payload).toMatchObject({
    scannedAllocations: expect.any(Number),
    scannedLeases: expect.any(Number),
    reclaimedAllocations: expect.any(Array),
    reclaimedLeases: expect.any(Array),
    releasedRu: expect.any(Array),
    failed: expect.any(Number),
  });
  return payload;
}

export function extractCancelBody(res: WorkerResult, label: string): any {
  const raw = expectOk(res, label);
  if (raw && typeof raw === "object" && "status" in raw && "body" in raw) {
    expect({ label, status: raw.status }).toEqual({ label, status: 200 });
    return raw.body;
  }
  return raw;
}

export async function reservedOf(allocationId: string): Promise<string> {
  const row = await one<{ reserved: string }>(
    `SELECT "reserved"::text AS "reserved" FROM "budget_allocation" WHERE "id" = $1::uuid`,
    [allocationId],
  );
  return row.reserved;
}

export async function leaseDeleteCounts(
  leaseIds: string[],
): Promise<Record<string, number>> {
  const rows = await query<{ lease_id: string; n: number }>(
    `SELECT "lease_id", count(*)::int AS "n"
       FROM "test_lease_delete_log"
      WHERE "lease_id" = ANY($1::uuid[])
      GROUP BY "lease_id"`,
    [leaseIds],
  );
  const counts: Record<string, number> = {};
  for (const id of leaseIds) counts[id] = 0;
  for (const row of rows) counts[row.lease_id] = Number(row.n);
  return counts;
}

/** 租约行必须被真正 DELETE 恰好一次（并发 release 的幂等返回不算第二次删除）。 */
export async function assertLeasesDeletedExactlyOnce(
  leaseIds: string[],
): Promise<void> {
  const counts = await leaseDeleteCounts(leaseIds);
  for (const id of leaseIds) {
    expect({ leaseId: id, deletes: counts[id] }).toEqual({
      leaseId: id,
      deletes: 1,
    });
  }
  const remaining = await scalarCount(
    `SELECT count(*)::int AS "n" FROM "resource_lease" WHERE "id" = ANY($1::uuid[])`,
    [leaseIds],
  );
  expect(remaining).toBe(0);
}

/** 必须是多个真实 OS 进程（互不相同、且都不是当前 jest 进程）。 */
export function assertDistinctProcesses(
  results: WorkerResult[],
  expectedCount: number,
): number[] {
  const pids = results.map((res) => res.pid);
  expect(new Set(pids).size).toBe(expectedCount);
  expect(pids).not.toContain(process.pid);
  for (const pid of pids) {
    expect(Number.isInteger(pid)).toBe(true);
    expect(pid).toBeGreaterThan(0);
  }
  return pids;
}

/** 经 advisory 屏障同时放行的证据：PID 互异 + 起跑时间差 < 2s。 */
export function assertProcessEvidence(
  results: WorkerResult[],
  expectedCount: number,
) {
  const pids = assertDistinctProcesses(results, expectedCount);
  const goTimes = results
    .map((res) => res.barrierGoAt)
    .filter((value): value is number => typeof value === "number");
  expect(goTimes).toHaveLength(expectedCount);
  const spreadMs = Math.max(...goTimes) - Math.min(...goTimes);
  expect(spreadMs).toBeLessThan(2_000);
  return { pids, spreadMs };
}

/** 按 allocation 汇总各进程「成功释放」的 RU（单位 1e-4），用于「只释放一次」判据。 */
export function collectReleases(bodies: any[]): Map<string, number[]> {
  const released = new Map<string, number[]>();
  for (const body of bodies) {
    expect(body.reclaimedAllocations.length).toBe(body.releasedRu.length);
    for (let i = 0; i < body.reclaimedAllocations.length; i += 1) {
      const id = body.reclaimedAllocations[i] as string;
      const list = released.get(id) ?? [];
      list.push(ruUnits(body.releasedRu[i]));
      released.set(id, list);
    }
  }
  return released;
}

/** 某 allocation 恰好被释放一次，且金额等于 seed 的原 reserved。 */
export function assertSingleRelease(
  released: Map<string, number[]>,
  allocationId: string,
  expectedRu: string,
): void {
  expect({
    allocationId,
    releases: released.get(allocationId),
  }).toEqual({
    allocationId,
    releases: [ruUnits(expectedRu)],
  });
}

export function sumReleasedUnits(bodies: any[]): number {
  return bodies
    .flatMap((body) => body.releasedRu as string[])
    .reduce((sum, value) => sum + ruUnits(value), 0);
}

export function sumRu(values: string[]): number {
  return values.reduce((sum, value) => sum + ruUnits(value), 0);
}

/** 再扫一轮的幂等判据：零扫描命中、零释放、零失败。 */
export function assertSweepNoop(body: any, zeroScanned = true): void {
  expect(body).toMatchObject({
    ...(zeroScanned ? { scannedAllocations: 0, scannedLeases: 0 } : {}),
    reclaimedAllocations: [],
    reclaimedLeases: [],
    releasedRu: [],
    failed: 0,
  });
}
