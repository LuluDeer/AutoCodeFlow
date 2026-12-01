import { AgentController } from "../agent.controller";
import {
  AGENT_TRIGGER_CRON_CONFIG_KEY,
  parseCronEnabled,
} from "../trigger/agent-trigger.service";

/**
 * GET/PUT /agent/trigger-config：中台配置优先、env 兜底、写面带审计 options。
 */
function harness(opts?: {
  /** DB 里该键的 value；undefined=缺键（findOne 抛 CONFIG_ITEM_NOT_FOUND） */
  dbValue?: string;
  dbThrows?: boolean;
  /** 不注入 systemConfig（模拟生产装配缺席） */
  noSystemConfig?: boolean;
  envCronEnabled?: boolean;
}) {
  const systemConfig = opts?.noSystemConfig
    ? null
    : {
        findOne: jest.fn(async (key: string) => {
          if (opts?.dbThrows) throw new Error("db down");
          if (opts?.dbValue === undefined) {
            throw new Error(`CONFIG_ITEM_NOT_FOUND: ${key}`);
          }
          return { key, value: opts.dbValue };
        }),
        upsert: jest.fn(async () => ({})),
      };
  const config = {
    get: jest.fn((key: string) =>
      key === AGENT_TRIGGER_CRON_CONFIG_KEY ? opts?.envCronEnabled : undefined,
    ),
  };
  // AgentController 构造参数很多且都 @Optional 尾参：前 4 个是必需位，
  // 之后第 5 个 config、第 10 个 systemConfig（按声明顺序补齐占位）。
  const ctl = new AgentController(
    {} as never, // sessions
    {} as never, // budget
    {} as never, // approvals
    {} as never, // queue
    config as never, // config (5th param)
    null, // backlog
    null, // queueStall
    null, // queueIdle
    null, // inbox
    systemConfig as never, // systemConfig (10th param)
  );
  return { ctl, systemConfig, config };
}

describe("AgentController · 定时巡检开关读面", () => {
  it("DB 有键 'false' → source=database, cronEnabled=false", async () => {
    const h = harness({ dbValue: "false", envCronEnabled: true });
    const out = await h.ctl.getTriggerConfig();
    expect(out).toEqual({
      cronEnabled: false,
      source: "database",
      cron: "0 5 * * * *",
    });
  });

  it("DB 有键 'true' → source=database, cronEnabled=true", async () => {
    const h = harness({ dbValue: "true", envCronEnabled: false });
    expect(await h.ctl.getTriggerConfig()).toEqual({
      cronEnabled: true,
      source: "database",
      cron: "0 5 * * * *",
    });
  });

  it.each(["MISSING" as const, "THROW" as const])(
    "DB %s → source=environment，回落 env",
    async (mode) => {
      const h = harness({
        envCronEnabled: false,
        ...(mode === "MISSING" ? {} : { dbThrows: true }),
      });
      expect(await h.ctl.getTriggerConfig()).toEqual({
        cronEnabled: false,
        source: "environment",
        cron: "0 5 * * * *",
      });
    },
  );

  it("systemConfig 缺席 → source=environment，回落 env（默认开）", async () => {
    const h = harness({ noSystemConfig: true });
    expect(await h.ctl.getTriggerConfig()).toEqual({
      cronEnabled: true,
      source: "environment",
      cron: "0 5 * * * *",
    });
  });
});

describe("AgentController · 定时巡检开关写面", () => {
  const user = { id: 7, username: "admin" } as never;
  const req = { ip: "127.0.0.1" } as never;

  it("PUT cronEnabled=false → upsert 正确 payload + 审计 options，回 {ok:true}", async () => {
    const h = harness({ dbValue: "true" });
    const out = await h.ctl.putTriggerConfig(
      { cronEnabled: false },
      user,
      req,
    );
    expect(out).toEqual({ ok: true, cronEnabled: false });
    expect(h.systemConfig!.upsert).toHaveBeenCalledWith(
      {
        key: "agent.trigger.cronEnabled",
        value: "false",
        valueType: "boolean",
        description: "定时环境巡检开关",
      },
      { userId: 7, username: "admin", ipAddress: "127.0.0.1" },
    );
  });

  it("PUT cronEnabled=true → value='true'", async () => {
    const h = harness({ dbValue: "false" });
    await h.ctl.putTriggerConfig({ cronEnabled: true }, user, req);
    expect(h.systemConfig!.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ value: "true", valueType: "boolean" }),
      expect.anything(),
    );
  });

  it("systemConfig 缺席 → 抛 DEPENDENCY_UNAVAILABLE，不静默成功", async () => {
    const h = harness({ noSystemConfig: true });
    await expect(
      h.ctl.putTriggerConfig({ cronEnabled: false }, user, req),
    ).rejects.toMatchObject({ status: 503 });
  });
});

describe("parseCronEnabled · DB value 解析口径", () => {
  it("只认 'false'/'true'（含大小写/空白），其余回落 fallback", () => {
    expect(parseCronEnabled("false", true)).toBe(false);
    expect(parseCronEnabled(" TRUE ", false)).toBe(true);
    expect(parseCronEnabled("garbage", true)).toBe(true);
    expect(parseCronEnabled(null, false)).toBe(false);
    expect(parseCronEnabled(undefined, true)).toBe(true);
  });
});
