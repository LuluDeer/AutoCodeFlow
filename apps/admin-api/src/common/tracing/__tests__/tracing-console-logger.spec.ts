import { Logger } from "@nestjs/common";
import { ConsoleLogger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  TracingConsoleLogger,
  resolveLogLevels,
} from "../tracing-console-logger";
import {
  getRequestTraceId,
  runWithRequestTraceId,
} from "../request-trace.context";
import { TracingService } from "../tracing.service";

type JsonLog = Record<string, unknown>;

function jsonOf(
  logger: ConsoleLogger,
  message: unknown,
  options: Record<string, unknown>,
): JsonLog {
  return (logger as any).getJsonLogObject(message, options);
}

function makeLogger(
  logLevels: string[] = ["log", "warn", "error"],
): ConsoleLogger {
  return new TracingConsoleLogger("Bootstrap", {
    json: true,
    colors: false,
    logLevels: logLevels as any,
  });
}

describe("TracingConsoleLogger 请求 traceId 字段（F4）", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("ALS 上下文中 JSON 对象含顶层 traceId；上下文外没有该字段", () => {
    const logger = makeLogger();
    const options = { context: "Bootstrap", logLevel: "log" };

    const outside = jsonOf(logger, "hello", options);
    expect(Object.keys(outside)).toEqual([
      "level",
      "pid",
      "timestamp",
      "message",
      "context",
    ]);
    expect(outside).not.toHaveProperty("traceId");

    const inside = runWithRequestTraceId("req-abc", () =>
      jsonOf(logger, "hello", options),
    );
    expect(inside).toMatchObject({
      level: "log",
      pid: process.pid,
      message: "hello",
      context: "Bootstrap",
      traceId: "req-abc",
    });
    expect(typeof inside.timestamp).toBe("number");
    expect(Object.keys(inside)).toEqual([
      "level",
      "pid",
      "timestamp",
      "message",
      "context",
      "traceId",
    ]);
  });

  it("无请求上下文时与父类 ConsoleLogger 的 JSON 形状/字段完全一致（含 stack/params）", () => {
    const base = new ConsoleLogger("Bootstrap", { json: true, colors: false });
    const traced = makeLogger(["error"]);
    const options = {
      context: "Bootstrap",
      logLevel: "error",
      errorStack: "Error: boom\n    at test",
      params: { executionId: "e1" },
    };

    const baseObj = jsonOf(base, "boom", options);
    const tracedObj = jsonOf(traced, "boom", options);
    expect(Object.keys(tracedObj)).toEqual(Object.keys(baseObj));
    const { timestamp: baseTs, ...baseRest } = baseObj;
    const { timestamp: tracedTs, ...tracedRest } = tracedObj;
    expect(typeof baseTs).toBe("number");
    expect(typeof tracedTs).toBe("number");
    expect(tracedRest).toEqual(baseRest);
    expect(tracedObj).toMatchObject({
      level: "error",
      pid: process.pid,
      message: "boom",
      context: "Bootstrap",
      stack: "Error: boom\n    at test",
    });
    expect(tracedObj).not.toHaveProperty("traceId");
  });

  it("实际 json:true 输出为单行 JSON，带 traceId 且 logLevels 过滤保持原样", () => {
    const logger = makeLogger(["warn"]);
    const chunks: string[] = [];
    const writeSpy = jest.spyOn(process.stdout, "write").mockImplementation(((
      chunk: unknown,
    ) => {
      chunks.push(String(chunk));
      return true;
    }) as any);
    try {
      runWithRequestTraceId("req-json", () => {
        logger.log("filtered-out");
        logger.warn("hello");
      });
    } finally {
      writeSpy.mockRestore();
    }
    expect(chunks).toHaveLength(1);
    const obj = JSON.parse(chunks[0].trim());
    expect(obj).toMatchObject({
      level: "warn",
      pid: process.pid,
      message: "hello",
      context: "Bootstrap",
      traceId: "req-json",
    });
    expect(typeof obj.timestamp).toBe("number");
    expect(Object.keys(obj)).toEqual([
      "level",
      "pid",
      "timestamp",
      "message",
      "context",
      "traceId",
    ]);
  });

  it("OTEL_ENABLED=false（默认）时请求 traceId 日志仍工作", () => {
    const previous = process.env.OTEL_ENABLED;
    process.env.OTEL_ENABLED = "false";
    try {
      const logger = makeLogger();
      const obj = runWithRequestTraceId("req-off", () =>
        jsonOf(logger, "hello", { context: "Bootstrap", logLevel: "log" }),
      );
      expect(obj.traceId).toBe("req-off");
    } finally {
      if (previous === undefined) delete process.env.OTEL_ENABLED;
      else process.env.OTEL_ENABLED = previous;
    }
  });

  it("请求 traceId 与 W3C traceId 相互独立，不被 span 上下文覆盖", () => {
    const w3cTraceId = "4bf92f3577b34da6a3ce929d0e0e4736";
    const service = new TracingService({
      get: jest.fn((key: string) =>
        key === "tracing.enabled" ? true : undefined,
      ),
    } as unknown as ConfigService);
    jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    const logger = makeLogger();

    runWithRequestTraceId("req-1", () => {
      const end = service.startSpan(w3cTraceId, "task.trigger");
      expect(getRequestTraceId()).toBe("req-1");
      const obj = jsonOf(logger, "inside", {
        context: "Bootstrap",
        logLevel: "log",
      });
      expect(obj.traceId).toBe("req-1");
      expect(obj.traceId).not.toBe(w3cTraceId);
      end();
    });
    expect(getRequestTraceId()).toBeUndefined();
  });

  it("await 之后的异步链仍保留请求 traceId", async () => {
    const logger = makeLogger();
    const obj = await runWithRequestTraceId("req-async", async () => {
      await Promise.resolve();
      await new Promise((resolve) => setImmediate(resolve));
      return jsonOf(logger, "after-await", {
        context: "Bootstrap",
        logLevel: "log",
      });
    });
    expect(obj.traceId).toBe("req-async");
  });
});

describe("resolveLogLevels LOG_LEVEL 映射（F4）", () => {
  const defaultLevels = ["log", "warn", "error", "fatal"];
  const levelCases: Array<[string, string[]]> = [
    ["verbose", ["verbose", "debug", "log", "warn", "error", "fatal"]],
    ["debug", ["debug", "log", "warn", "error", "fatal"]],
    ["warn", ["warn", "error", "fatal"]],
    ["error", ["error", "fatal"]],
    ["info", defaultLevels],
  ];

  it.each(levelCases)("%s → 对应级别白名单", (raw, expected) => {
    expect(resolveLogLevels(raw)).toEqual(expected);
  });

  it("未设置 / 空串 / 未知级别都回落 info 默认", () => {
    for (const raw of [undefined, "", "trace", "silent", "INFO"]) {
      expect(resolveLogLevels(raw)).toEqual(defaultLevels);
    }
  });
});
