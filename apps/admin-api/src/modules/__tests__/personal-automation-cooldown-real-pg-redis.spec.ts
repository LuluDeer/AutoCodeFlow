/**
 * Wave 13 (R50) W13-2 真 PG + 真 Redis 双实例并发去抖断言
 * （验收级别：第 3 级 真实 PG + 真实 Redis + 生产 Service 直装）。
 *
 * 专属库 `autoflow_r50_pg`（127.0.0.1:5432，全量迁移 271 条已应用）；
 * 严禁触碰 autoflow / autoflow_test / autoflow_r4* 等库。
 * Redis 走本机 127.0.0.1:6379（无密码），键前缀 `acf:pa:cooldown:*`，
 * 测试结束只 DEL 自己创建的键（绝不 FLUSHALL）。
 *
 * 构造两个独立的 `PersonalAutomationsService` + `PersonalAutomationCooldownStore`
 * 实例（各自独立的内存 Map / 客户端，共享同一个真 PG DataSource 与真 Redis），
 * 以 `Promise.all` 同时分发同一事件，回查真实 `personal_automation_runs` 行数、
 * `personal_automations.runCount` 与真 Redis 键 TTL。
 *
 * 运行（显式开 PG 门控）：
 *   cd apps/admin-api && DB_HOST=127.0.0.1 DB_DATABASE=autoflow_r50_pg \
 *     npm test -- src/modules/__tests__/personal-automation-cooldown-real-pg-redis.spec.ts --runInBand
 * 不带 DB_HOST 时整组 skip，不污染常规单测。
 */
import "reflect-metadata";
import { config } from "dotenv";
import { parse as parseEnv } from "dotenv";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

config({ path: "/Users/zou/project/AutoCodeFlow/.env" });
// 单测 setupFiles（test/setup-env-file.ts）预置了占位 DB_PASSWORD，
// 真 PG 模式从根 .env 读取本机密码，仅在显式 DB_HOST 时覆盖。
if (process.env.DB_HOST) {
  const rootEnv = parseEnv(
    readFileSync("/Users/zou/project/AutoCodeFlow/.env", "utf8"),
  );
  if (rootEnv.DB_PASSWORD) process.env.DB_PASSWORD = rootEnv.DB_PASSWORD;
}

jest.setTimeout(120_000);

import { ConfigService } from "@nestjs/config";
import Redis from "ioredis";
import { DataSource } from "typeorm";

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

const describeWithPg =
  process.env.DB_HOST === "127.0.0.1" ? describe : describe.skip;

describeWithPg("W13-2 真 PG + 真 Redis 双实例并发去抖断言", () => {
  let dataSource: DataSource;
  let redis: Redis;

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
  const makeReplica = (): {
    service: PersonalAutomationsService;
    cooldownStore: PersonalAutomationCooldownStore;
  } => {
    const audit = new AuditService(
      dataSource.getRepository(AuditLog),
      dataSource,
    );
    const configService = new ConfigService({
      redis: { host: "127.0.0.1", port: 6379, password: "" },
    });
    const cooldownStore = new PersonalAutomationCooldownStore(configService);
    const service = new PersonalAutomationsService(
      dataSource.getRepository(PersonalAutomation),
      dataSource.getRepository(PersonalAutomationRun),
      null,
      audit,
      cooldownStore,
    );
    return { service, cooldownStore };
  };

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
    if (!process.env.DB_HOST) return;
    // 防误连生产库：仅允许专属库 autoflow_r50_pg。
    const database = process.env.DB_DATABASE;
    if (database !== "autoflow_r50_pg") {
      throw new Error(
        `refuse to run real-PG/Redis suite against database=${String(database)}`,
      );
    }

    dataSource = new DataSource({
      type: "postgres",
      host: process.env.DB_HOST ?? "127.0.0.1",
      port: Number(process.env.DB_PORT ?? 5432),
      username: process.env.DB_USERNAME ?? "autoflow",
      password: process.env.DB_PASSWORD ?? "",
      database,
      entities: [PersonalAutomation, PersonalAutomationRun, AuditLog],
      synchronize: false,
      logging: false,
    });
    await dataSource.initialize();

    // 本机 redis 容器无密码；独立连接用于回查 TTL 与精确 DEL 自己的键。
    redis = new Redis({
      host: "127.0.0.1",
      port: 6379,
      lazyConnect: true,
      maxRetriesPerRequest: 1,
    });
    redis.on("error", () => undefined);
    await redis.connect();
  });

  afterAll(async () => {
    if (redis) {
      if (createdRedisKeys.size > 0) {
        await redis.del(...createdRedisKeys).catch(() => undefined);
      }
      redis.disconnect();
    }
    if (dataSource?.isInitialized) {
      if (createdRuleIds.length > 0) {
        await sql(
          `DELETE FROM "personal_automation_runs" WHERE "automationId" = ANY($1)`,
          [createdRuleIds],
        );
        await sql(`DELETE FROM "personal_automations" WHERE id = ANY($1)`, [
          createdRuleIds,
        ]);
      }
      await dataSource.destroy();
    }
  });

  it("双实例同时 dispatchEvent 同一规则：真库仅落 1 条 run，Redis 键 TTL ∈ (0, 2000]，过期后新增第 2 条且 runCount=2", async () => {
    const ownerUserId = uid("owner-concurrent");
    const ruleId = await insertRule(ownerUserId, `r50-concurrent-${suffix}`);
    const keys = redisKeysFor(ownerUserId, ruleId);
    expect(keys[0].startsWith(PERSONAL_AUTOMATION_COOLDOWN_KEY_PREFIX)).toBe(
      true,
    );

    const replicaA = makeReplica();
    const replicaB = makeReplica();
    const payload = { source: "kb.comment.mentioned", keyword: "urgent" };

    const [resultA, resultB] = await Promise.all([
      replicaA.service.dispatchEvent(ownerUserId, "mention", payload),
      replicaB.service.dispatchEvent(ownerUserId, "mention", payload),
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

    const afterWindow = await replicaA.service.dispatchEvent(
      ownerUserId,
      "mention",
      { ...payload, commentId: "cmt-after-window" },
    );
    expect(afterWindow.runs).toHaveLength(1);
    expect(await countRuns(ruleId)).toBe(2);
    expect(await getRunCount(ruleId)).toBe(2);

    await Promise.all([
      replicaA.cooldownStore.onModuleDestroy(),
      replicaB.cooldownStore.onModuleDestroy(),
    ]);
  });

  it("冷却窗内显式 DEL Redis 键后：两个副本立即恢复执行，一次性重新抢占", async () => {
    const ownerUserId = uid("owner-del");
    const ruleId = await insertRule(ownerUserId, `r50-del-${suffix}`);
    const keys = redisKeysFor(ownerUserId, ruleId);
    const replicaA = makeReplica();
    const replicaB = makeReplica();
    const payload = { source: "kb.comment.mentioned", keyword: "urgent" };

    const [firstA, firstB] = await Promise.all([
      replicaA.service.dispatchEvent(ownerUserId, "mention", payload),
      replicaB.service.dispatchEvent(ownerUserId, "mention", payload),
    ]);
    expect(firstA.runs.length + firstB.runs.length).toBe(1);
    expect(await countRuns(ruleId)).toBe(1);
    expect(await redis.pttl(keys[0])).toBeGreaterThan(0);

    // 显式 DEL 自己创建的键（不 FLUSHALL）模拟冷却提前解除。
    expect(await redis.del(keys[0])).toBe(1);
    const [secondA, secondB] = await Promise.all([
      replicaA.service.dispatchEvent(ownerUserId, "mention", payload),
      replicaB.service.dispatchEvent(ownerUserId, "mention", payload),
    ]);
    expect(secondA.runs.length + secondB.runs.length).toBe(1);
    expect(
      (secondA.skippedByCooldown ?? 0) + (secondB.skippedByCooldown ?? 0),
    ).toBe(1);
    expect(await countRuns(ruleId)).toBe(2);
    expect(await getRunCount(ruleId)).toBe(2);

    await Promise.all([
      replicaA.cooldownStore.onModuleDestroy(),
      replicaB.cooldownStore.onModuleDestroy(),
    ]);
  });

  it("同 owner 不同规则并行不互相阻塞：两条规则各落 1 条 run（新增共 2 条）", async () => {
    const ownerUserId = uid("owner-multi-rule");
    const ruleId1 = await insertRule(ownerUserId, `r50-rule1-${suffix}`);
    const ruleId2 = await insertRule(ownerUserId, `r50-rule2-${suffix}`);
    redisKeysFor(ownerUserId, ruleId1);
    redisKeysFor(ownerUserId, ruleId2);

    const replicaA = makeReplica();
    const replicaB = makeReplica();
    const payload = { source: "kb.comment.mentioned", keyword: "urgent" };

    // 两个副本各对不同规则并发触发，互不阻塞。
    const [resA, resB] = await Promise.all([
      replicaA.service.dispatchEvent(ownerUserId, "mention", payload),
      replicaB.service.dispatchEvent(ownerUserId, "mention", payload),
    ]);
    expect(resA.runs).toHaveLength(1);
    expect(resB.runs).toHaveLength(1);
    expect(
      new Set([resA.runs[0].automationId, resB.runs[0].automationId]),
    ).toEqual(new Set([ruleId1, ruleId2]));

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

    await Promise.all([
      replicaA.cooldownStore.onModuleDestroy(),
      replicaB.cooldownStore.onModuleDestroy(),
    ]);
  });
});
