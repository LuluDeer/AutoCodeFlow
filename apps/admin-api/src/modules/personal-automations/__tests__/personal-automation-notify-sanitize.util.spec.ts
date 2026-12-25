import {
  NOTIFY_EVENT_CIRCULAR_PLACEHOLDER,
  NOTIFY_EVENT_DEPTH_PLACEHOLDER,
  NOTIFY_EVENT_MAX_ARRAY_ITEMS,
  NOTIFY_EVENT_MAX_OBJECT_KEYS,
  NOTIFY_EVENT_MAX_STRING_LENGTH,
  NOTIFY_EVENT_UNSERIALIZABLE_PLACEHOLDER,
  sanitizePersonalAutomationEvent,
  sanitizePersonalAutomationNotify,
} from "../personal-automation-notify-sanitize.util";

/**
 * W15-4：个人自动化 notify 出站脱敏工具单测（纯函数，无仓储/审计替身）。
 *
 * 覆盖：
 *  (a) title / body / 事件嵌套路径的脱敏与稳定路径回报；
 *  (b) 无可脱敏内容时返回空 redactedFields / matchCount=0；
 *  (c) 深度 / 键数 / 数组长度 / 单串长度上限；
 *  (d) 循环引用、不可序列化对象与特殊值收敛；
 *  (e) 非对象根回落 `{}`、`__proto__` 键不污染原型。
 */

describe("sanitizePersonalAutomationNotify", () => {
  it("title 含凭据赋值：标题脱敏，事件与正文保持原样", () => {
    const result = sanitizePersonalAutomationNotify({
      title: "DB_PASSWORD=Sup3rSecret123 告警",
      body: "告警正文",
      event: { source: "manual" },
    });

    expect(result.title).toBe("DB_PASSWORD=[REDACTED] 告警");
    expect(result.body).toBe("告警正文");
    expect(result.event).toEqual({ source: "manual" });
    expect(result.redactedFields).toEqual(["title"]);
    expect(result.matchCount).toBe(1);
    expect(JSON.stringify(result)).not.toContain("Sup3rSecret123");
  });

  it("body 含 Bearer：正文脱敏并计入命中次数", () => {
    const result = sanitizePersonalAutomationNotify({
      title: "告警标题",
      body: "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig",
      event: { source: "manual" },
    });

    expect(result.title).toBe("告警标题");
    expect(result.body).toBe("Authorization: [REDACTED] [REDACTED]");
    expect(result.redactedFields).toEqual(["body"]);
    expect(result.matchCount).toBe(2);
    expect(JSON.stringify(result)).not.toContain("eyJhbGciOiJIUzI1NiJ9");
  });

  it("事件嵌套 secret：按稳定路径回报，输出结构已脱敏", () => {
    const result = sanitizePersonalAutomationNotify({
      title: "任务失败提醒",
      body: "请查看事件",
      event: {
        taskId: "task-1",
        payload: {
          error: "apiKey=sk-live-abc123",
          dsn: "postgres://app:secret@db:5432/x",
        },
      },
    });

    expect(result.event).toEqual({
      taskId: "task-1",
      payload: {
        dsn: "postgres://app:[REDACTED]@db:5432/x",
        error: "apiKey=[REDACTED]",
      },
    });
    expect(result.redactedFields).toEqual([
      "event.payload.dsn",
      "event.payload.error",
    ]);
    expect(result.matchCount).toBe(2);
    expect(JSON.stringify(result)).not.toContain("sk-live-abc123");
    expect(JSON.stringify(result)).not.toContain("app:secret@");
  });

  it("无可脱敏内容：redactedFields 为空且 matchCount=0", () => {
    const result = sanitizePersonalAutomationNotify({
      title: "任务失败提醒",
      body: "任务 nightly-etl 已失败",
      event: { taskId: "task-1", nested: { source: "manual" } },
    });

    expect(result.title).toBe("任务失败提醒");
    expect(result.body).toBe("任务 nightly-etl 已失败");
    expect(result.event).toEqual({
      taskId: "task-1",
      nested: { source: "manual" },
    });
    expect(result.redactedFields).toEqual([]);
    expect(result.matchCount).toBe(0);
  });
});

describe("sanitizePersonalAutomationEvent 结构上限与特殊值", () => {
  it("深度超限的容器整体替换为占位，边界层字符串仍可脱敏", () => {
    const tooDeep = sanitizePersonalAutomationEvent({
      l1: { l2: { l3: { l4: { l5: "apiKey=sk-live-deep-secret" } } } },
    });
    expect(tooDeep.value).toEqual({
      l1: { l2: { l3: { l4: NOTIFY_EVENT_DEPTH_PLACEHOLDER } } },
    });
    expect(tooDeep.redactedFields).toEqual([]);
    expect(tooDeep.matchCount).toBe(0);
    expect(JSON.stringify(tooDeep.value)).not.toContain("sk-live-deep-secret");

    const boundary = sanitizePersonalAutomationEvent({
      l1: { l2: { l3: { l4: "apiKey=sk-live-abc123" } } },
    });
    expect(boundary.value).toEqual({
      l1: { l2: { l3: { l4: "apiKey=[REDACTED]" } } },
    });
    expect(boundary.redactedFields).toEqual(["event.l1.l2.l3.l4"]);
    expect(boundary.matchCount).toBe(1);
  });

  it("对象键数上限：按键名排序后保留前 N 个", () => {
    const manyKeys: Record<string, unknown> = {};
    for (let i = 0; i < 60; i += 1) {
      manyKeys[`k${String(i).padStart(2, "0")}`] = i;
    }

    const result = sanitizePersonalAutomationEvent(manyKeys);
    const keys = Object.keys(result.value as Record<string, unknown>);
    expect(keys).toHaveLength(NOTIFY_EVENT_MAX_OBJECT_KEYS);
    expect(keys[0]).toBe("k00");
    expect(keys[keys.length - 1]).toBe("k49");
    expect(keys).not.toContain("k50");
    expect(result.redactedFields).toEqual([]);
  });

  it("数组长度上限：保留前 N 项，超出部分丢弃", () => {
    const result = sanitizePersonalAutomationEvent({
      items: Array.from({ length: 25 }, (_, index) => index),
    });

    const items = (result.value as { items: number[] }).items;
    expect(items).toHaveLength(NOTIFY_EVENT_MAX_ARRAY_ITEMS);
    expect(items[0]).toBe(0);
    expect(items[items.length - 1]).toBe(19);
  });

  it("字符串长度上限：先截断再脱敏，超限尾部密钥不会进入输出", () => {
    const longPlain = sanitizePersonalAutomationEvent({
      note: "x".repeat(NOTIFY_EVENT_MAX_STRING_LENGTH + 100),
    });
    expect((longPlain.value as { note: string }).note).toHaveLength(
      NOTIFY_EVENT_MAX_STRING_LENGTH,
    );
    expect(longPlain.redactedFields).toEqual([]);

    const cutSecret = sanitizePersonalAutomationEvent({
      note:
        "x".repeat(NOTIFY_EVENT_MAX_STRING_LENGTH) + "apiKey=sk-live-abc123",
    });
    const note = (cutSecret.value as { note: string }).note;
    expect(note).toHaveLength(NOTIFY_EVENT_MAX_STRING_LENGTH);
    expect(note).not.toContain("sk-live-abc123");
    expect(cutSecret.redactedFields).toEqual([]);
    expect(cutSecret.matchCount).toBe(0);
  });

  it("循环引用与共享引用：重复容器替换为占位，不无限展开", () => {
    const shared = { token: "apiKey=sk-live-abc123" };
    const cyclic: Record<string, unknown> = { first: shared, second: shared };
    cyclic.self = cyclic;

    const result = sanitizePersonalAutomationEvent(cyclic);
    expect(result.value).toEqual({
      first: { token: "apiKey=[REDACTED]" },
      second: NOTIFY_EVENT_CIRCULAR_PLACEHOLDER,
      self: NOTIFY_EVENT_CIRCULAR_PLACEHOLDER,
    });
    expect(result.redactedFields).toEqual(["event.first.token"]);
    expect(result.matchCount).toBe(1);
  });

  it("不可序列化对象与特殊值：占位 / null / 省略，且不抛错", () => {
    const hostile = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("ownKeys boom");
        },
      },
    );
    const withGetter: Record<string, unknown> = { ok: "safe" };
    Object.defineProperty(withGetter, "boom", {
      enumerable: true,
      get() {
        throw new Error("getter boom");
      },
    });

    const result = sanitizePersonalAutomationEvent({
      hostile,
      withGetter,
      at: new Date("2026-12-25T00:00:00Z"),
      badDate: new Date("bad"),
      nan: Number.NaN,
      inf: Number.POSITIVE_INFINITY,
      undef: undefined,
      fn: () => 1,
      sym: Symbol("s"),
      big: BigInt("12345678901234567890"),
      arr: [1, undefined, () => 1, Symbol("s"), Number.NaN],
    });

    expect(result.value).toEqual({
      hostile: NOTIFY_EVENT_UNSERIALIZABLE_PLACEHOLDER,
      withGetter: { ok: "safe" },
      at: "2026-12-25T00:00:00.000Z",
      badDate: null,
      nan: null,
      inf: null,
      big: "12345678901234567890",
      arr: [1, null, null, null, null],
    });
    expect(result.redactedFields).toEqual([]);
  });
});

describe("sanitizePersonalAutomationNotify 根值回落与原型安全", () => {
  it("事件根不是对象：回落为 {}（根字符串仍计入 event 路径脱敏）", () => {
    const stringRoot = sanitizePersonalAutomationNotify({
      title: "标题",
      body: "正文",
      event: "apiKey=sk-live-abc123",
    });
    expect(stringRoot.event).toEqual({});
    expect(stringRoot.redactedFields).toEqual(["event"]);
    expect(stringRoot.matchCount).toBe(1);

    const nullRoot = sanitizePersonalAutomationNotify({
      title: "标题",
      body: "正文",
      event: null,
    });
    expect(nullRoot.event).toEqual({});
    expect(nullRoot.redactedFields).toEqual([]);
    expect(nullRoot.matchCount).toBe(0);

    const arrayRoot = sanitizePersonalAutomationNotify({
      title: "标题",
      body: "正文",
      event: [1, 2],
    });
    expect(arrayRoot.event).toEqual({});
    expect(arrayRoot.redactedFields).toEqual([]);
  });

  it("__proto__ 键按自有属性处理：脱敏生效且不污染原型链", () => {
    const polluted = JSON.parse(
      '{"__proto__":{"token":"apiKey=sk-live-abc123"},"safe":"ok"}',
    ) as Record<string, unknown>;

    const result = sanitizePersonalAutomationEvent(polluted);
    expect(Object.getPrototypeOf(result.value)).toBe(Object.prototype);
    expect(
      Object.prototype.hasOwnProperty.call(result.value, "__proto__"),
    ).toBe(true);

    const record = result.value as Record<string, unknown>;
    expect(record["__proto__"]).toEqual({ token: "apiKey=[REDACTED]" });
    expect(record.safe).toBe("ok");
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
    expect(result.redactedFields).toEqual(["event.__proto__.token"]);
    expect(result.matchCount).toBe(1);
  });
});
