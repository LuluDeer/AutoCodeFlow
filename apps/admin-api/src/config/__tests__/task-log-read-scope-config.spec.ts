import configuration, { parseTaskLogReadSunset } from "../configuration";

/**
 * E-02（D-33 / D-34）：`taskScope.read` / `taskScope.readSunset` 的配置解析。
 *
 * 验证级别：**单测 / 内存**（直接调用 configuration 工厂，不启进程）。
 *
 * 这里钉住两件容易漂移的事：
 * ① 档位归一：只有字面量 `owner` 收紧，其余一律 `compat`（默认档）——
 *    与 `resolveTaskLogReadMode` 的消费侧归一逐字同构；
 * ② SUNSET 解析：合法 ISO 日期/日期时间归一成 UTC ISO；非法值**不抛错**、
 *    按未配置处理并 warn（手滑日期不得让控制面起不来）。
 */
describe("E-02 · taskScope.read / readSunset 配置", () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ["TASK_LOG_READ_SCOPE", "TASK_LOG_READ_SCOPE_SUNSET"]) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of ["TASK_LOG_READ_SCOPE", "TASK_LOG_READ_SCOPE_SUNSET"]) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it("默认（未设置）：read=compat、readSunset=undefined（逐字节保持现状）", () => {
    const cfg = configuration() as {
      taskScope: { read: string; readSunset?: string };
    };
    expect(cfg.taskScope.read).toBe("compat");
    expect(cfg.taskScope.readSunset).toBeUndefined();
  });

  it("TASK_LOG_READ_SCOPE=owner：收紧档生效", () => {
    process.env.TASK_LOG_READ_SCOPE = "owner";
    const cfg = configuration() as { taskScope: { read: string } };
    expect(cfg.taskScope.read).toBe("owner");
  });

  it("非法档位（大小写/拼写错）回落 compat（Joi 会在真实启动时拒绝，这里是纵深防御）", () => {
    for (const raw of ["OWNER", "any", "strict"]) {
      process.env.TASK_LOG_READ_SCOPE = raw;
      const cfg = configuration() as { taskScope: { read: string } };
      expect(cfg.taskScope.read).toBe("compat");
    }
  });

  it("SUNSET：日期 / 带时区日期时间归一成 UTC ISO", () => {
    process.env.TASK_LOG_READ_SCOPE_SUNSET = "2026-12-31";
    expect(
      (configuration() as { taskScope: { readSunset?: string } }).taskScope
        .readSunset,
    ).toBe("2026-12-31T00:00:00.000Z");

    process.env.TASK_LOG_READ_SCOPE_SUNSET = "2026-12-31T23:59:59+08:00";
    expect(
      (configuration() as { taskScope: { readSunset?: string } }).taskScope
        .readSunset,
    ).toBe("2026-12-31T15:59:59.000Z");
  });

  it("SUNSET 非法：按未配置处理 + warn（不抛错、不阻断启动）", () => {
    const warn = jest
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    try {
      for (const raw of [
        "2026-02-31",
        "tomorrow",
        "2026-13-01",
        "2026-12-31T25:00:00Z",
      ]) {
        expect(parseTaskLogReadSunset(raw)).toBeUndefined();
      }
      expect(warn).toHaveBeenCalled();
      expect(String(warn.mock.calls[0][0])).toContain(
        "TASK_LOG_READ_SCOPE_SUNSET",
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("SUNSET 空串 / 纯空白：视为未配置且不 warn", () => {
    const warn = jest
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    try {
      expect(parseTaskLogReadSunset(undefined)).toBeUndefined();
      expect(parseTaskLogReadSunset("")).toBeUndefined();
      expect(parseTaskLogReadSunset("   ")).toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
