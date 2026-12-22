import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { AsyncLocalStorage } from "async_hooks";
import { TracingService } from "../tracing.service";

const TRACE_A = "a".repeat(32);
const TRACE_B = "b".repeat(32);

function makeService(enabled: boolean): TracingService {
  return new TracingService({
    get: jest.fn((key: string) =>
      key === "tracing.enabled" ? enabled : undefined,
    ),
  } as unknown as ConfigService);
}

interface StartLog {
  span: string;
  trace: string;
  parent: string | null;
  name: string;
}

function startLogs(spy: jest.SpyInstance): StartLog[] {
  return spy.mock.calls
    .map(([message]) => String(message))
    .filter((line) => line.startsWith("[trace] start "))
    .map((line) => {
      const match =
        /^\[trace\] start span=([0-9a-f]+) trace=([0-9a-f]+) parent=(\S+) name=(\S+)/.exec(
          line,
        );
      if (!match) throw new Error(`unexpected trace log: ${line}`);
      return {
        span: match[1],
        trace: match[2],
        parent: match[3] === "null" ? null : match[3],
        name: match[4],
      };
    });
}

function endLogCount(spy: jest.SpyInstance, spanId: string): number {
  return spy.mock.calls
    .map(([message]) => String(message))
    .filter(
      (line) =>
        line.startsWith("[trace] end ") && line.includes(`span=${spanId} `),
    ).length;
}

describe("TracingService 进程内 AsyncLocalStorage 父子（F3a）", () => {
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest
      .spyOn(Logger.prototype, "log")
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("嵌套 span 的 parentSpanId 等于外层 spanId", () => {
    const service = makeService(true);
    const endOuter = service.startSpan(TRACE_A, "outer");
    const endInner = service.startSpan(TRACE_A, "inner");

    const [outer, inner] = startLogs(logSpy);
    expect(outer.parent).toBeNull();
    expect(inner.trace).toBe(TRACE_A);
    expect(inner.parent).toBe(outer.span);

    endInner();
    endOuter();
  });

  it("顶层 span parent=null；end 恢复外层，全部结束后回到顶层", () => {
    const service = makeService(true);
    const endOuter = service.startSpan(TRACE_A, "outer");
    const endInner = service.startSpan(TRACE_A, "inner");
    endInner();

    const endSibling = service.startSpan(TRACE_A, "sibling");
    const sibling = startLogs(logSpy)[2];
    expect(sibling.parent).toBe(startLogs(logSpy)[0].span);
    endSibling();
    endOuter();

    const endAfterAll = service.startSpan(TRACE_A, "after-all");
    expect(startLogs(logSpy)[3].parent).toBeNull();
    endAfterAll();
  });

  it("不同 traceId 不串父，end 后恢复原 trace 的外层上下文", () => {
    const service = makeService(true);
    const endOuter = service.startSpan(TRACE_A, "outer-a");
    const endOther = service.startSpan(TRACE_B, "other-b");
    const other = startLogs(logSpy)[1];
    expect(other.trace).toBe(TRACE_B);
    expect(other.parent).toBeNull();

    endOther();
    const endNext = service.startSpan(TRACE_A, "next-a");
    expect(startLogs(logSpy)[2].parent).toBe(startLogs(logSpy)[0].span);
    endNext();
    endOuter();
  });

  it("乱序 end 不崩、不恢复已结束外层；重复 end 不重复记日志", () => {
    const service = makeService(true);
    const endA = service.startSpan(TRACE_A, "a");
    const endB = service.startSpan(TRACE_A, "b");
    const endC = service.startSpan(TRACE_A, "c");
    const [, b, c] = startLogs(logSpy);
    expect(b.parent).toBe(startLogs(logSpy)[0].span);
    expect(c.parent).toBe(b.span);

    expect(() => endA()).not.toThrow();
    expect(() => endC()).not.toThrow();
    expect(() => endB()).not.toThrow();
    expect(() => {
      endA();
      endB();
      endC();
    }).not.toThrow();

    for (const span of startLogs(logSpy)) {
      expect(endLogCount(logSpy, span.span)).toBe(1);
    }
    const endAfter = service.startSpan(TRACE_A, "after");
    expect(startLogs(logSpy)[3].parent).toBeNull();
    endAfter();
  });

  it("异步分支中的兄弟 span 各自挂外层，互不串父", async () => {
    const service = makeService(true);
    const endOuter = service.startSpan(TRACE_A, "outer");
    const branch = (name: string) =>
      (async () => {
        await Promise.resolve();
        const end = service.startSpan(TRACE_A, name);
        await Promise.resolve();
        end();
      })();

    await Promise.all([branch("left"), branch("right")]);
    const starts = startLogs(logSpy);
    const outer = starts.find((s) => s.name === "outer")!;
    for (const name of ["left", "right"]) {
      expect(starts.find((s) => s.name === name)!.parent).toBe(outer.span);
    }
    endOuter();
  });

  it("OTEL_ENABLED=false 全短路：不写 ALS、不记 trace 日志", () => {
    const enterWithSpy = jest.spyOn(AsyncLocalStorage.prototype, "enterWith");
    const service = makeService(false);
    const end = service.startSpan(TRACE_A, "dispatch");
    expect(() => end()).not.toThrow();
    expect(enterWithSpy).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
  });
});
