/**
 * R288：NODE_HEARTBEAT_TIMEOUT_MS 的配置收敛契约。
 *
 * 钉住「Joi 启动期裁决」与「resolver 运行期兜底」的分工：
 *   · Joi（供 ConfigModule 的同一导出对象）：缺省 180s，显式值必须落在
 *     [30s, 1h]，越界/非整数一律 fail-fast；
 *   · resolveNodeHeartbeatTimeoutMs（sweep service）：对绕过 ConfigModule 的
 *     stand-alone 装配做 clamp + fallback，数值与 Joi 同范围、同默认。
 */
import { NODE_HEARTBEAT_TIMEOUT_MS_SCHEMA } from "../../app.module";
import {
  NODE_HEARTBEAT_TIMEOUT_MS_DEFAULT,
  NODE_HEARTBEAT_TIMEOUT_MS_MAX,
  NODE_HEARTBEAT_TIMEOUT_MS_MIN,
  resolveNodeHeartbeatTimeoutMs,
} from "../../modules/node/node-heartbeat-sweep.service";

describe("NODE_HEARTBEAT_TIMEOUT_MS：Joi 注册面 + resolver 分工", () => {
  it("常量与 Joi 默认值三方同源（Joi / resolver / 导出常量）", () => {
    expect(NODE_HEARTBEAT_TIMEOUT_MS_SCHEMA.validate(undefined).value).toBe(
      NODE_HEARTBEAT_TIMEOUT_MS_DEFAULT,
    );
    expect(NODE_HEARTBEAT_TIMEOUT_MS_DEFAULT).toBe(180_000);
    expect(NODE_HEARTBEAT_TIMEOUT_MS_MIN).toBe(30_000);
    expect(NODE_HEARTBEAT_TIMEOUT_MS_MAX).toBe(3_600_000);
  });

  it.each([
    ["lower bound", NODE_HEARTBEAT_TIMEOUT_MS_MIN],
    ["upper bound", NODE_HEARTBEAT_TIMEOUT_MS_MAX],
    ["mid range", 120_000],
    ["default", NODE_HEARTBEAT_TIMEOUT_MS_DEFAULT],
  ])("合法值：%s 原样接受", (_label, value) => {
    const result = NODE_HEARTBEAT_TIMEOUT_MS_SCHEMA.validate(value);
    expect(result.error).toBeUndefined();
    expect(result.value).toBe(value);
  });

  it.each([
    ["too low", 29_999],
    ["too high", 3_600_001],
    ["negative", -1],
    ["fractional", 45_000.5],
    ["non-numeric", "abc"],
  ])("越界值：%s 启动期 reject（fail-fast）", (_label, value) => {
    expect(
      NODE_HEARTBEAT_TIMEOUT_MS_SCHEMA.validate(value).error,
    ).toBeDefined();
  });

  it("缺省回落默认：Joi 与 resolver 结论一致", () => {
    expect(NODE_HEARTBEAT_TIMEOUT_MS_SCHEMA.validate(undefined).value).toBe(
      resolveNodeHeartbeatTimeoutMs(null),
    );
    expect(NODE_HEARTBEAT_TIMEOUT_MS_SCHEMA.validate(undefined).value).toBe(
      resolveNodeHeartbeatTimeoutMs({ get: () => undefined } as never),
    );
  });

  it("越界时分工：Joi 拒绝、resolver clamp（仅绕过 ConfigModule 的兜底）", () => {
    for (const raw of [1_000, 3_600_001]) {
      expect(
        NODE_HEARTBEAT_TIMEOUT_MS_SCHEMA.validate(raw).error,
      ).toBeDefined();
      expect(resolveNodeHeartbeatTimeoutMs({ get: () => raw } as never)).toBe(
        raw < NODE_HEARTBEAT_TIMEOUT_MS_MIN
          ? NODE_HEARTBEAT_TIMEOUT_MS_MIN
          : NODE_HEARTBEAT_TIMEOUT_MS_MAX,
      );
    }
  });
});
