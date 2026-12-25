/**
 * W17-3：A2A / 个人自动化回环防护（第 2 级：内存替身单测）。
 *
 * 只验证纯函数、checkAndHit 的判定映射与审计 detail 脱敏、两个接入点的
 * 「拒绝即短路」；真实 PostgreSQL 的 ON CONFLICT 原子性属第 3 级，另行验收。
 */
import { A2aTaskService } from "../../a2a/a2a-task.service";
import { PersonalAutomationsService } from "../../personal-automations/personal-automations.service";
import {
  LOOP_GUARD_DEFAULT_CONFIG,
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
});
