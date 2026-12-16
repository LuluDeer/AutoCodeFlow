/**
 * 确定性屏障与锁等待观测。
 *
 * 两种屏障：
 *   · advisory 屏障 —— 测试侧持排他 `pg_advisory_lock(k1,k2)`，各子进程在独立连接上
 *     请求共享锁而阻塞；轮询 `pg_locks` 确认全部 N 个请求都在等待队列后释放排他锁，
 *     多个进程因此同一时刻进入临界区（起跑时间差实测 0–1ms）。
 *   · 行锁屏障 —— 测试侧 `BEGIN; SELECT ... FOR UPDATE` 锁住目标行，把子进程卡在
 *     预算/租约释放事务的 `FOR UPDATE` 上；用 `pg_locks ⋈ pg_stat_activity` 按
 *     application_name 确认等待者都到位后再放开，强制精确交错。
 */
import { randomInt } from "node:crypto";
import type { QueryRunner } from "typeorm";

import {
  RUN,
  SCHEMA,
  getDataSource,
  one,
  query,
} from "./sweep-concurrency.helper";
import type {
  SweepWorker,
  WorkerCommand,
  WorkerResult,
} from "./sweep-concurrency.worker-pool";

export function randomBarrierKey(): [number, number] {
  return [randomInt(1, 2_000_000_000), randomInt(1, 2_000_000_000)];
}

export async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitUntil<T>(
  probe: () => Promise<T | null | undefined | false>,
  label: string,
  timeoutMs = 10_000,
  intervalMs = 20,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    last = await probe();
    if (last) return last as T;
    await sleep(intervalMs);
  }
  throw new Error(`waitUntil timeout: ${label}; last=${JSON.stringify(last)}`);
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

/**
 * 确定性屏障：测试侧持排他 advisory lock，所有子进程先阻塞在共享锁请求上；
 * 轮询 pg_locks 确认全部 N 个进程都在等待后，释放排他锁让它们同一时刻起跑。
 */
export async function runAdvisoryBarrier(
  workers: SweepWorker[],
  build: (worker: SweepWorker, index: number) => Omit<WorkerCommand, "id">,
  opts: { timeoutMs?: number; key?: [number, number] } = {},
): Promise<{ results: WorkerResult[]; key: [number, number] }> {
  const key = opts.key ?? randomBarrierKey();
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const locker = getDataSource().createQueryRunner();
  await locker.connect();
  let locked = false;
  try {
    await locker.query("SELECT pg_advisory_lock($1::int, $2::int)", key);
    locked = true;
    const promises = workers.map((worker, index) =>
      worker.send({
        ...build(worker, index),
        barrierKey: key,
      }),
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
      try {
        await locker.query("SELECT pg_advisory_unlock($1::int, $2::int)", key);
      } catch (_ignored) {
        // ignore
      }
    }
    await locker.release();
  }
}

export interface HeldRowLocks {
  qr: QueryRunner;
  release: () => Promise<void>;
}

/** 测试侧持行锁事务：把子进程卡在 SELECT ... FOR UPDATE 上，待全部到位再放开。 */
export async function lockRows(
  statements: Array<{ sql: string; params?: unknown[] }>,
): Promise<HeldRowLocks> {
  const locker = getDataSource().createQueryRunner();
  await locker.connect();
  await locker.startTransaction();
  try {
    for (const statement of statements) {
      await locker.query(statement.sql, statement.params);
    }
  } catch (error) {
    try {
      await locker.rollbackTransaction();
    } finally {
      await locker.release();
    }
    throw error;
  }
  let released = false;
  return {
    qr: locker,
    release: async () => {
      if (released) return;
      released = true;
      try {
        await locker.rollbackTransaction();
      } finally {
        await locker.release();
      }
    },
  };
}

export async function waitingCounts(
  appNames: string[],
): Promise<Record<string, number>> {
  const rows = await query<{ app: string; n: number }>(
    `SELECT a.application_name AS "app", count(*)::int AS "n"
       FROM pg_locks l
       JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE NOT l.granted
        AND a.application_name = ANY($1::text[])
      GROUP BY a.application_name`,
    [appNames],
  );
  const counts: Record<string, number> = {};
  for (const name of appNames) counts[name] = 0;
  for (const row of rows) counts[row.app] = Number(row.n);
  return counts;
}

/** 轮询直到每个指定 appName 都有至少 expected 个连接阻塞在锁等待上。 */
export async function waitForWaitingWorkers(
  expectedByApp: Record<string, number>,
  timeoutMs = 15_000,
): Promise<Record<string, number>> {
  const appNames = Object.keys(expectedByApp);
  return waitUntil(
    async () => {
      const counts = await waitingCounts(appNames);
      const ok = appNames.every(
        (name) => (counts[name] ?? 0) >= (expectedByApp[name] ?? 1),
      );
      return ok ? counts : false;
    },
    `等待行锁阻塞: ${JSON.stringify(expectedByApp)}`,
    timeoutMs,
  );
}

export function evidence(label: string, facts: Record<string, unknown>): void {
  console.log(
    `[SWEEP-CONCURRENCY][${RUN}][${SCHEMA}] ${label} ${JSON.stringify(facts)}`,
  );
}
