/**
 * R7：digest `recordFailure` 单 Lua 写窗的定向验收。
 *
 * 覆盖：
 * - 每条失败只发 **1 次 EVAL**，且不直接调用 hsetnx/hget/expire/hincrby/hset
 *   （反证：退回 9 条命令时 evalCalls=0、directCalls 非空 ⇒ 本组红）；
 * - 语义表驱动 6 组：首次建窗、同原因累加、不同原因分桶、lastError 截断、
 *   ctx 路由快照、旧版本遗留孤儿窗接管；
 * - TTL 语义：每次记录都刷新为 ceil(window×2/1000) 秒（滑动 TTL）；
 * - 字段名：start/firstSeen/lastSeen/count/r:<reason>/ctx/lastError/lastExecutionId；
 * - 返回 {opened,count}：opened 决定是否挂 flush 定时器（首次/孤儿窗为 true）。
 *
 * 替身是“只接受 EVAL”的严格实现：任何直接 Redis 命令都会记录并抛错，防止
 * 生产代码悄悄退回多命令序列而测试仍然全绿。
 */
import { ConfigService } from "@nestjs/config";
import {
  DIGEST_KEY_PREFIX,
  DigestFailureRecord,
  DigestRedisClient,
  NotificationDigestService,
} from "../notification-digest.service";
import { NotificationService } from "../notification.service";

const WINDOW_MINUTES = 10;
const NOW = 1_700_000_000_000;
const KEY = `${DIGEST_KEY_PREFIX}t1`;

/** 只允许 EVAL 的严格 Redis 替身；直接命令一律记录 + 抛错。 */
class LuaOnlyRedis implements DigestRedisClient {
  readonly store = new Map<string, Map<string, string>>();
  readonly ttlSeconds = new Map<string, number>();
  readonly directCalls: string[] = [];
  readonly scripts: string[] = [];
  evalCalls = 0;

  constructor(seed?: Record<string, Record<string, string>>) {
    for (const [key, fields] of Object.entries(seed ?? {})) {
      this.store.set(key, new Map(Object.entries(fields)));
    }
  }

  private rejectDirect(name: string): never {
    this.directCalls.push(name);
    throw new Error(
      `direct Redis command ${name} is forbidden (must use EVAL)`,
    );
  }

  hsetnx(): Promise<number> {
    return this.rejectDirect("hsetnx");
  }
  hincrby(): Promise<number> {
    return this.rejectDirect("hincrby");
  }
  hset(): Promise<number> {
    return this.rejectDirect("hset");
  }
  hget(): Promise<string | null> {
    return this.rejectDirect("hget");
  }
  expire(): Promise<number> {
    return this.rejectDirect("expire");
  }
  hgetall(): Promise<Record<string, string>> {
    return this.rejectDirect("hgetall");
  }
  del(): Promise<number> {
    return this.rejectDirect("del");
  }

  async eval(
    script: string,
    numKeys: number,
    ...args: Array<string | number>
  ): Promise<unknown> {
    this.evalCalls += 1;
    this.scripts.push(script);
    if (numKeys !== 1) throw new Error(`expected numKeys=1, got ${numKeys}`);
    if (!script.includes("HSETNX")) {
      throw new Error("unexpected Lua script in recordFailure");
    }
    const key = String(args[0]);
    const [, now, ttl, reasonField, ctxJson, lastError, lastExecId] = args;
    let fields = this.store.get(key);
    if (!fields) {
      fields = new Map();
      this.store.set(key, fields);
    }
    const opened = fields.has("start") ? 0 : 1;
    if (opened === 1) {
      fields.set("start", String(now));
      fields.set("firstSeen", String(now));
    }
    fields.set("lastSeen", String(now));
    this.ttlSeconds.set(key, Number(ttl));
    const count = (parseInt(fields.get("count") ?? "0", 10) || 0) + 1;
    fields.set("count", String(count));
    const reasonKey = String(reasonField);
    fields.set(
      reasonKey,
      String((parseInt(fields.get(reasonKey) ?? "0", 10) || 0) + 1),
    );
    fields.set("ctx", String(ctxJson));
    fields.set("lastError", String(lastError));
    fields.set("lastExecutionId", String(lastExecId));
    return [opened, count];
  }
}

const rec = (
  overrides: Partial<DigestFailureRecord> = {},
): DigestFailureRecord => ({
  taskId: "t1",
  taskName: "nightly-etl",
  failureReason: "script_error",
  errorSummary: "script_error: boom",
  executionId: "e1",
  alarmEmail: "ops@example.com",
  alarmChannels: ["email"],
  runbook: null,
  applicationId: "app-1",
  ...overrides,
});

const build = (
  redis: LuaOnlyRedis,
): {
  service: NotificationDigestService;
  notificationService: { notifyFailureWithConfig: jest.Mock };
} => {
  const notificationService = {
    notifyFailureWithConfig: jest.fn().mockResolvedValue(undefined),
  };
  const service = new NotificationDigestService(
    notificationService as unknown as NotificationService,
    {
      get: (key: string) =>
        key === "notification.failureDigestMinutes"
          ? WINDOW_MINUTES
          : undefined,
    } as unknown as ConfigService,
    undefined,
  );
  service.setRedisClientForTesting(redis);
  return { service, notificationService };
};

const timersOf = (service: NotificationDigestService) =>
  (service as unknown as { timers: Map<string, unknown> }).timers;

describe("NotificationDigestService recordFailure 单 Lua 写窗（R7）", () => {
  beforeEach(() => {
    jest.spyOn(Date, "now").mockReturnValue(NOW);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("每条失败只发 1 次 EVAL，直接 Redis 命令 0 次（9 次串行往返的反证）", async () => {
    const redis = new LuaOnlyRedis();
    const { service } = build(redis);

    await expect(service.recordFailure(rec())).resolves.toBe("aggregated");
    expect(redis.evalCalls).toBe(1);
    expect(redis.directCalls).toEqual([]);
    // 钉生产脚本本体：不是「测试替身自己算对」，而是生产真正下发的脚本
    // 含全部语义命令与字段，且以 {opened,count} 返回。
    const script = redis.scripts[0];
    for (const fragment of [
      "HSETNX",
      "'start'",
      "'firstSeen'",
      "'lastSeen'",
      "EXPIRE",
      "HINCRBY",
      "'count'",
      "ARGV[3]",
      "'ctx'",
      "'lastError'",
      "'lastExecutionId'",
      "return {opened, count}",
    ]) {
      expect(script).toContain(fragment);
    }

    await expect(
      service.recordFailure(
        rec({ failureReason: "timeout", executionId: "e2" }),
      ),
    ).resolves.toBe("aggregated");
    expect(redis.evalCalls).toBe(2);
    expect(redis.directCalls).toEqual([]);

    await service.onModuleDestroy();
  });

  interface TableRow {
    name: string;
    seed?: Record<string, string>;
    record?: Partial<DigestFailureRecord>;
    expect: {
      opened: boolean;
      count: number;
      start: string;
      firstSeen: string;
      lastSeen: string;
      reasonFields: Record<string, string>;
      lastError: string;
      lastExecutionId: string;
      ctx?: Record<string, unknown>;
    };
  }

  const rows: TableRow[] = [
    {
      name: "首次记录：建 key + start/firstSeen/lastSeen + count=1 + TTL",
      expect: {
        opened: true,
        count: 1,
        start: String(NOW),
        firstSeen: String(NOW),
        lastSeen: String(NOW),
        reasonFields: { "r:script_error": "1" },
        lastError: "script_error: boom",
        lastExecutionId: "e1",
        ctx: {
          taskName: "nightly-etl",
          alarmEmail: "ops@example.com",
          alarmChannels: ["email"],
          runbook: null,
          applicationId: "app-1",
        },
      },
    },
    {
      name: "同原因第二条：start 保持首条时间、lastSeen 刷新、count 与原因计数各 +1",
      seed: {
        start: "1000",
        firstSeen: "1000",
        lastSeen: "1000",
        count: "1",
        "r:script_error": "1",
        ctx: "{}",
        lastError: "old",
        lastExecutionId: "e0",
      },
      record: { executionId: "e2" },
      expect: {
        opened: false,
        count: 2,
        start: "1000",
        firstSeen: "1000",
        lastSeen: String(NOW),
        reasonFields: { "r:script_error": "2" },
        lastError: "script_error: boom",
        lastExecutionId: "e2",
      },
    },
    {
      name: "不同原因：各自分桶、总 count 累加",
      seed: {
        start: "1000",
        firstSeen: "1000",
        count: "1",
        "r:timeout": "1",
      },
      record: { failureReason: "script_error", executionId: "e2" },
      expect: {
        opened: false,
        count: 2,
        start: "1000",
        firstSeen: "1000",
        lastSeen: String(NOW),
        reasonFields: { "r:timeout": "1", "r:script_error": "1" },
        lastError: "script_error: boom",
        lastExecutionId: "e2",
      },
    },
    {
      name: "lastError 截断 500 字符（窗口字段不因超长错误膨胀）",
      record: { errorSummary: "x".repeat(600), executionId: "e3" },
      expect: {
        opened: true,
        count: 1,
        start: String(NOW),
        firstSeen: String(NOW),
        lastSeen: String(NOW),
        reasonFields: { "r:script_error": "1" },
        lastError: "x".repeat(500),
        lastExecutionId: "e3",
      },
    },
    {
      name: "ctx 路由快照逐字段落盘（taskName/alarmEmail/alarmChannels/runbook/applicationId）",
      record: {
        taskName: "report-job",
        alarmEmail: "oncall@example.com",
        alarmChannels: ["email", "webhook"],
        runbook: "runbooks/report.md",
        applicationId: "app-9",
      },
      expect: {
        opened: true,
        count: 1,
        start: String(NOW),
        firstSeen: String(NOW),
        lastSeen: String(NOW),
        reasonFields: { "r:script_error": "1" },
        lastError: "script_error: boom",
        lastExecutionId: "e1",
        ctx: {
          taskName: "report-job",
          alarmEmail: "oncall@example.com",
          alarmChannels: ["email", "webhook"],
          runbook: "runbooks/report.md",
          applicationId: "app-9",
        },
      },
    },
    {
      name: "旧版本遗留孤儿窗（有 count/ctx、无 start）被 HSETNX 补 start 接管",
      seed: {
        count: "2",
        ctx: JSON.stringify({ taskName: "nightly-etl" }),
        lastError: "prior",
        lastExecutionId: "e-prior",
      },
      record: { executionId: "e4" },
      expect: {
        opened: true,
        count: 3,
        start: String(NOW),
        firstSeen: String(NOW),
        lastSeen: String(NOW),
        reasonFields: { "r:script_error": "1" },
        lastError: "script_error: boom",
        lastExecutionId: "e4",
      },
    },
  ];

  it.each(rows)("$name", async (row) => {
    const redis = new LuaOnlyRedis(row.seed ? { [KEY]: row.seed } : undefined);
    const { service } = build(redis);

    await expect(service.recordFailure(rec(row.record))).resolves.toBe(
      "aggregated",
    );

    expect(redis.evalCalls).toBe(1);
    expect(redis.directCalls).toEqual([]);
    const fields = redis.store.get(KEY)!;
    expect(fields.get("start")).toBe(row.expect.start);
    expect(fields.get("firstSeen")).toBe(row.expect.firstSeen);
    expect(fields.get("lastSeen")).toBe(row.expect.lastSeen);
    expect(fields.get("count")).toBe(String(row.expect.count));
    for (const [field, value] of Object.entries(row.expect.reasonFields)) {
      expect(fields.get(field)).toBe(value);
    }
    expect(fields.get("lastError")).toBe(row.expect.lastError);
    expect(fields.get("lastExecutionId")).toBe(row.expect.lastExecutionId);
    if (row.expect.ctx) {
      expect(JSON.parse(fields.get("ctx") ?? "{}")).toEqual(row.expect.ctx);
    }
    // TTL 语义：每次 record 都刷新为 ceil(windowMs*2/1000) 秒。
    expect(redis.ttlSeconds.get(KEY)).toBe(
      Math.ceil((WINDOW_MINUTES * 60_000 * 2) / 1000),
    );
    // 返回值 opened：首次/孤儿窗挂 flush 定时器；健康窗不重复挂。
    expect(timersOf(service).has("t1")).toBe(row.expect.opened);

    await service.onModuleDestroy();
  });
});
