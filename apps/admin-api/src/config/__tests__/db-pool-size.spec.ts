/**
 * DB_POOL_SIZE 最小值 = 2 的契约（fail-fast 面）。
 *
 * 背景：`SystemConfigService.withAdvisoryLock` 会从连接池独占 1 条连接持
 * `pg_advisory_lock`，锁内回调的写（AI provider 注册表 upsert）还要再借 1 条
 * 池连接。pool=1 ⇒ 客户端连接池自锁（无 acquire timeout 时永久挂起；默认
 * connectionTimeoutMillis=5000 下约 5s 报 timeout）。此处钉住两处 fail-fast：
 *   ① `app.module.ts` 的 Joi `DB_POOL_SIZE_SCHEMA`（Nest ConfigModule 启动校验）；
 *   ② `configuration.ts` 的 `resolveDbPoolSize`（配置工厂兜底，防直接调用绕过）。
 *
 * 真实 PG 侧的连接占用证据见
 * `modules/config/__tests__/config.advisory-lock.real-pg.spec.ts`（无 DB_HOST 自动 skip）。
 */
import { DB_POOL_SIZE_SCHEMA } from "../../app.module";
import configuration, { resolveDbPoolSize } from "../configuration";

describe("DB_POOL_SIZE >= 2 fail-fast（advisory lock 连接占用模型）", () => {
  const original = process.env.DB_POOL_SIZE;

  afterEach(() => {
    if (original === undefined) delete process.env.DB_POOL_SIZE;
    else process.env.DB_POOL_SIZE = original;
  });

  it("未设置时默认 20（既有行为不变）", () => {
    delete process.env.DB_POOL_SIZE;
    expect(resolveDbPoolSize(undefined)).toBe(20);
    expect(configuration().database.poolSize).toBe(20);
  });

  it("接受 2 与更大的整数", () => {
    expect(resolveDbPoolSize("2")).toBe(2);
    expect(resolveDbPoolSize("20")).toBe(20);
  });

  it.each(["1", "0", "-1", "abc"])(
    "拒绝非法/不足的 DB_POOL_SIZE=%s，并给出可操作原因",
    (raw) => {
      expect(() => resolveDbPoolSize(raw)).toThrow(/DB_POOL_SIZE 必须 ≥ 2/);
      expect(() => resolveDbPoolSize(raw)).toThrow(/advisory lock/);
    },
  );

  it("configuration() 在 DB_POOL_SIZE=1 时启动期抛错（不经 DataSource）", () => {
    process.env.DB_POOL_SIZE = "1";
    expect(() => configuration()).toThrow(/DB_POOL_SIZE 必须 ≥ 2/);
  });

  describe("Joi DB_POOL_SIZE_SCHEMA（ConfigModule 启动校验的同一对象）", () => {
    it("rejects 1 with an actionable message", () => {
      const result = DB_POOL_SIZE_SCHEMA.validate(1);
      expect(result.error).toBeDefined();
      expect(result.error!.message).toMatch(/DB_POOL_SIZE 必须 ≥ 2/);
      expect(result.error!.message).toMatch(/advisory lock/);
    });

    it("rejects 0 / negative / non-integer", () => {
      for (const value of [0, -1, 1.5]) {
        expect(DB_POOL_SIZE_SCHEMA.validate(value).error).toBeDefined();
      }
    });

    it("accepts 2 and defaults to 20 when unset", () => {
      expect(DB_POOL_SIZE_SCHEMA.validate(2).value).toBe(2);
      expect(DB_POOL_SIZE_SCHEMA.validate(undefined).value).toBe(20);
    });
  });
});
