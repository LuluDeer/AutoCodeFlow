/**
 * Wave 13 (R50) W13-2 真 PG + 真 Redis 双实例并发去抖断言
 * （验收级别：第 3 级 真实 PG + 真实 Redis + 生产 Service 直装）。
 *
 * 只连已迁移的本地专属库 `autoflow_r50_pg` 或 CI 的 `autoflow_test`。
 * Redis 走本地 REDIS_HOST/PORT/PASSWORD，键前缀 `acf:pa:cooldown:*`，
 * 测试结束只 DEL 自己创建的键（绝不 FLUSHALL）。
 *
 * 构造两个独立的 `PersonalAutomationsService` + `PersonalAutomationCooldownStore`
 * 实例（各自独立的内存 Map / 客户端，共享同一个真 PG DataSource 与真 Redis），
 * 以 `Promise.all` 同时分发同一事件，回查真实 `personal_automation_runs` 行数、
 * `personal_automations.runCount` 与真 Redis 键 TTL。
 *
 * 运行（先导出测试库 DB_PASSWORD 和 Redis 连接参数）：
 *   cd apps/admin-api && DB_HOST=127.0.0.1 DB_DATABASE=autoflow_r50_pg \
 *     npm test -- src/modules/__tests__/personal-automation-cooldown-real-pg-redis.spec.ts --runInBand
 * 不带 DB_HOST 时整组 skip，不污染常规单测。
 */
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import {
  beginFixture,
  describeWithPg,
  endFixture,
  loopbackHost,
  realPgOptions,
  testPort,
} from "./real-pg.fixture";

jest.setTimeout(120_000);

import { ConfigService } from "@nestjs/config";
import Redis from "ioredis";
import { DataSource, type QueryRunner } from "typeorm";

import { AuditLog } from "../audit/entities/audit-log.entity";
import { AuditService } from "../audit/audit.service";
import { PersonalAutomation } from "../personal-automations/entities/personal-automation.entity";
import { PersonalAutomationRun } from "../personal-automations/entities/personal-automation-run.entity";
import {
  PERSONAL_AUTOMATION_COOLDOWN_KEY_PREFIX,
  PersonalAutomationCooldownStore,
  personalAutomationCooldownKey,
} from "../personal-automations/personal-automation-cooldown.store";
import { PersonalAutomationsService } from "../personal-automations/personal-automations.service";

const suffix = randomUUID().replace(/-/g, "").slice(0, 10);
const uid = (tag: string) => `r50-${tag}-${suffix}`;
const COOLDOWN_MS = 2000;

describeWithPg("W13-2 真 PG + 真 Redis 双实例并发去抖断言", () => {
  let dataSource: DataSource;
  let auditA: QueryRunner;
  let auditB: QueryRunner;
  let redis: Redis;
  let redisOptions: { host: string; port: number; password?: string };
  const stores: PersonalAutomationCooldownStore[] = [];

  /** 本测试实际创建的冷却 Redis 键，afterAll 逐条 DEL，绝不 FLUSHALL。 */
  const createdRedisKeys = new Set<string>();
  /** 本测试创建的规则 id（用于 FK 反序清理 runs → automations）。 */
  const createdRuleIds: string[] = [];

  const sql = (query: string, params?: unknown[]) =>
    dataSource.query(query, params ?? []);

  const countRuns = async (ruleId: string): Promise<number> => {
    const rows = await sql(
      `SELECT count(*)::int AS n FROM "personal_automation_runs" WHERE "automationId" = $1`,
      [ruleId],
    );
    return Number(rows[0].n);
  };

  const getRunCount = async (ruleId: string): Promise<number> => {
    const rows = await sql(
      `SELECT "runCount" FROM "personal_automations" WHERE id = $1`,
      [ruleId],
    );
    return Number(rows[0].runCount);
  };

  /**
   * 模拟两个副本进程：各自独立 PersonalAutomationsService + CooldownStore，
   * 共享同一个真 PG DataSource 与真 Redis；两个 CooldownStore 各自建连。
   * 注入 ConfigService 使 CooldownStore 走生产 Redis 路径（而非内存 fallback）。
   */
  const makeReplica = (auditFixture: QueryRunner) => {
    // 每个副本独立隔离 append-only 审计行。规则、运行记录仍通过连接池并发写入、独立回查。
    const audit = new AuditService(
      auditFixture.manager.getRepository(AuditLog),
      dataSource,
    );
    const configService = new ConfigService({ redis: redisOptions });
    const cooldownStore = new PersonalAutomationCooldownStore(configService);
    stores.push(cooldownStore);
    return new PersonalAutomationsService(
      dataSource.getRepository(PersonalAutomation),
      dataSource.getRepository(PersonalAutomationRun),
      null,
      audit,
      cooldownStore,
    );
  };

  afterEach(async () => {
    await Promise.all(stores.splice(0).map((store) => store.onModuleDestroy()));
  });

  /** 真插一条 personal_automations 行并登记清理。 */
  const insertRule = async (
    ownerUserId: string,
    name: string,
    triggerConfig: Record<string, unknown> = {
      cooldownMs: COOLDOWN_MS,
      keyword: "urgent",
    },
  ): Promise<string> => {
    const rows = await sql(
      `INSERT INTO "personal_automations"
         ("name", "description", "ownerUserId", "triggerType", "triggerConfig",
          "actionType", "actionConfig", "enabled", "lastRunAt", "runCount")
       VALUES ($1, NULL, $2, 'mention', $3::jsonb, 'record', '{}'::jsonb, true, NULL, 0)
       RETURNING id`,
      [name, ownerUserId, JSON.stringify(triggerConfig)],
    );
    const id = String(rows[0].id);
    createdRuleIds.push(id);
    return id;
  };

  const redisKeysFor = (ownerUserId: string, ruleId: string): string[] => {
    const key = personalAutomationCooldownKey(ownerUserId, ruleId);
    createdRedisKeys.add(key);
    return [key];
  };

  beforeAll(async () => {
    redisOptions = {
      host: loopbackHost(process.env.REDIS_HOST ?? "127.0.0.1"),
      port: testPort(process.env.REDIS_PORT, 6379),
      password: process.env.REDIS_PASSWORD || undefined,
    };
    dataSource = new DataSource({
      ...realPgOptions("autoflow_r50_pg"),
      entities: [PersonalAutomation, PersonalAutomationRun, AuditLog],
    });
    await dataSource.initialize();
    auditA = await beginFixture(dataSource);
    auditB = await beginFixture(dataSource);

    // 与两个副本连接到同一测试 Redis，独立回查 TTL 与精确 DEL 自己的键。
    redis = new Redis({
      ...redisOptions,
      lazyConnect: true,
      maxRetriesPerRequest: 1,
    });
    redis.on("error", () => undefined);
    await redis.connect();
  });

  afterAll(async () => {
    try {
      if (createdRuleIds.length > 0) {
        await sql(
          `DELETE FROM "personal_automation_runs" WHERE "automationId" = ANY($1)`,
          [createdRuleIds],
        );
        await sql(`DELETE FROM "personal_automations" WHERE id = ANY($1)`, [
          createdRuleIds,
        ]);
      }
    } finally {
      try {
        if (createdRedisKeys.size > 0) await redis.del(...createdRedisKeys);
      } finally {
        redis?.disconnect();
        await endFixture(dataSource, auditA, auditB);
      }
    }
  });

  it("双实例同时 dispatchEvent 同一规则：真库仅落 1 条 run，Redis 键 TTL ∈ (0, 2000]，过期后新增第 2 条且 runCount=2", async () => {
    const ownerUserId = uid("owner-concurrent");
    const ruleId = await insertRule(ownerUserId, `r50-concurrent-${suffix}`);
    const keys = redisKeysFor(ownerUserId, ruleId);
    expect(keys[0].startsWith(PERSONAL_AUTOMATION_COOLDOWN_KEY_PREFIX)).toBe(
      true,
    );

    const replicaA = makeReplica(auditA);
    const replicaB = makeReplica(auditB);
    const payload = { source: "kb.comment.mentioned", keyword: "urgent" };

    const [resultA, resultB] = await Promise.all([
      replicaA.dispatchEvent(ownerUserId, "mention", payload),
      replicaB.dispatchEvent(ownerUserId, "mention", payload),
    ]);

    expect(resultA.matched).toBe(1);
    expect(resultB.matched).toBe(1);
    expect(resultA.runs.length + resultB.runs.length).toBe(1);
    expect(
      (resultA.skippedByCooldown ?? 0) + (resultB.skippedByCooldown ?? 0),
    ).toBe(1);

    // 断言真实副作用：跨副本去重后 personal_automation_runs 恰 1 行。
    expect(await countRuns(ruleId)).toBe(1);
    expect(await getRunCount(ruleId)).toBe(1);

    // 断言真 Redis 键确实存在且 TTL 落在 (0, 2000]。
    const ttlMs = await redis.pttl(keys[0]);
    expect(ttlMs).toBeGreaterThan(0);
    expect(ttlMs).toBeLessThanOrEqual(COOLDOWN_MS);

    // 窗口过期后再次触发：真库新增第 2 条 run，runCount 递增为 2。
    await new Promise((resolve) => setTimeout(resolve, ttlMs + 50));
    expect(await redis.exists(keys[0])).toBe(0);

    const afterWindow = await replicaA.dispatchEvent(ownerUserId, "mention", {
      ...payload,
      commentId: "cmt-after-window",
    });
    expect(afterWindow.runs).toHaveLength(1);
    expect(await countRuns(ruleId)).toBe(2);
    expect(await getRunCount(ruleId)).toBe(2);
  });

  it("冷却窗内显式 DEL Redis 键后：两个副本立即恢复执行，一次性重新抢占", async () => {
    const ownerUserId = uid("owner-del");
    const ruleId = await insertRule(ownerUserId, `r50-del-${suffix}`);
    const keys = redisKeysFor(ownerUserId, ruleId);
    const replicaA = makeReplica(auditA);
    const replicaB = makeReplica(auditB);
    const payload = { source: "kb.comment.mentioned", keyword: "urgent" };

    const [firstA, firstB] = await Promise.all([
      replicaA.dispatchEvent(ownerUserId, "mention", payload),
      replicaB.dispatchEvent(ownerUserId, "mention", payload),
    ]);
    expect(firstA.runs.length + firstB.runs.length).toBe(1);
    expect(await countRuns(ruleId)).toBe(1);
    expect(await redis.pttl(keys[0])).toBeGreaterThan(0);

    // 显式 DEL 自己创建的键（不 FLUSHALL）模拟冷却提前解除。
    expect(await redis.del(keys[0])).toBe(1);
    const [secondA, secondB] = await Promise.all([
      replicaA.dispatchEvent(ownerUserId, "mention", payload),
      replicaB.dispatchEvent(ownerUserId, "mention", payload),
    ]);
    expect(secondA.runs.length + secondB.runs.length).toBe(1);
    expect(
      (secondA.skippedByCooldown ?? 0) + (secondB.skippedByCooldown ?? 0),
    ).toBe(1);
    expect(await countRuns(ruleId)).toBe(2);
    expect(await getRunCount(ruleId)).toBe(2);
  });

  it("同 owner 不同规则并行不互相阻塞：两条规则各落 1 条 run（新增共 2 条）", async () => {
    const ownerUserId = uid("owner-multi-rule");
    const ruleId1 = await insertRule(ownerUserId, `r50-rule1-${suffix}`);
    const ruleId2 = await insertRule(ownerUserId, `r50-rule2-${suffix}`);
    redisKeysFor(ownerUserId, ruleId1);
    redisKeysFor(ownerUserId, ruleId2);

    const replicaA = makeReplica(auditA);
    const replicaB = makeReplica(auditB);
    const payload = { source: "kb.comment.mentioned", keyword: "urgent" };

    // 两个副本都匹配两条规则。每条只能被抢占一次，但不保证每个副本各赢一次。
    const [resA, resB] = await Promise.all([
      replicaA.dispatchEvent(ownerUserId, "mention", payload),
      replicaB.dispatchEvent(ownerUserId, "mention", payload),
    ]);
    expect(resA.matched).toBe(2);
    expect(resB.matched).toBe(2);
    const runs = [...resA.runs, ...resB.runs];
    expect(runs).toHaveLength(2);
    expect((resA.skippedByCooldown ?? 0) + (resB.skippedByCooldown ?? 0)).toBe(
      2,
    );
    expect(new Set(runs.map((run) => run.automationId))).toEqual(
      new Set([ruleId1, ruleId2]),
    );

    expect(await countRuns(ruleId1)).toBe(1);
    expect(await countRuns(ruleId2)).toBe(1);
    expect(await getRunCount(ruleId1)).toBe(1);
    expect(await getRunCount(ruleId2)).toBe(1);

    for (const ruleId of [ruleId1, ruleId2]) {
      const ttlMs = await redis.pttl(
        personalAutomationCooldownKey(ownerUserId, ruleId),
      );
      expect(ttlMs).toBeGreaterThan(0);
      expect(ttlMs).toBeLessThanOrEqual(COOLDOWN_MS);
    }
  });
});
