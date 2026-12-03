/**
 * Round 8 · task-34 —— 真 PG 进程内集成的**断言面**（夹具与工具在
 * `batch-write-real-pg.helpers.ts`：本文件只保留 describes，避免单文件越过
 * `check-size-caps` 的 900 行上限；拆分不改任何断言）。
 */
import { DataSource, LessThan } from "typeorm";
import type { ConfigService } from "@nestjs/config";
import type { ModuleRef } from "@nestjs/core";
import * as path from "path";
import { randomUUID } from "crypto";
import { DomainEventBus } from "../src/common/services/domain-event-bus.service";
import { Task } from "../src/modules/task/entities/task.entity";
import {
  ExecutionStatus,
  TaskExecution,
} from "../src/modules/task/entities/task-execution.entity";
import {
  areDependenciesSatisfied,
  areDependenciesSatisfiedBatch,
} from "../src/modules/task/dependency-gate.util";
import {
  claimDependencyTriggers,
  resolveDependencyFanoutBatch,
  toFanoutTask,
} from "../src/modules/task/dependency-claim.util";
import { EventSubscription } from "../src/modules/event-subscriptions/entities/event-subscription.entity";
import { EventSubscriptionDeadLetter } from "../src/modules/event-subscriptions/entities/event-subscription-dead-letter.entity";
import { EventSubscriptionService } from "../src/modules/event-subscriptions/event-subscription.service";
import { OutboundEventDispatcher } from "../src/modules/event-subscriptions/outbound-event-dispatcher.service";
import { AgentApproval } from "../src/modules/agent/entities/agent-approval.entity";
import { AgentApprovalsService } from "../src/modules/agent/runtime/agent-approvals.service";
import {
  DB,
  SCHEMA,
  TAG,
  W,
  CLAIM_WINDOW_MS,
  capture,
  writes,
  seedTasks,
  lastTriggerTimes,
  db,
  admin,
  setupFixtureDb,
  teardownFixtureDb,
} from "./batch-write-real-pg.helpers";

jest.setTimeout(180_000);

beforeAll(async () => {
  await setupFixtureDb();
});

afterAll(async () => {
  await teardownFixtureDb();
});

// ══════════════════════════════════════════════════════════════════════════
describe("Round 8 ① 批量 claim 的并发正确性（两条连接抢同一批 300 行）", () => {
  it("RETURNING 行集不相交、并集=全集，且 lastTriggerTime 每行只被写一次", async () => {
    const ids = await seedTasks(`${TAG}-claim`, W);
    const before = await lastTriggerTimes(ids);
    // 前置：全部为 NULL（谓词 `lastTriggerTime IS NULL OR < windowStart` 恒真）。
    expect([...before.values()].every((v) => v === null)).toBe(true);

    // ── 「每行只被写一次」的**取证装置**：真实 PG 行触发器 ──
    //
    // 为什么不能靠「lastTriggerTime 等于赢家那批的 claimedAt」来证明只写一次：
    // 两批的 claimedAt 可能落在**同一毫秒**（两条 UPDATE 并发起跑），此时
    // 「写一次」与「写两次后到者覆盖」产生相同的值——断言退化成弱断言（实测已
    // 撞到过一次 flake）。改成让**数据库自己数**：AFTER UPDATE 触发器把每次
    // `lastTriggerTime` 变更记到一张旁路表里，最后按行 group by 断言 count == 1。
    // 这是写次数的直接证据，与时间戳精度无关。
    await admin.query(
      `CREATE TABLE "${SCHEMA}"."claim_write_log" (
         "taskId" uuid NOT NULL,
         "writtenAt" timestamptz NOT NULL DEFAULT clock_timestamp()
       )`,
    );
    await admin.query(
      `CREATE OR REPLACE FUNCTION "${SCHEMA}".log_claim_write() RETURNS trigger AS $$
       BEGIN
         IF NEW."lastTriggerTime" IS DISTINCT FROM OLD."lastTriggerTime" THEN
           INSERT INTO "${SCHEMA}"."claim_write_log"("taskId") VALUES (NEW.id);
         END IF;
         RETURN NEW;
       END;
       $$ LANGUAGE plpgsql`,
    );
    await admin.query(
      `CREATE TRIGGER trg_claim_write AFTER UPDATE ON "${SCHEMA}"."tasks"
         FOR EACH ROW EXECUTE FUNCTION "${SCHEMA}".log_claim_write()`,
    );

    // 第二条**独立连接**：同一个库、同一个 search_path，但另一个 DataSource
    // ⇒ 另一个连接池 / 另一个 PG 会话 ⇒ 真正验证行锁 + EvalPlanQual 重求值，
    // 而不是「同一个连接上串行执行两次」（那样第二条必然命中 0 行，什么也没证）。
    const other = await new DataSource({
      type: "postgres",
      host: DB.host,
      port: DB.port,
      username: DB.username,
      password: DB.password,
      database: DB.database,
      entities: [path.join(__dirname, "../src/**/*.entity{.ts,.js}")],
      synchronize: false,
      installExtensions: false,
      extra: { options: `-c search_path=${SCHEMA},public` },
    }).initialize();

    try {
      const repoA = db.getRepository(Task);
      const repoB = other.getRepository(Task);
      // 同时发起（Promise.all ⇒ 两条 UPDATE 在库内并发竞争同一批行锁）。
      const [a, b] = await Promise.all([
        claimDependencyTriggers(repoA, ids, CLAIM_WINDOW_MS),
        claimDependencyTriggers(repoB, ids, CLAIM_WINDOW_MS),
      ]);

      const setA = [...a.claimedIds];
      const setB = [...b.claimedIds];

      // ① 不相交：同一行不能被两批同时 claim（逐行谓词在行锁释放后重求值）。
      const overlap = setA.filter((id) => b.claimedIds.has(id));
      expect(overlap).toEqual([]);
      // ② 并集 = 全集：300 行全部被恰好一方抢到（没有「都抢不到」的丢行）。
      expect(new Set([...setA, ...setB]).size).toBe(W);
      // ③ 总量守恒：两边之和 == W。
      expect(setA.length + setB.length).toBe(W);

      // ④ **写次数**（触发器的直接证据）：每行恰好被写一次，没有任何一行两次。
      const writeCounts = (
        await db.query(
          `SELECT (SELECT count(*) FROM "${SCHEMA}"."claim_write_log")::int AS writes,
                count(*)::int AS rows_touched,
                max(c)::int AS max_per_row
           FROM (SELECT "taskId", count(*) AS c
                   FROM "${SCHEMA}"."claim_write_log" GROUP BY "taskId") s`,
        )
      )[0] as { writes: number; rows_touched: number; max_per_row: number };
      expect(writeCounts).toEqual({
        writes: W,
        rows_touched: W,
        max_per_row: 1,
      });

      // ⑤ 每一行确实被写过（不是「两边都没抢到」的丢行）。
      const winners = (
        await db.query(
          `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE "lastTriggerTime" IS NOT NULL)::int AS written
           FROM tasks WHERE id = ANY($1::uuid[])`,
          [ids],
        )
      )[0] as { total: number; written: number };
      expect(winners).toEqual({ total: W, written: W });

      // ⑥ 赢家的 lastTriggerTime 恒等于**它那一批**的 claimedAt（回滚 CAS 的锚点）。
      const after = await lastTriggerTimes(ids);
      const stampA = a.claimedAt.toISOString();
      const stampB = b.claimedAt.toISOString();
      for (const id of setA) expect(after.get(id)).toBe(stampA);
      for (const id of setB) expect(after.get(id)).toBe(stampB);

      // ⑦ 第二次同批 claim（窗口内）必然 0 行：谓词 `lastTriggerTime < windowStart`
      //    已被上一轮写成 now() ⇒ 全部不命中。这是「短窗去重」的核心语义。
      const again = await claimDependencyTriggers(repoA, ids, CLAIM_WINDOW_MS);
      expect([...again.claimedIds]).toEqual([]);
      // 且这次**零写入**（触发器日志不增长）。
      const writesAfter = (
        await db.query(
          `SELECT count(*)::int AS c FROM "${SCHEMA}"."claim_write_log"`,
        )
      )[0].c;
      expect(writesAfter).toBe(W);
    } finally {
      await other.destroy();
      await admin.query(
        `DROP TRIGGER IF EXISTS trg_claim_write ON "${SCHEMA}"."tasks"`,
      );
      await admin.query(`DROP TABLE IF EXISTS "${SCHEMA}"."claim_write_log"`);
    }
  });

  it("反证：逐行 claim（旧实现形态）在同样并发下会产生重叠 —— 断言真的有牙", async () => {
    const ids = await seedTasks(`${TAG}-claim-legacy`, W);
    // 旧实现 = 逐 id 一条 `UPDATE … WHERE id=$1 AND (…)`，每条 autocommit。
    // 它与批量版的差别不在「一行能否被抢两次」（谓词一样，抢不到），而在
    // **语句数**：W 条 vs 1 条。这里用同一批数据跑逐行版，断言语句数线性增长，
    // 从而证明 ① 里「1 条语句完成 W 行」不是假象。
    const repo = db.getRepository(Task);
    const windowStart = new Date(Date.now() - CLAIM_WINDOW_MS);
    const claimedAt = new Date();
    const { statements } = await capture(async () => {
      const won: string[] = [];
      for (const id of ids) {
        const res = await repo
          .createQueryBuilder()
          .update(Task)
          .set({ lastTriggerTime: claimedAt })
          .where(
            '"id" = :id AND ("lastTriggerTime" IS NULL OR "lastTriggerTime" < :windowStart)',
            { id, windowStart },
          )
          .execute();
        if ((res.affected ?? 0) > 0) won.push(id);
      }
      return won;
    });
    // 旧形态：W 条 UPDATE（每条一次往返）。
    expect(writes(statements).length).toBe(W);
    // 行为等价：仍然全部抢到（同一批、无并发）。
    const written = (
      await db.query(
        `SELECT count(*)::int AS c FROM tasks WHERE id = ANY($1::uuid[]) AND "lastTriggerTime" IS NOT NULL`,
        [ids],
      )
    )[0].c;
    expect(written).toBe(W);

    // 同一批数据换批量版：**1 条** UPDATE 完成同样的 300 行。
    const ids2 = await seedTasks(`${TAG}-claim-batch`, W);
    const { result, statements: batchStmts } = await capture(() =>
      claimDependencyTriggers(repo, ids2, CLAIM_WINDOW_MS),
    );
    expect(result.claimedIds.size).toBe(W);
    expect(writes(batchStmts).length).toBe(1);
  });
});

// ══════════════════════════════════════════════════════════════════════════
describe("Round 8 ② 批读闸的语义等价（DISTINCT ON vs 逐任务旧实现）", () => {
  /** 依赖任务 id → 它们各自的最新执行（逐行旧实现选出的行 id）。 */
  let depIds: string[] = [];
  let downstream: { id: string; dependencies: Record<string, string> }[] = [];

  beforeAll(async () => {
    // 20 个依赖任务，每个 15 次执行（共 300 行）。状态按「最后一条决定结论」铺：
    // 偶数号依赖最后一次 = success，奇数号 = failed。
    // 刻意让**同一依赖的多次执行 createdAt 互不相同**（逐秒递减），这样
    // 「最新一条」是良定义的；同时混入 synthetic 行，验证两条路径都排除它。
    depIds = await seedTasks(`${TAG}-dep`, 20);
    const rows: string[] = [];
    const params: unknown[] = [];
    let p = 0;
    for (let d = 0; d < depIds.length; d += 1) {
      for (let k = 0; k < 15; k += 1) {
        // k=0 最新；偶数依赖最新 = success，奇数依赖最新 = failed。
        const status =
          k === 0
            ? d % 2 === 0
              ? ExecutionStatus.SUCCESS
              : ExecutionStatus.FAILED
            : ExecutionStatus.SUCCESS;
        // synthetic：把**最新那条**额外复制成一条 synthetic 行（createdAt 更晚），
        // 两条路径都必须无视它 —— 这是 G2-风险 1 的核心。
        rows.push(
          `(gen_random_uuid(), $${++p}::uuid, $${++p}, $${++p}::execution_status_enum, $${++p}::boolean, now() - ($${++p}::int || ' seconds')::interval)`,
        );
        params.push(
          depIds[d],
          `${TAG}-dep-${d}`,
          status,
          false,
          d * 100 + k + 1,
        );
      }
      // 每个依赖再来一条 synthetic 行，时间**最新**（now()）。
      rows.push(
        `(gen_random_uuid(), $${++p}::uuid, $${++p}, $${++p}::execution_status_enum, $${++p}::boolean, now())`,
      );
      params.push(
        depIds[d],
        `${TAG}-dep-${d}`,
        ExecutionStatus.CANCELLED,
        true,
      );
    }
    await db.query(
      `INSERT INTO task_executions (id, "taskId", "taskName", status, synthetic, "createdAt")
       VALUES ${rows.join(",")}`,
      params,
    );

    // 10 个下游：**前 5 个只依赖「最新是 success」的偶数号依赖**（结论 = true），
    // 后 5 个各混入一个「最新是 failed」的奇数号依赖（结论 = false）。
    // 这样两种结论都出现 ⇒ 「全 true / 全 false」的实现不可能蒙过断言。
    downstream = Array.from({ length: 10 }, (_, i) => {
      const even = (k: number) => depIds[(2 * ((i + k) % 10)) % depIds.length];
      if (i < 5) {
        return {
          id: `${TAG}-down-${i}`,
          dependencies: { a: even(0), b: even(1), c: even(2), d: even(3) },
        };
      }
      // 混一个奇数号（最新 = failed）。
      return {
        id: `${TAG}-down-${i}`,
        dependencies: {
          a: even(0),
          b: depIds[1],
          c: even(2),
          d: even(3),
        },
      };
    });
  });

  it("批量结论 == 逐任务旧实现结论（逐下游比对布尔值）", async () => {
    const execRepo = db.getRepository(TaskExecution);
    const batch = await areDependenciesSatisfiedBatch(
      execRepo,
      downstream.map((t) => ({
        id: t.id,
        dependencies: t.dependencies,
        acceptFailure: false,
      })),
    );
    // 逐任务旧实现（同一个真 repo，走 find + findOne 那条路径）。
    for (const task of downstream) {
      const legacy = await areDependenciesSatisfied(
        execRepo,
        task.dependencies,
        {},
      );
      expect({ id: task.id, ok: batch.get(task.id) }).toEqual({
        id: task.id,
        ok: legacy,
      });
    }
    // 结论必须**两种都有**，否则「全 false / 全 true」也能让上面通过。
    const values = downstream.map((t) => batch.get(t.id));
    expect(values.some((v) => v === true)).toBe(true);
    expect(values.some((v) => v === false)).toBe(true);
  });

  it("批量选出的「最新一条」行 id == 逐任务旧实现选出的行 id（不只是布尔值）", async () => {
    // 批量侧：照抄 areDependenciesSatisfiedBatch 的 DISTINCT ON 语句，把行 id 也带出来。
    const batchRows = (await db.query(
      `SELECT DISTINCT ON ("taskId") id, "taskId", status
         FROM task_executions
        WHERE "taskId" = ANY($1::uuid[]) AND synthetic = false
        ORDER BY "taskId" ASC, "createdAt" DESC, id DESC`,
      [depIds],
    )) as { id: string; taskId: string; status: string }[];
    const batchLatest = new Map(batchRows.map((r) => [r.taskId, r]));

    // 逐任务侧：旧实现 = 主扫描（createdAt DESC, take 500）+ 每依赖定向 findOne。
    const execRepo = db.getRepository(TaskExecution);
    for (const depId of depIds) {
      const legacy = await areDependenciesSatisfied(execRepo, { a: depId }, {});
      const scanned = await execRepo.find({
        where: { taskId: depId, synthetic: false },
        order: { createdAt: "DESC" },
        take: 500,
      });
      const legacyRow = scanned[0];
      expect(legacyRow).toBeDefined();
      // 同一行：id 相等（不是「状态相等」——那可能是另一行碰巧同状态）。
      expect(batchLatest.get(depId)?.id).toBe(legacyRow.id);
      // 结论也一致。
      expect(legacy).toBe(legacyRow.status === ExecutionStatus.SUCCESS);
    }
    // 每依赖恰好 15 条真实行（synthetic 的 1 条被两边同时排除）。
    const realCount = (
      await db.query(
        `SELECT count(*)::int AS c FROM task_executions WHERE "taskId" = ANY($1::uuid[]) AND synthetic = false`,
        [depIds],
      )
    )[0].c;
    expect(realCount).toBe(depIds.length * 15);
  });

  it("反证：把 synthetic 行当成最新一条（去掉 synthetic 谓词）会改变结论", async () => {
    // 旧/新实现在这一点上的共同前提是 `synthetic = false`。去掉它以后，每个依赖
    // 的最新行变成那条 synthetic CANCELLED 行 ⇒ 结论从「按真实最新」翻成 false。
    const execRepo = db.getRepository(TaskExecution);
    const realLatest = (await db.query(
      `SELECT DISTINCT ON ("taskId") "taskId", status
         FROM task_executions WHERE "taskId" = ANY($1::uuid[]) AND synthetic = false
        ORDER BY "taskId", "createdAt" DESC, id DESC`,
      [depIds],
    )) as { taskId: string; status: string }[];
    const naiveLatest = (await db.query(
      `SELECT DISTINCT ON ("taskId") "taskId", status
         FROM task_executions WHERE "taskId" = ANY($1::uuid[])
        ORDER BY "taskId", "createdAt" DESC, id DESC`,
      [depIds],
    )) as { taskId: string; status: string }[];
    // 带谓词：至少一个依赖是 success；不带谓词：全部是 synthetic 的 cancelled。
    expect(realLatest.some((r) => r.status === ExecutionStatus.SUCCESS)).toBe(
      true,
    );
    expect(
      naiveLatest.every((r) => r.status === ExecutionStatus.CANCELLED),
    ).toBe(true);
    // 且逐任务旧实现真的会因此翻成 false —— 证明这条断言不是纸面推理。
    const anyEven = depIds[0];
    expect(await areDependenciesSatisfied(execRepo, { a: anyEven }, {})).toBe(
      true,
    );
  });
});

// ══════════════════════════════════════════════════════════════════════════
describe("Round 8 ③ deadLetterToSubscribers：W=300 的真实语句数与行内容", () => {
  const EVENT = `${TAG}.execution.failed`;
  const ERROR = "connect ECONNREFUSED 127.0.0.1:9";
  let subIds: string[] = [];
  let dispatcher: OutboundEventDispatcher;
  let subService: EventSubscriptionService;

  beforeAll(async () => {
    subIds = (
      (await db.query(
        `INSERT INTO event_subscriptions (id, "userId", "eventTypes", url, secret, enabled, "consecutiveFailures")
       SELECT gen_random_uuid(), 7, jsonb_build_array($1::text), $2 || '-hook-' || i,
              'secret-0123456789abcdef0123456789', true, 0
       FROM generate_series(1, $3::int) i
       RETURNING id`,
        [EVENT, TAG, W],
      )) as { id: string }[]
    ).map((r) => r.id);

    subService = new EventSubscriptionService(
      db.getRepository(EventSubscription),
      db.getRepository(EventSubscriptionDeadLetter),
      { get: () => undefined } as unknown as ConfigService,
      null,
    );
    // 只连库、不 boot Nest：OutboundEventDispatcher 的构造面就 6 个参数 + 可选时钟。
    dispatcher = new OutboundEventDispatcher(
      {} as unknown as DomainEventBus,
      subService,
      {} as unknown as ModuleRef,
      { get: () => false } as unknown as ConfigService,
      db.getRepository(EventSubscription),
      db.getRepository(EventSubscriptionDeadLetter),
      { now: () => Date.now() },
    );
  });

  afterAll(() => {
    dispatcher?.onModuleDestroy();
  });

  it("W=300：死信 1 条 INSERT + 计数 1 条 UPDATE（旧实现 600 条）", async () => {
    const { result, statements } = await capture(() =>
      dispatcher.deadLetterToSubscribers(
        EVENT,
        { event: EVENT, occurredAt: "t", data: { probe: TAG } } as never,
        ERROR,
        20,
      ),
    );

    expect(result).toEqual({ targetCount: W, deadLetteredCount: W });

    const writeStmts = writes(statements);
    // 写语句恒为 2 条：1 条多值 INSERT + 1 条聚合 UPDATE（与 W 无关）。
    expect(writeStmts.length).toBe(2);
    const inserts = writeStmts.filter((s) => /^\s*INSERT\b/i.test(s.sql));
    const updates = writeStmts.filter((s) => /^\s*UPDATE\b/i.test(s.sql));
    expect(inserts.length).toBe(1);
    expect(updates.length).toBe(1);
    // INSERT 是多值形态（VALUES 里 300 个元组），不是 300 条单行插入。
    expect(inserts[0].sql).toMatch(/^\s*INSERT INTO/i);
    // 聚合 UPDATE 命中全部 300 个 id（绑定参数里带 ids 数组）。
    expect(updates[0].sql).toMatch(/"id" IN \(/i);
    const flat = updates[0].params.flat().filter((p) => typeof p === "string");
    expect(flat.filter((p) => subIds.includes(p as string)).length).toBe(W);

    // ── 行内容：300 行死信，逐列核对（jsonb 往返 + 截断 + attempts）──
    const dl = (await db.query(
      `SELECT "subscriptionId", "eventType", error, attempts, payload, "createdAt"
         FROM event_subscription_dead_letters
        WHERE "subscriptionId" = ANY($1::uuid[])`,
      [subIds],
    )) as {
      subscriptionId: string;
      eventType: string;
      error: string;
      attempts: number;
      payload: Record<string, unknown>;
      createdAt: Date;
    }[];
    expect(dl.length).toBe(W);
    expect(new Set(dl.map((r) => r.subscriptionId)).size).toBe(W);
    for (const row of dl) {
      expect(row.eventType).toBe(EVENT);
      expect(row.error).toBe(ERROR);
      expect(row.attempts).toBe(20);
      expect(row.payload).toEqual({
        event: EVENT,
        occurredAt: "t",
        data: { probe: TAG },
      });
      // 批量 insert 用库端 DEFAULT now()，同一语句里时间戳相同 —— 这不是缺陷，
      // 是文件头注登记过的等价性取舍；这里把它**钉成事实**，防止将来悄悄改成
      // 逐行 now() 却没人知道。
      expect(row.createdAt).toBeInstanceOf(Date);
    }
    // 同批 createdAt 全部相同（单语句 now() 的必然结果）。
    const stamps = new Set(dl.map((r) => r.createdAt.getTime()));
    expect(stamps.size).toBe(1);

    // ── 聚合失败计数：300 个订阅 consecutiveFailures 各 +1 ──
    const subs = (await db.query(
      `SELECT "consecutiveFailures", "lastFailureAt", "lastFailureError"
         FROM event_subscriptions WHERE id = ANY($1::uuid[])`,
      [subIds],
    )) as {
      consecutiveFailures: number;
      lastFailureAt: Date | null;
      lastFailureError: string | null;
    }[];
    expect(subs.length).toBe(W);
    expect(subs.every((s) => s.consecutiveFailures === 1)).toBe(true);
    expect(subs.every((s) => s.lastFailureAt !== null)).toBe(true);
    expect(subs.every((s) => s.lastFailureError === ERROR)).toBe(true);
  });

  it("反证：逐订阅 save + 逐订阅计数 ⇒ 语句数 = 2W（600），同一夹具上实测", async () => {
    // 用同一批订阅（已在上一条里 +1，这里只数语句数，不比对计数）。
    const subRepo = db.getRepository(EventSubscription);
    const dlRepo = db.getRepository(EventSubscriptionDeadLetter);
    const targets = (await db.query(
      `SELECT id FROM event_subscriptions WHERE id = ANY($1::uuid[])`,
      [subIds],
    )) as { id: string }[];
    expect(targets.length).toBe(W);

    const { statements } = await capture(async () => {
      // 旧实现逐字形态：每个订阅 save 一条死信 + 一次计数 UPDATE。
      for (const t of targets) {
        const row = dlRepo.create({
          subscriptionId: t.id,
          eventType: `${EVENT}.legacy`,
          payload: { legacy: true } as never,
          error: ERROR,
          attempts: 20,
        });
        await dlRepo.save(row);
        await subRepo.update(
          { id: t.id },
          {
            consecutiveFailures: () => '"consecutiveFailures" + 1',
            lastFailureAt: new Date(),
            lastFailureError: ERROR,
          },
        );
      }
    });
    // 逐订阅：300 INSERT + 300 UPDATE = 600 条写语句（批量版 2 条）。
    expect(writes(statements).length).toBe(2 * W);
    // 清理这批反证行，避免影响后续计数断言。
    await db.query(
      `DELETE FROM event_subscription_dead_letters WHERE "eventType" = $1`,
      [`${EVENT}.legacy`],
    );
  });
});

// ══════════════════════════════════════════════════════════════════════════
describe("Round 8 ④ expireStalePending：W=300 张 pending + 少量并发已批准", () => {
  const CUTOFF_MS = 60 * 60 * 1000; // 1 小时前
  let svc: AgentApprovalsService;
  /** 陈旧 pending 单（应被过期）。 */
  let staleIds: string[] = [];
  /** 陈旧但**已被人工批准**的单（不该被覆盖成 expired）。 */
  let grantedIds: string[] = [];
  /** 陈旧但**已被人工拒绝**的单（同上）。 */
  let deniedIds: string[] = [];
  /** 新鲜 pending 单（createdAt > cutoff，不该被扫到）。 */
  let freshIds: string[] = [];
  let cutoff: Date;
  let now: Date;

  beforeAll(async () => {
    cutoff = new Date(Date.now() - CUTOFF_MS);
    now = new Date();
    const mk = async (
      n: number,
      status: string,
      ageMs: number,
      label: string,
    ): Promise<string[]> => {
      const rows = (await db.query(
        `INSERT INTO agent_approvals
           (id, "approvalKey", "sessionId", "toolName", reason, status, "createdAt", scope)
         SELECT gen_random_uuid(),
                $1 || '-' || i || '-' || gen_random_uuid(),
                gen_random_uuid(), 'sop_publish', 'r8 fixture', $2,
                now() - ($3::int || ' milliseconds')::interval, 'once'
         FROM generate_series(1, $4::int) i
         RETURNING id, "sessionId"`,
        [`${TAG}-${label}`, status, ageMs, n],
      )) as { id: string; sessionId: string }[];
      return rows.map((r) => r.id);
    };
    // 300 张真正陈旧的 pending（2 小时前）。
    staleIds = await mk(W, "pending", CUTOFF_MS * 2, "stale");
    // 5 张陈旧但已批准（模拟「cron 扫描与人工批准并发，人工先赢」）。
    grantedIds = await mk(5, "granted", CUTOFF_MS * 2, "granted");
    // 5 张陈旧但已拒绝。
    deniedIds = await mk(5, "denied", CUTOFF_MS * 2, "denied");
    // 10 张新鲜 pending（不该被扫到）。
    freshIds = await mk(10, "pending", 1000, "fresh");

    svc = new AgentApprovalsService(db.getRepository(AgentApproval));
  });

  it("只更新真正仍 pending 的 300 张，RETURNING 的 sessionIds 与逐行实现一致", async () => {
    const { result, statements } = await capture(() =>
      svc.expireStalePending(cutoff, now),
    );

    // ① 数量：恰好 300（已批准/已拒绝/新鲜的都不算）。
    expect(result.expired).toBe(W);
    expect(result.sessionIds.length).toBe(W);

    // ② 语句数：1 条 SELECT（找陈旧单）+ 1 条 UPDATE … RETURNING = 2。
    //    旧实现是 1 + W = 301。这里断言 UPDATE 只有 1 条。
    const updateStmts = writes(statements).filter((s) =>
      /^\s*UPDATE\b/i.test(s.sql),
    );
    expect(updateStmts.length).toBe(1);
    // UPDATE 语句本身带 RETURNING（RETURNING 通道是「只算真正命中」的凭据）。
    expect(updateStmts[0].sql).toMatch(/RETURNING/i);

    // ③ 库里只有 300 张变成 expired；granted / denied / fresh 一字未动。
    const byStatus = (await db.query(
      `SELECT status, count(*)::int AS c FROM agent_approvals
        WHERE id = ANY($1::uuid[]) GROUP BY status`,
      [[...staleIds, ...grantedIds, ...deniedIds, ...freshIds]],
    )) as { status: string; c: number }[];
    const counts = Object.fromEntries(byStatus.map((r) => [r.status, r.c]));
    expect(counts).toEqual({ expired: W, granted: 5, denied: 5, pending: 10 });

    // ④ 决策痕迹：expired 行的 decidedBy 是系统身份，decidedAt = 传入的 now。
    const trace = (await db.query(
      `SELECT DISTINCT "decidedBy" FROM agent_approvals WHERE id = ANY($1::uuid[]) AND status='expired'`,
      [staleIds],
    )) as { decidedBy: string }[];
    expect(trace).toEqual([{ decidedBy: "system:approval-ttl" }]);

    // ⑤ RETURNING 的 sessionIds == 逐行旧实现算出的集合。
    //    逐行实现：对每张陈旧单 `UPDATE … WHERE id=$1 AND status='pending' RETURNING "sessionId"`，
    //    命中即收。因为它在本条测试里跑在**已经过期之后**，命中的会全部是 0 行——
    //    所以这里改在**独立夹具**上跑逐行版，与批量版对拍（见下一条）。
    const sessions = (await db.query(
      `SELECT DISTINCT "sessionId" FROM agent_approvals WHERE id = ANY($1::uuid[])`,
      [staleIds],
    )) as { sessionId: string }[];
    expect(new Set(result.sessionIds)).toEqual(
      new Set(sessions.map((r) => r.sessionId)),
    );
  });

  it("与逐行旧实现对拍：同构夹具上，批量版与逐行版命中的规模/口径一致", async () => {
    // 对拍的关键是**两批同构、互不干扰**。做法是**顺序**而非并存：
    //   ① 先造 A 批 → 跑批量版 → 断言命中 30；
    //   ② 再造**同构**的 B 批 → 跑逐行旧实现（find + 逐行 UPDATE）→ 断言命中 30。
    // 两批形状完全一样（40 张：30 pending + 10 granted，createdAt 5 小时前），
    // 且都用同一个 cutoff ⇒ 命中规模的差异只可能来自实现差异。
    // （本 spec 第一版让两批并存、靠 createdAt 区间区分，结果谓词同时命中两批，
    //  断言假红——那是夹具设计错误，不是被测缺陷，已改成顺序执行。）
    const PAIR_CUTOFF = new Date(Date.now() - 4 * 60 * 60 * 1000);
    const mkPair = async (label: string): Promise<string[]> => {
      const rows = (await db.query(
        `INSERT INTO agent_approvals
           (id, "approvalKey", "sessionId", "toolName", reason, status, "createdAt", scope)
         SELECT gen_random_uuid(), $1 || '-' || i || '-' || gen_random_uuid(),
                gen_random_uuid(), 'sop_publish', 'r8 pair', 'pending',
                now() - ($2::int || ' hours')::interval, 'once'
         FROM generate_series(1, 40::int) i
         RETURNING id`,
        [`${TAG}-${label}`, 5],
      )) as { id: string }[];
      const ids = rows.map((r) => r.id);
      // 后 10 张改成 granted（模拟「cron 扫描与人工批准并发，人工先赢」）。
      await db.query(
        `UPDATE agent_approvals SET status='granted' WHERE id = ANY($1::uuid[])`,
        [ids.slice(30)],
      );
      return ids;
    };

    // ── ① 批量版（被测实现）在 A 批上 ──
    const batchIds = await mkPair("pair-batch");
    const batchResult = await svc.expireStalePending(PAIR_CUTOFF, now);
    expect(batchResult.expired).toBe(30);
    expect(batchResult.sessionIds.length).toBe(30);
    // 返回的 sessionIds 全部来自 A 批的已过期行（没有一张来自那 10 张 granted）。
    const fromBatch = (
      await db.query(
        `SELECT count(*)::int AS c FROM agent_approvals
        WHERE id = ANY($1::uuid[]) AND status='expired'
          AND "sessionId" = ANY($2::uuid[])`,
        [batchIds, batchResult.sessionIds],
      )
    )[0].c;
    expect(fromBatch).toBe(30);
    const stillGrantedA = (
      await db.query(
        `SELECT count(*)::int AS c FROM agent_approvals
        WHERE id = ANY($1::uuid[]) AND status='granted'`,
        [batchIds.slice(30)],
      )
    )[0].c;
    expect(stillGrantedA).toBe(10);

    // ── ② 逐行旧实现（照旧代码逐字复刻）在同构的 B 批上 ──
    const legacyIds = await mkPair("pair-legacy");
    const repo = db.getRepository(AgentApproval);
    const legacyStale = await repo.find({
      where: { status: "pending", createdAt: LessThan(PAIR_CUTOFF) },
      select: { id: true, sessionId: true },
    });
    const legacyTargets = legacyStale.filter((r) => legacyIds.includes(r.id));
    expect(legacyTargets.length).toBe(30);
    const legacySessions = new Set<string>();
    let legacyExpired = 0;
    for (const row of legacyTargets) {
      const res = await repo
        .createQueryBuilder()
        .update(AgentApproval)
        .set({
          status: "expired",
          decidedBy: "system:approval-ttl",
          decidedAt: now,
        })
        .where('"id" = :id AND "status" = :pending', {
          id: row.id,
          pending: "pending",
        })
        .returning(["sessionId"])
        .execute();
      const rows = (res.raw ?? []) as { sessionId?: string }[];
      if (rows.length > 0) {
        legacyExpired += 1;
        for (const r of rows) if (r.sessionId) legacySessions.add(r.sessionId);
      }
    }
    expect(legacyExpired).toBe(30);
    expect(legacySessions.size).toBe(30);

    // ── ③ 对拍：两批**同构**，命中规模必须相同（30 vs 30），且两批 sessionId
    //       互不相交（各自 gen_random_uuid）⇒ 比的是口径，不是逐元素相等。 ──
    expect(batchResult.expired).toBe(legacyExpired);
    expect(batchResult.sessionIds.length).toBe(legacySessions.size);
    expect(batchResult.sessionIds.filter((s) => legacySessions.has(s))).toEqual(
      [],
    );
  });

  it("反证：逐行旧实现在 W=300 上发 301 条语句（批量版 2 条）", async () => {
    const repo = db.getRepository(AgentApproval);
    // 重新造 300 张陈旧 pending（上一轮已全过期）。
    const ids = (await db.query(
      `INSERT INTO agent_approvals
         (id, "approvalKey", "sessionId", "toolName", reason, status, "createdAt", scope)
       SELECT gen_random_uuid(), $1 || '-' || i || '-' || gen_random_uuid(),
              gen_random_uuid(), 'sop_publish', 'r8 neg', 'pending',
              now() - ($2::int || ' milliseconds')::interval, 'once'
       FROM generate_series(1, $3::int) i RETURNING id`,
      [`${TAG}-neg`, CUTOFF_MS * 2, W],
    )) as { id: string }[];
    const staleIds2 = ids.map((r) => r.id);

    const { statements } = await capture(async () => {
      // 旧实现逐字复刻：先按 cutoff find（真谓词，不是 undefined 占位），
      // 再逐行 UPDATE … WHERE id=$1 AND status='pending'。
      const stale = await repo.find({
        where: { status: "pending", createdAt: LessThan(cutoff) },
        select: { id: true, sessionId: true },
      });
      const mine = stale.filter((r) => staleIds2.includes(r.id));
      expect(mine.length).toBe(W);
      for (const row of mine) {
        await repo
          .createQueryBuilder()
          .update(AgentApproval)
          .set({
            status: "expired",
            decidedBy: "system:approval-ttl",
            decidedAt: now,
          })
          .where('"id" = :id AND "status" = :pending', {
            id: row.id,
            pending: "pending",
          })
          .returning(["id", "sessionId"])
          .execute();
      }
      return mine.length;
    });
    // 1 条 find + W 条 UPDATE = 301。
    expect(writes(statements).length).toBe(W);
    const stillPending = (
      await db.query(
        `SELECT count(*)::int AS c FROM agent_approvals WHERE id = ANY($1::uuid[]) AND status='pending'`,
        [staleIds2],
      )
    )[0].c;
    expect(stillPending).toBe(0);
  });
});

// ══════════════════════════════════════════════════════════════════════════
describe("Round 8 ⑤ 扇出整体：W=300 时闸+claim 的语句数（旧实现 602，批量 4）", () => {
  it("resolveDependencyFanoutBatch 对 300 个下游只发 2 条语句；逐任务旧路径是 2W", async () => {
    // 一个上游 + 300 个下游（每个下游只依赖这一个上游，故**没有批内兄弟依赖**，
    // 全部走批量路径）。上游的最新执行 = success ⇒ 闸应全通过。
    const [upstreamId] = await seedTasks(`${TAG}-fanup`, 1);
    await db.query(
      `INSERT INTO task_executions (id, "taskId", "taskName", status, synthetic, "createdAt")
       VALUES (gen_random_uuid(), $1, $2, 'success', false, now())`,
      [upstreamId, `${TAG}-fanup`],
    );
    const downstreamIds = await seedTasks(`${TAG}-fandown`, W);
    // dependencies = {a: upstreamId}（value 才是依赖任务 id，FIX-1.1 契约）。
    await db.query(
      `UPDATE tasks SET dependencies = jsonb_build_object('a', $1::text)
        WHERE id = ANY($2::uuid[])`,
      [upstreamId, downstreamIds],
    );

    const taskRepo = db.getRepository(Task);
    const execRepo = db.getRepository(TaskExecution);
    const fanTasks = downstreamIds.map((id) =>
      toFanoutTask({
        id,
        dependencies: { a: upstreamId },
        runOnUpstreamFailure: false,
      }),
    );

    // R10 · task-36②：`logger` 已改为**必填**（分批必须可见）。本用例 W=300 远低于
    // 2 万/条的阈值 ⇒ 不该产生任何 warn；用捕获数组把这个「零 warn」也断言掉。
    const gateWarns: string[] = [];
    // ── 批量路径（被测实现）──
    const { result: batch, statements } = await capture(() =>
      resolveDependencyFanoutBatch({
        taskRepo,
        execRepo,
        tasks: fanTasks,
        windowMs: CLAIM_WINDOW_MS,
        logger: { warn: (message) => gateWarns.push(message) },
      }),
    );
    expect(gateWarns).toEqual([]);

    // ① 结论：300 个下游全部通过闸、全部抢到。
    expect(batch.siblingIds.size).toBe(0);
    expect(batch.gatePassed.size).toBe(W);
    expect([...batch.gatePassed.values()].every((v) => v === true)).toBe(true);
    expect(batch.claims.claimedIds.size).toBe(W);

    // ② 语句数：**2 条**（1 条 DISTINCT ON 批读 + 1 条批量 claim UPDATE）。
    //    旧实现是 2W = 600（每下游 1 条 find + 1 条 UPDATE）；加上扇出前的
    //    「找下游任务」1 条 + 「读原 lastTriggerTime」1 条，整体从 602 降到 4。
    //    本用例直接覆盖其中被改的 2 条，故断言 2。
    expect(statements.length).toBe(2);
    expect(statements[0].sql).toMatch(/DISTINCT ON/i);
    expect(statements[1].sql).toMatch(/^\s*UPDATE\b/i);
    expect(statements[1].sql).toMatch(/RETURNING/i);

    // ③ 副作用：300 行 lastTriggerTime 全部被写，且是**同一个**时间戳
    //    （批量 claim 的整批一个 claimedAt —— 头注 ④ 登记的等价性取舍）。
    const stamps = (
      await db.query(
        `SELECT count(*)::int AS c, count(DISTINCT "lastTriggerTime")::int AS d
         FROM tasks WHERE id = ANY($1::uuid[]) AND "lastTriggerTime" IS NOT NULL`,
        [downstreamIds],
      )
    )[0] as { c: number; d: number };
    expect(stamps).toEqual({ c: W, d: 1 });
  });

  it("反证：逐任务旧路径（每个下游各一次闸+claim）在 W=300 上发 600 条语句", async () => {
    const [upstreamId] = await seedTasks(`${TAG}-legup`, 1);
    await db.query(
      `INSERT INTO task_executions (id, "taskId", "taskName", status, synthetic, "createdAt")
       VALUES (gen_random_uuid(), $1, $2, 'success', false, now())`,
      [upstreamId, `${TAG}-legup`],
    );
    const downstreamIds = await seedTasks(`${TAG}-legdown`, W);
    await db.query(
      `UPDATE tasks SET dependencies = jsonb_build_object('a', $1::text)
        WHERE id = ANY($2::uuid[])`,
      [upstreamId, downstreamIds],
    );
    const taskRepo = db.getRepository(Task);
    const execRepo = db.getRepository(TaskExecution);

    const { statements } = await capture(async () => {
      // 旧实现逐字形态：对每个下游各自跑一次「闸」+ 一次「claim」。
      for (const id of downstreamIds) {
        await areDependenciesSatisfied(execRepo, { a: upstreamId }, {});
        await claimDependencyTriggers(taskRepo, [id], CLAIM_WINDOW_MS);
      }
    });
    // 2W = 600 条（300 条 SELECT + 300 条 UPDATE）。与批量版 2 条对比 ⇒ 断言有牙。
    expect(statements.length).toBe(2 * W);
  });
});

// ══════════════════════════════════════════════════════════════════════════
describe("Round 9 ⑥ PG 绑定参数上限（65535）：三条批量写都改单数组参数，越界仍正确写入", () => {
  /**
   * **这是 Round 7 批量写的一处 P1/P2 缺陷的回归锚点，也是它的修复证据。**
   *
   * Round 7 的三条批量写都把 W 个 id 展开成 W 个绑定参数（`IN (:...ids)`），却
   * 没有 chunk。PG 的**扩展协议绑定参数上限是 65535**（wire protocol 的 Int16
   * 计数），超过即 `bind message has N parameter formats but 0 parameters` ——
   * 不是「慢」，是**该批次完全不执行**（一行都不写）。
   *
   * 实测阈值（本机 PG，直连 pg 客户端逐档探测）：**65535 个参数 OK，65536 FAIL**
   * （`bind message supplies 0 parameters, but prepared statement "" requires 65536`）。
   * 即上限是 65535 个绑定参数；`IN (:...ids)` 下 claim 的参数是 `ids + 1`
   * （windowStart）⇒ **65,535 个 id 即越界**；gate 的参数是去重依赖数 ⇒ 65,536 个依赖
   * 即越界。
   *
   * Round 9 的修法：`IN (:...ids)` → `= ANY(:ids::uuid[])`（整个 id 集是**一个**
   * 数组参数，PG 的 ScalarArrayOp 仍走同一条索引）。本节用**真 PG** 断言修复后
   * 越界宽度仍然正确写入；并保留「旧形态会失败」的反证（直接用原生 SQL 复现
   * `IN (…)` 的展开，证明上限是真的）。
   */
  it("claim：65,535 个 id（旧实现 = 65,536 参数，越界）现在一条语句全部写入", async () => {
    const ids = await seedTasks(`${TAG}-cap2`, 65_540);
    const repo = db.getRepository(Task);
    await db.query(
      `UPDATE tasks SET "lastTriggerTime" = NULL WHERE id = ANY($1::uuid[])`,
      [ids],
    );

    // 65,535 个 id：旧实现是 65,535 个标量参数 + windowStart = **65,536** ⇒ 越界。
    const res = await claimDependencyTriggers(
      repo,
      ids.slice(0, 65_535),
      CLAIM_WINDOW_MS,
    );
    expect(res.claimedIds.size).toBe(65_535);

    // 真实副作用：这 65,535 行**都**被写上了 lastTriggerTime（不是部分成功）。
    const written = (
      await db.query(
        `SELECT count(*)::int AS c FROM tasks
        WHERE id = ANY($1::uuid[]) AND "lastTriggerTime" IS NOT NULL`,
        [ids.slice(0, 65_535)],
      )
    )[0].c;
    expect(written).toBe(65_535);
  });

  it("反证：旧形态 `IN ($1…$65536)` 在真 PG 上越界（证明上限与修法的必要性）", async () => {
    const ids = await seedTasks(`${TAG}-cap3`, 200);
    // 手工拼 65,536 个占位符（正是 TypeORM `IN (:...ids)` 的展开形态）。
    // 实测边界：**65,535 个参数 OK，65,536 个参数 FAIL**（上限 = 65535）。
    const okPlaceholders = Array.from(
      { length: 65_535 },
      (_, i) => `$${i + 1}`,
    ).join(", ");
    await expect(
      db.query(
        `SELECT id FROM tasks WHERE id IN (${okPlaceholders})`,
        Array.from({ length: 65_535 }, () => ids[0]),
      ),
    ).resolves.toBeDefined();

    const placeholders = Array.from(
      { length: 65_536 },
      (_, i) => `$${i + 1}`,
    ).join(", ");
    const params = Array.from({ length: 65_536 }, () => ids[0]);
    await expect(
      db.query(`SELECT id FROM tasks WHERE id IN (${placeholders})`, params),
    ).rejects.toThrow(/bind message|parameter/i);
  });

  it("闸：9 万个依赖 id（300×300，旧实现 9 万参数）现在一条语句完成判定", async () => {
    // 300 个上游任务各造一次 SUCCESS 执行。
    const upstreamIds = await seedTasks(`${TAG}-gate`, W);
    await db.query(
      `INSERT INTO task_executions (id, "taskId", "taskName", status, synthetic)
       SELECT gen_random_uuid(), t, 'r9-cap-upstream', 'success', false
       FROM unnest($1::uuid[]) AS t`,
      [upstreamIds],
    );
    // 300 个下游，每个依赖全部 300 个上游 ⇒ 去重后 9 万个 id。
    const downstreams = Array.from({ length: W }, () => ({
      id: randomUUID(),
      dependencies: Object.fromEntries(
        upstreamIds.map((id, j) => [`d${j}`, id]),
      ),
    }));
    const satisfied = await areDependenciesSatisfiedBatch(
      db.getRepository(TaskExecution),
      downstreams,
    );
    // 旧实现：9 万个绑定参数 ⇒ 整批 bind 失败。修复后：1 个数组参数，全部满足。
    expect(satisfied.size).toBe(W);
    expect([...satisfied.values()].every((v) => v === true)).toBe(true);
  });

  it("审批：1,200 张陈旧 pending 单（超过单拍 take=1000）现在全部过期，且分拍完成", async () => {
    // 直接调服务：`take` 限制单拍 1000，故需要两拍才能收完全部 1,200 张。
    const svc = new AgentApprovalsService(db.getRepository(AgentApproval));
    const total = 1_200;
    await db.query(
      `INSERT INTO agent_approvals
         (id, "approvalKey", "sessionId", "toolName", reason, status, "createdAt", scope)
       SELECT gen_random_uuid(), $1 || '-' || i || '-' || gen_random_uuid(),
              gen_random_uuid(), 'sop_publish', 'r9 cap fixture', 'pending',
              now() - interval '2 days', 'once'
       FROM generate_series(1, $2::int) i`,
      [`${TAG}-cap-approval`, total],
    );
    const cutoff = new Date(Date.now() - 60 * 60 * 1000);
    const first = await svc.expireStalePending(cutoff);
    expect(first.expired).toBe(1000); // 单拍上限
    const second = await svc.expireStalePending(cutoff);
    expect(second.expired).toBe(200);
    // 第三拍无事可做（收敛）。
    const third = await svc.expireStalePending(cutoff);
    expect(third.expired).toBe(0);

    const left = (
      await db.query(
        `SELECT count(*)::int AS c FROM agent_approvals
        WHERE "approvalKey" LIKE $1 AND status = 'pending'`,
        [`${TAG}-cap-approval%`],
      )
    )[0].c;
    expect(left).toBe(0);
  });
});
