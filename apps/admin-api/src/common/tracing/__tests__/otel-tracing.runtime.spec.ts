import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { SpanStatusCode } from "@opentelemetry/api";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import * as otelRuntimeModule from "../otel-tracing.runtime";
import {
  createOtelTracingRuntime,
  resolveOtlpTracesUrl,
} from "../otel-tracing.runtime";
import type { OtelTracingRuntime } from "../otel-tracing.runtime";
import { TracingService } from "../tracing.service";

const TRACE_A = "0123456789abcdef0123456789abcdef";
const TRACE_B = "fedcba9876543210fedcba9876543210";

const enabledConfig = {
  get: (key: string) => (key === "tracing.enabled" ? true : undefined),
} as unknown as ConfigService;

class InMemoryTracingService extends TracingService {
  constructor(
    private readonly memoryExporter: InMemorySpanExporter,
    private readonly sampler = "always_on",
    private readonly samplerArg?: string,
  ) {
    super(enabledConfig);
  }

  protected override createOtelRuntime(): OtelTracingRuntime {
    return createOtelTracingRuntime({
      endpoint: "http://collector.invalid",
      serviceName: "admin-api-test",
      sampler: this.sampler,
      samplerArg: this.samplerArg,
      exporter: this.memoryExporter,
    });
  }
}

class RuntimeInjectingTracingService extends TracingService {
  constructor(private readonly injectedRuntime: OtelTracingRuntime) {
    super(enabledConfig);
  }

  protected override createOtelRuntime(): OtelTracingRuntime {
    return this.injectedRuntime;
  }
}

describe("TracingService + OpenTelemetry SDK（F3b）", () => {
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest
      .spyOn(Logger.prototype, "log")
      .mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("startSpan/end 产生一条 OTel span：traceId/name/attributes/root parent 正确", async () => {
    const exporter = new InMemorySpanExporter();
    const service = new InMemoryTracingService(exporter);
    const end = service.startSpan(TRACE_A, "task.trigger", {
      taskId: "t1",
      retries: 2,
      ok: true,
    });
    end();

    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    expect(spans[0].name).toBe("task.trigger");
    expect(spans[0].spanContext().traceId).toBe(TRACE_A);
    expect(spans[0].attributes).toMatchObject({
      taskId: "t1",
      retries: 2,
      ok: true,
    });
    expect(spans[0].parentSpanContext).toBeUndefined();
    await service.onModuleDestroy();
  });

  it("OTel 父子正确：嵌套 parentSpanContext.spanId=外层 spanId；跨 trace 不挂父", async () => {
    const exporter = new InMemorySpanExporter();
    const service = new InMemoryTracingService(exporter);
    const endOuter = service.startSpan(TRACE_A, "outer");
    const endInner = service.startSpan(TRACE_A, "inner", { step: 2 });
    const endOther = service.startSpan(TRACE_B, "other-trace");
    endOther();
    endInner();
    endOuter();

    const byName = new Map(
      exporter.getFinishedSpans().map((span) => [span.name, span]),
    );
    const outer = byName.get("outer")!;
    const inner = byName.get("inner")!;
    const other = byName.get("other-trace")!;
    expect(inner.parentSpanContext?.spanId).toBe(outer.spanContext().spanId);
    expect(inner.spanContext().traceId).toBe(TRACE_A);
    expect(other.parentSpanContext).toBeUndefined();
    expect(other.spanContext().traceId).toBe(TRACE_B);
    await service.onModuleDestroy();
  });

  it("end(error) 写入 ERROR 状态与 error.message 属性", async () => {
    const exporter = new InMemorySpanExporter();
    const service = new InMemoryTracingService(exporter);
    const end = service.startSpan(TRACE_A, "failing");
    end("boom");

    const [span] = exporter.getFinishedSpans();
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    expect(span.status.message).toBe("boom");
    expect(span.attributes["error.message"]).toBe("boom");
    await service.onModuleDestroy();
  });

  it("采样口径生效：always_off 不导出但仍走日志；traceidratio 0/1 可配", async () => {
    const offExporter = new InMemorySpanExporter();
    const offService = new InMemoryTracingService(offExporter, "always_off");
    offService.startSpan(TRACE_A, "dropped")();
    expect(offExporter.getFinishedSpans()).toHaveLength(0);
    expect(
      logSpy.mock.calls.some(([m]) => String(m).includes("[trace] start")),
    ).toBe(true);
    await offService.onModuleDestroy();

    const zeroExporter = new InMemorySpanExporter();
    const zeroService = new InMemoryTracingService(
      zeroExporter,
      "traceidratio",
      "0",
    );
    zeroService.startSpan(TRACE_A, "ratio-zero")();
    expect(zeroExporter.getFinishedSpans()).toHaveLength(0);
    await zeroService.onModuleDestroy();

    const oneExporter = new InMemorySpanExporter();
    const oneService = new InMemoryTracingService(
      oneExporter,
      "traceidratio",
      "1",
    );
    oneService.startSpan(TRACE_A, "ratio-one")();
    expect(oneExporter.getFinishedSpans()).toHaveLength(1);
    await oneService.onModuleDestroy();
  });

  it("onModuleDestroy 先 forceFlush 再 shutdown；重复调用不重复执行", async () => {
    const order: string[] = [];
    const runtime: OtelTracingRuntime = {
      startSpan: jest.fn(() => ({
        spanId: "0123456789abcdef",
        sampled: true,
        end: jest.fn(),
      })),
      forceFlush: jest.fn(async () => {
        order.push("flush");
      }),
      shutdown: jest.fn(async () => {
        order.push("shutdown");
      }),
    };
    const service = new RuntimeInjectingTracingService(runtime);
    service.startSpan(TRACE_A, "lifecycle")();
    await service.onModuleDestroy();
    await service.onModuleDestroy();

    expect(order).toEqual(["flush", "shutdown"]);
    expect(runtime.forceFlush).toHaveBeenCalledTimes(1);
    expect(runtime.shutdown).toHaveBeenCalledTimes(1);
  });

  it("forceFlush 抛错时仍执行 shutdown，不向主链抛错", async () => {
    const runtime: OtelTracingRuntime = {
      startSpan: jest.fn(() => ({
        spanId: "0123456789abcdef",
        sampled: true,
        end: jest.fn(),
      })),
      forceFlush: jest.fn(async () => {
        throw new Error("flush failed");
      }),
      shutdown: jest.fn(async () => undefined),
    };
    const service = new RuntimeInjectingTracingService(runtime);
    service.startSpan(TRACE_A, "lifecycle")();
    await expect(service.onModuleDestroy()).resolves.toBeUndefined();
    expect(runtime.shutdown).toHaveBeenCalledTimes(1);
  });

  it("enabled 但未配 endpoint：不创建 OTel runtime（仅日志，无出站）", () => {
    const factorySpy = jest.spyOn(
      otelRuntimeModule,
      "createOtelTracingRuntime",
    );
    const service = new TracingService(enabledConfig);
    const end = service.startSpan(TRACE_A, "logs-only");
    end();

    expect(factorySpy).not.toHaveBeenCalled();
    expect((service as any).otelRuntime).toBeNull();
    expect(logSpy).toHaveBeenCalled();
  });

  it("resolveOtlpTracesUrl：基址自动补 /v1/traces，完整 URL 不重复拼接", () => {
    expect(resolveOtlpTracesUrl("http://localhost:4318")).toBe(
      "http://localhost:4318/v1/traces",
    );
    expect(resolveOtlpTracesUrl("http://localhost:4318/")).toBe(
      "http://localhost:4318/v1/traces",
    );
    expect(resolveOtlpTracesUrl("http://localhost:4318/v1/traces")).toBe(
      "http://localhost:4318/v1/traces",
    );
  });
});
