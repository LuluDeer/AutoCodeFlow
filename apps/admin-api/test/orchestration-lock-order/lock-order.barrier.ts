/**
 * 确定性屏障与锁等待观测。
 *
 * 测试侧持排他 `pg_advisory_lock(k1,k2)`，各子进程在**独立连接**上请求共享锁而
 * 阻塞；轮询 `pg_locks` 确认全部 N 个请求都已进入等待队列后再释放排他锁，
 * 多个进程因此同一时刻进入临界区（起跑时间差实测 0–1ms）。
 *
 * 这是「多进程真交错」与 `Promise.all` 的关键差别：后者在同一个进程/连接池里
 * 排队，拿不到 PG 级并行的事务，也就观测不到 40P01。
 */
import { randomInt } from "node:crypto";

import { getDataSource, one, waitUntil } from "./lock-order.helper";
import type {
  LockOrderWorker,
  WorkerCommand,
  WorkerResult,
} from "./lock-order.worker-pool";

export function randomBarrierKey(): [number, number] {
  return [randomInt(1, 2_000_000_000), randomInt(1, 2_000_000_000)];
}

async function advisoryWaiterCount(key: [number, number]): Promise<number> {
  const row = await one<{ n: number }>(
    `SELECT count(*)::int AS "n"
       FROM pg_locks
      WHERE locktype = 'advisory'
        AND classid::bigint = $1::bigint
        AND objid::bigint = $2::bigint
        AND NOT granted`,
    key,
  );
  return Number(row?.n ?? 0);
}

/** 屏障两侧起跑时刻的最大差值（ms），用于证明"真的同时进临界区"。 */
export function startSkewMs(results: WorkerResult[]): number {
  const stamps = results
    .map((r) => r.barrierGoAt)
    .filter((v): v is number => typeof v === "number");
  if (stamps.length < 2) return 0;
  return Math.max(...stamps) - Math.min(...stamps);
}

/**
 * 确定性屏障：释放排他 advisory lock，让全部子进程同一时刻起跑，等全部返回。
 */
export async function runAdvisoryBarrier(
  workers: LockOrderWorker[],
  build: (worker: LockOrderWorker, index: number) => Omit<WorkerCommand, "id">,
  opts: { timeoutMs?: number; key?: [number, number] } = {},
): Promise<{ results: WorkerResult[]; key: [number, number] }> {
  const key = opts.key ?? randomBarrierKey();
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const locker = getDataSource().createQueryRunner();
  await locker.connect();
  let locked = false;
  try {
    await locker.query("SELECT pg_advisory_lock($1::int, $2::int)", key);
    locked = true;
    const promises = workers.map((worker, index) =>
      worker.send({ ...build(worker, index), barrierKey: key }, timeoutMs),
    );
    await waitUntil(
      async () => (await advisoryWaiterCount(key)) >= workers.length,
      `advisory barrier waiters=${workers.length} key=${key.join(",")}`,
      timeoutMs,
    );
    await locker.query("SELECT pg_advisory_unlock($1::int, $2::int)", key);
    locked = false;
    const results = await Promise.all(promises);
    return { results, key };
  } finally {
    if (locked) {
      await locker
        .query("SELECT pg_advisory_unlock($1::int, $2::int)", key)
        .catch(() => undefined);
    }
    await locker.release();
  }
}

export interface ObservationTally {
  total: number;
  ok: number;
  /** 40P01（PG 死锁检测）。 */
  deadlocks: string[];
  /** 23505（唯一约束冲突逃逸）。 */
  uniqueViolations: string[];
  /** AppError（预期内的 4xx 收敛）。 */
  appErrors: string[];
  /** 其它非预期错误（原始 message）。 */
  unexpected: string[];
}

export function tally(results: WorkerResult[]): ObservationTally {
  const out: ObservationTally = {
    total: results.length,
    ok: 0,
    deadlocks: [],
    uniqueViolations: [],
    appErrors: [],
    unexpected: [],
  };
  for (const result of results) {
    if (result.ok) {
      out.ok += 1;
      continue;
    }
    const error = result.error ?? { message: "unknown" };
    const pgCode = error.pgCode ?? null;
    if (pgCode === "40P01") {
      out.deadlocks.push(
        `pid=${result.pid} ${error.message}${error.pgDetail ? ` | ${error.pgDetail}` : ""}`,
      );
      continue;
    }
    if (pgCode === "23505") {
      out.uniqueViolations.push(
        `pid=${result.pid} constraint=${error.pgConstraint ?? "?"} ${error.message}`,
      );
      continue;
    }
    if (error.errorCode) {
      out.appErrors.push(`pid=${result.pid} ${error.errorCode}`);
      continue;
    }
    out.unexpected.push(
      `pid=${result.pid} pgCode=${pgCode ?? "-"} ${error.message}`,
    );
  }
  return out;
}
