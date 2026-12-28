/**
 * W17-3：A2A / 个人自动化回环防护（第 2 级：内存替身单测）。
 *
 * 只验证纯函数、checkAndHit 的判定映射与审计 detail 脱敏、两个接入点的
 * 「拒绝即短路」；真实 PostgreSQL 的 ON CONFLICT 原子性属第 3 级，另行验收。
 */
import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { A2aTaskService } from "../../a2a/a2a-task.service";
import { PersonalAutomationsService } from "../../personal-automations/personal-automations.service";
import { UpdateLoopGuardConfigDto } from "../dto/loop-guard.dto";
import {
  LOOP_GUARD_CHAIN_MAX_TURNS,
  LOOP_GUARD_DEFAULT_CONFIG,
  LOOP_GUARD_SCOPES,
  type LoopGuardConfig,
} from "../loop-guard.constants";
import {
  parseStoredLoopGuardConfig,
  validateLoopGuardConfigInput,
} from "../loop-guard.config";
import { LoopGuardService } from "../loop-guard.service";
import {
  canonicalLoopGuardPairKey,
  hashLoopGuardPairKey,
  loopGuardAutomationPair,
  loopGuardSenderOfPrincipal,
} from "../loop-guard.util";

function harness(queryResults: Array<Record<string, unknown>>) {
  const query = jest.fn(async () => {
    const next = queryResults.shift();
    return next === undefined ? [] : [next];
  });
  const config = {
    findOne: jest.fn(async () => {
      throw new Error("missing config");
    }),
    upsert: jest.fn(async () => undefined),
  };
  const audit = {
    log: jest.fn(async (..._args: unknown[]) => undefined),
    findAll: jest.fn(async () => ({ data: [], total: 0 })),
  };
  const service = new LoopGuardService(
    { query } as never,
    config as never,
    audit as never,
  );
  return { service, query, config, audit };
}

describe("loop-guard · 规范化与配置", () => {
  it("pairKey 同对双向等价、scope 入键、最长 <=256，并生成 64 位 hash", () => {
    const forward = canonicalLoopGuardPairKey(
      "a2a",
      " Agent:Alice ",
      "agent:bob",
    );
    const backward = canonicalLoopGuardPairKey(
      "a2a",
      "agent:bob",
      "agent:alice",
    );
    expect(forward).toBe(backward);
    expect(forward).toContain("a2a:");
    expect(forward.length).toBeLessThanOrEqual(256);
    expect(hashLoopGuardPairKey(forward)).toMatch(/^[0-9a-f]{64}$/);
    expect(
      canonicalLoopGuardPairKey("a2a", "x".repeat(200), "y".repeat(200)),
    ).toMatch(/^a2a:sha256:[0-9a-f]{64}$/);
    expect(
      loopGuardSenderOfPrincipal({
        principalKind: "agent",
        agentRef: "org:acme/agent:planner",
        userId: 42,
      }),
    ).toBe("agent:org:acme/agent:planner");
    expect(
      loopGuardSenderOfPrincipal({ principalKind: "user", userId: 42 }),
    ).toBe("user:42");
  });

  it("配置校验与缺省：三字段整数在界内才通过，坏 JSON 回落 60s/6/300s", () => {
    expect(
      validateLoopGuardConfigInput({
        windowMs: 60000,
        maxTurns: 6,
        cooldownMs: 300000,
      }).ok,
    ).toBe(true);
    expect(
      validateLoopGuardConfigInput({ windowMs: 1, maxTurns: 6, cooldownMs: 1 })
        .ok,
    ).toBe(false);
    expect(parseStoredLoopGuardConfig(null)).toEqual(LOOP_GUARD_DEFAULT_CONFIG);
    expect(parseStoredLoopGuardConfig("{bad json")).toEqual(
      LOOP_GUARD_DEFAULT_CONFIG,
    );
    expect(parseStoredLoopGuardConfig('{"windowMs":1000}')).toEqual({
      ...LOOP_GUARD_DEFAULT_CONFIG,
      windowMs: 1000,
    });
  });
});

describe("loop-guard · checkAndHit 判定与审计脱敏", () => {
  it("allowed 直接返回 allowed:true，且 SQL 是单条 ON CONFLICT 原子 upsert", async () => {
    const { service, query } = harness([
      { windowCount: 1, cooldownUntil: null, decision: "allowed" },
    ]);
    const result = await service.checkAndHit({
      sender: "user:42",
      receiver: "e-1",
      scope: "a2a",
      ...LOOP_GUARD_DEFAULT_CONFIG,
    });
    expect(result).toEqual({ allowed: true });
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain('ON CONFLICT ("pairKey", "scope") DO UPDATE');
    expect(sql).toContain("RETURNING");
    expect(params.slice(1)).toEqual([
      "a2a",
      LOOP_GUARD_DEFAULT_CONFIG.windowMs,
      LOOP_GUARD_DEFAULT_CONFIG.maxTurns,
      LOOP_GUARD_DEFAULT_CONFIG.cooldownMs,
    ]);
  });

  it("window 拒绝写 loop_guard.suppressed：detail 只含 scope/pairKeyHash/reason/at，无原文", async () => {
    const { service, audit } = harness([
      { windowCount: 7, cooldownUntil: new Date(), decision: "window" },
    ]);
    const sender = "user:secret-sender";
    const receiver = "employee-secret-receiver";
    const result = await service.checkAndHit({
      sender,
      receiver,
      scope: "a2a",
      ...LOOP_GUARD_DEFAULT_CONFIG,
    });
    expect(result).toEqual({ allowed: false, reason: "window" });
    expect(audit.log).toHaveBeenCalledTimes(1);
    const payload = audit.log.mock.calls[0][0] as {
      action: string;
      detail: Record<string, unknown>;
    };
    expect(payload.action).toBe("loop_guard.suppressed");
    expect(Object.keys(payload.detail).sort()).toEqual([
      "at",
      "pairKeyHash",
      "reason",
      "scope",
    ]);
    expect(JSON.stringify(payload.detail)).not.toContain(sender);
    expect(JSON.stringify(payload.detail)).not.toContain(receiver);
    expect(payload.detail.pairKeyHash).toBe(
      hashLoopGuardPairKey(canonicalLoopGuardPairKey("a2a", sender, receiver)),
    );
  });

  it("cooldown 拒绝返回 reason:'cooldown'", async () => {
    const { service } = harness([
      { windowCount: 7, cooldownUntil: new Date(), decision: "cooldown" },
    ]);
    await expect(
      service.checkAndHit({
        sender: "user:42",
        receiver: "e-1",
        scope: "a2a",
        ...LOOP_GUARD_DEFAULT_CONFIG,
      }),
    ).resolves.toEqual({ allowed: false, reason: "cooldown" });
  });

  it("updateConfig 非法值抛 LOOP_GUARD_INVALID_CONFIG(400)，合法值写 system_config", async () => {
    const { service, config } = harness([]);
    await expect(
      service.updateConfig({ windowMs: 1, maxTurns: 6, cooldownMs: 0 }),
    ).rejects.toMatchObject({ errorCode: "LOOP_GUARD_INVALID_CONFIG" });
    expect(config.upsert).not.toHaveBeenCalled();

    await service.updateConfig({
      windowMs: 30000,
      maxTurns: 3,
      cooldownMs: 90000,
    });
    expect(config.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        key: "loop_guard.config",
        valueType: "json",
        value: JSON.stringify({
          windowMs: 30000,
          maxTurns: 3,
          cooldownMs: 90000,
        }),
      }),
    );
  });
});

describe("loop-guard · 委派链链路闸门（与时间无关）", () => {
  it("chainRootId 命中第 2 次 → reason:'chain'，且只查链路 SQL、不消耗窗口计数", async () => {
    const { service, query, audit } = harness([
      { windowCount: 2, decision: "chain" },
    ]);
    const result = await service.checkAndHit({
      sender: "from:emp-a",
      receiver: "chain:root-1",
      scope: "delegation",
      chainRootId: "root-1",
      ...LOOP_GUARD_DEFAULT_CONFIG,
    });
    expect(result).toEqual({ allowed: false, reason: "chain" });
    // 只发了链路那一条 SQL；窗口 SQL 完全没跑（链路不成立时不该消耗窗口配额）
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain('"windowCount" = g."windowCount" + 1');
    // 链路计数只涨不清：没有窗口重置、没有冷却（否则"等一会儿再来"就能绕过）
    expect(sql).not.toContain('"cooldownUntil" = CASE');
    expect(sql).not.toContain("interval '1 millisecond'");
    expect(params.slice(1)).toEqual(["delegation", LOOP_GUARD_CHAIN_MAX_TURNS]);
    expect(audit.log).toHaveBeenCalledTimes(1);
    const payload = audit.log.mock.calls[0][0] as {
      detail: Record<string, unknown>;
    };
    expect(payload.detail.scope).toBe("delegation");
    expect(payload.detail.reason).toBe("chain");
    // 脱敏：链路 pairKey 只落 hash，不落 chainRootId 原文
    expect(JSON.stringify(payload.detail)).not.toContain("root-1");
  });

  it("链路闸门放行后继续走窗口计数（第二道判据仍在）", async () => {
    const { service, query } = harness([
      { windowCount: 1, decision: "allowed" },
      { windowCount: 1, cooldownUntil: null, decision: "allowed" },
    ]);
    const result = await service.checkAndHit({
      sender: "from:emp-a",
      receiver: "chain:root-1",
      scope: "delegation",
      chainRootId: "root-1",
      ...LOOP_GUARD_DEFAULT_CONFIG,
    });
    expect(result).toEqual({ allowed: true });
    expect(query).toHaveBeenCalledTimes(2);
    const [firstSql] = query.mock.calls[0] as unknown as [string];
    const [secondSql, secondParams] = query.mock.calls[1] as unknown as [
      string,
      unknown[],
    ];
    expect(firstSql).not.toContain('"cooldownUntil" = CASE');
    expect(secondSql).toContain('ON CONFLICT ("pairKey", "scope") DO UPDATE');
    expect(secondSql).toContain('"cooldownUntil" = CASE');
    // 窗口 SQL 的 scope 参数仍是 delegation，窗口与链路两行键空间不重叠
    expect(secondParams[1]).toBe("delegation");
  });

  it("不传 chainRootId → 唯一一条 SQL 仍是窗口计数（既有 a2a 语义不变）", async () => {
    const { service, query } = harness([
      { windowCount: 1, cooldownUntil: null, decision: "allowed" },
    ]);
    await service.checkAndHit({
      sender: "user:42",
      receiver: "e-1",
      scope: "a2a",
      ...LOOP_GUARD_DEFAULT_CONFIG,
    });
    expect(query).toHaveBeenCalledTimes(1);
    const [sql] = query.mock.calls[0] as unknown as [string];
    expect(sql).toContain("cooldownUntil");
  });

  it("chainRootId 配非 delegation scope → fail-closed 抛 LOOP_GUARD_INVALID_CONFIG", async () => {
    const { service, query } = harness([]);
    await expect(
      service.checkAndHit({
        sender: "user:42",
        receiver: "e-1",
        scope: "a2a",
        chainRootId: "root-1",
        ...LOOP_GUARD_DEFAULT_CONFIG,
      }),
    ).rejects.toMatchObject({ errorCode: "LOOP_GUARD_INVALID_CONFIG" });
    expect(query).not.toHaveBeenCalled();
  });

  it("delegation 已在 LOOP_GUARD_SCOPES 值域内", () => {
    expect(LOOP_GUARD_SCOPES).toContain("delegation");
  });
});

describe("loop-guard · 两个接入点的拒绝短路", () => {
  it("A2A create：checkAndHit 拒绝 → 抛 LOOP_GUARD_SUPPRESSED 429，不建工作项", async () => {
    const workItems = { create: jest.fn() };
    const loopGuard = {
      getConfig: jest.fn(async (): Promise<LoopGuardConfig> => ({
        ...LOOP_GUARD_DEFAULT_CONFIG,
      })),
      checkAndHit: jest.fn(async () => ({ allowed: false, reason: "window" })),
    };
    const service = new A2aTaskService(
      { findOne: jest.fn(async () => null) } as never,
      { resolveTarget: jest.fn(async () => "e-1") } as never,
      workItems as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      loopGuard as never,
    );
    await expect(
      service.create(
        {
          target: { employeeId: "e-1" },
          objective: "loop test",
          idempotencyKey: "idem-loop-1",
        } as never,
        {
          apiKeyId: 11,
          userId: 42,
          keyPrefix: "acf_abcd",
          principalKind: "user",
          agentRef: null,
          scope: "readonly",
          words: [],
        } as never,
      ),
    ).rejects.toMatchObject({ errorCode: "LOOP_GUARD_SUPPRESSED" });
    expect(workItems.create).not.toHaveBeenCalled();
    expect(loopGuard.checkAndHit).toHaveBeenCalledWith(
      expect.objectContaining({
        sender: "user:42",
        receiver: "e-1",
        scope: "a2a",
      }),
    );
  });

  it("个人自动化 dispatchEvent：按 owner+rule+trigger 的 pair 拒绝并跳过该规则", async () => {
    const rule = {
      id: "rule-1",
      ownerUserId: "42",
      enabled: true,
      triggerType: "task_failed",
      triggerConfig: {},
    };
    const automations = { find: jest.fn(async () => [rule]) };
    const loopGuard = {
      getConfig: jest.fn(async (): Promise<LoopGuardConfig> => ({
        ...LOOP_GUARD_DEFAULT_CONFIG,
      })),
      checkAndHit: jest.fn(async () => ({ allowed: false, reason: "window" })),
    };
    const service = new PersonalAutomationsService(
      automations as never,
      {} as never,
      null,
      null,
      null,
      loopGuard as never,
    );
    const result = (await service.dispatchEvent("42", "task_failed", {
      taskId: "t-1",
    })) as { matched: number; runs: unknown[]; skippedByLoopGuard?: number };
    expect(result.matched).toBe(1);
    expect(result.runs).toEqual([]);
    expect(result.skippedByLoopGuard).toBe(1);
    const pair = loopGuardAutomationPair("42", "rule-1", "task_failed");
    expect(loopGuard.checkAndHit).toHaveBeenCalledWith(
      expect.objectContaining({
        sender: pair.sender,
        receiver: pair.receiver,
        scope: "automation",
      }),
    );
  });

  it("BUG-FE-05: UpdateLoopGuardConfigDto 在全局 ValidationPipe(forbidNonWhitelisted) 下放行合法配置并拦截越界/多余字段", async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });
    const meta = {
      type: "body" as const,
      metatype: UpdateLoopGuardConfigDto,
    };

    const valid = await pipe.transform(
      { windowMs: 60_000, maxTurns: 6, cooldownMs: 300_000 },
      meta,
    );
    expect(valid).toBeInstanceOf(UpdateLoopGuardConfigDto);
    expect(valid).toEqual({
      windowMs: 60_000,
      maxTurns: 6,
      cooldownMs: 300_000,
    });

    // 与 loop-guard.config.ts 同口径：windowMs>=1000、maxTurns>=1、cooldownMs>=0
    const boundary = await pipe.transform(
      { windowMs: "1000", maxTurns: "1", cooldownMs: "0" },
      meta,
    );
    expect(boundary).toEqual({
      windowMs: 1_000,
      maxTurns: 1,
      cooldownMs: 0,
    });

    await expect(
      pipe.transform({ windowMs: 999, maxTurns: 6, cooldownMs: 0 }, meta),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform({ windowMs: 60_000, maxTurns: 0, cooldownMs: 0 }, meta),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform({ windowMs: 60_000, maxTurns: 6, cooldownMs: -1 }, meta),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform(
        { windowMs: 60_000, maxTurns: 6, cooldownMs: 300_000, extra: 1 },
        meta,
      ),
    ).rejects.toThrow(BadRequestException);
  });
});
