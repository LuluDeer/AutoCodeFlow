import {
  SUBAGENT_MAX_CONCURRENT_DEFAULT,
  SUBAGENT_TIMEOUT_MS_DEFAULT,
  resolveSubagentPolicy,
} from "../subagent-policy";

function configOf(values: Record<string, unknown>): {
  get: (key: string) => unknown;
} {
  return { get: (key: string) => values[key] };
}

describe("resolveSubagentPolicy · W18 子代理策略解析", () => {
  it("无 ConfigService / 无配置：回落导出默认值", () => {
    expect(resolveSubagentPolicy(null)).toEqual({
      maxConcurrent: SUBAGENT_MAX_CONCURRENT_DEFAULT,
      timeoutMs: SUBAGENT_TIMEOUT_MS_DEFAULT,
    });
    expect(resolveSubagentPolicy(undefined)).toEqual({
      maxConcurrent: 5,
      timeoutMs: 900000,
    });
    expect(resolveSubagentPolicy(configOf({}) as never)).toEqual({
      maxConcurrent: 5,
      timeoutMs: 900000,
    });
  });

  it("读取 agent.subagent.maxConcurrent / agent.subagent.timeoutMs", () => {
    expect(
      resolveSubagentPolicy(
        configOf({
          "agent.subagent.maxConcurrent": 8,
          "agent.subagent.timeoutMs": 60000,
        }) as never,
      ),
    ).toEqual({ maxConcurrent: 8, timeoutMs: 60000 });
  });

  it("NaN / <=0 / 空串 回落默认", () => {
    for (const bad of [Number.NaN, 0, -1, "", "abc", null]) {
      expect(
        resolveSubagentPolicy(
          configOf({
            "agent.subagent.maxConcurrent": bad,
            "agent.subagent.timeoutMs": bad,
          }) as never,
        ),
      ).toEqual({
        maxConcurrent: SUBAGENT_MAX_CONCURRENT_DEFAULT,
        timeoutMs: SUBAGENT_TIMEOUT_MS_DEFAULT,
      });
    }
  });

  it("越界 clamp：并发 1..50、超时 1000..86400000", () => {
    expect(
      resolveSubagentPolicy(
        configOf({
          "agent.subagent.maxConcurrent": 999,
          "agent.subagent.timeoutMs": 999999999999,
        }) as never,
      ),
    ).toEqual({ maxConcurrent: 50, timeoutMs: 86400000 });
    expect(
      resolveSubagentPolicy(
        configOf({
          "agent.subagent.maxConcurrent": 0.5,
          "agent.subagent.timeoutMs": 1,
        }) as never,
      ),
    ).toEqual({ maxConcurrent: 1, timeoutMs: 1000 });
  });
});
