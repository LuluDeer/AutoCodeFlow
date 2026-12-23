import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { SpanStatusCode } from "@opentelemetry/api";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import type { SpanExporter } from "@opentelemetry/sdk-trace";
import * as otelRuntimeModule from "../otel-tracing.runtime";
import {
  buildOtlpExporterConfig,
  createOtelTracingRuntime,
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  resolveOtlpTracesUrl,
} from "../otel-tracing.runtime";
import type { OtelTracingRuntime } from "../otel-tracing.runtime";
import { TracingService } from "../tracing.service";

const TRACE_A = "0123456789abcdef0123456789abcdef";
const TRACE_B = "fedcba9876543210fedcba9876543210";
/** sdk 3.1.2 TraceIdRatioBasedSampler 的确定性测试向量（ratio=0.5）。 */
const RATIO_SAMPLED_TRACE = "a956ea15a4eee16625dd66a955bd7980";
const RATIO_UNSAMPLED_TRACE = "da2c24a0c8fef7cca7290fe136f92f39";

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

  it("traceidratio=0.5 按 traceId 确定性采样：同一向量跨实例结论一致", async () => {
    const exporter = new InMemorySpanExporter();
    const service = new InMemoryTracingService(exporter, "traceidratio", "0.5");
    service.startSpan(RATIO_SAMPLED_TRACE, "ratio-sampled")();
    service.startSpan(RATIO_UNSAMPLED_TRACE, "ratio-unsampled")();

    const names = exporter.getFinishedSpans().map((span) => span.name);
    expect(names).toEqual(["ratio-sampled"]);
    await service.onModuleDestroy();
  });

  it("parentbased_traceidratio：根按 ratio 决策，子 span 跟随父 sampled", async () => {
    const exporter = new InMemorySpanExporter();
    const service = new InMemoryTracingService(
      exporter,
      "parentbased_traceidratio",
      "0.5",
    );
    const endRoot = service.startSpan(RATIO_SAMPLED_TRACE, "root-sampled");
    const endChild = service.startSpan(RATIO_SAMPLED_TRACE, "child-sampled");
    endChild();
    endRoot();

    const unsampledRoot = service.startSpan(
      RATIO_UNSAMPLED_TRACE,
      "root-unsampled",
    );
    const unsampledChild = service.startSpan(
      RATIO_UNSAMPLED_TRACE,
      "child-unsampled",
    );
    unsampledChild();
    unsampledRoot();

    const spans = exporter.getFinishedSpans();
    const byName = new Map(spans.map((span) => [span.name, span]));
    expect([...byName.keys()].sort()).toEqual([
      "child-sampled",
      "root-sampled",
    ]);
    const root = byName.get("root-sampled")!;
    const child = byName.get("child-sampled")!;
    expect(child.spanContext().traceId).toBe(RATIO_SAMPLED_TRACE);
    expect(child.parentSpanContext?.spanId).toBe(root.spanContext().spanId);
    await service.onModuleDestroy();
  });

  it("parentbased_always_off：根 span 不导出（子 span 也无父可继承）", async () => {
    const exporter = new InMemorySpanExporter();
    const service = new InMemoryTracingService(
      exporter,
      "parentbased_always_off",
    );
    const endRoot = service.startSpan(TRACE_A, "off-root");
    const endChild = service.startSpan(TRACE_A, "off-child");
    endChild();
    endRoot();
    expect(exporter.getFinishedSpans()).toHaveLength(0);
    expect(
      logSpy.mock.calls.some(([m]) => String(m).includes("[trace] start")),
    ).toBe(true);
    await service.onModuleDestroy();
  });

  it("toOtelAttributes：数组原样、对象 JSON.stringify、序列化抛错回退 String", async () => {
    const exporter = new InMemorySpanExporter();
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const runtime = createOtelTracingRuntime({
      endpoint: "http://collector.invalid",
      serviceName: "admin-api-test",
      sampler: "always_on",
      exporter,
    });
    const span = runtime.startSpan({
      traceId: TRACE_A,
      parentSpanId: null,
      name: "attributes",
      attributes: {
        arr: [1, "two", true],
        mixedArray: [1, { nested: true }],
        obj: { nested: { x: 1 } },
        circular,
        nil: null,
        undef: undefined,
      },
    });
    span.end();

    const [exported] = exporter.getFinishedSpans();
    expect(exported.attributes.arr).toEqual([1, "two", true]);
    expect(exported.attributes.mixedArray).toBe('[1,{"nested":true}]');
    expect(exported.attributes.obj).toBe('{"nested":{"x":1}}');
    expect(exported.attributes.circular).toBe("[object Object]");
    expect(exported.attributes).not.toHaveProperty("nil");
    expect(exported.attributes).not.toHaveProperty("undef");
    await runtime.shutdown();
  });

  it("既无测试 exporter 又空 endpoint → 构造时 throw（不静默不导出）", () => {
    expect(() =>
      createOtelTracingRuntime({
        endpoint: "   ",
        serviceName: "admin-api-test",
      }),
    ).toThrow(/endpoint/);
  });

  it("未知 sampler：不抛、按 parentbased_always_on 导出；告警不含原值且回调抛错被吞", async () => {
    const exporter = new InMemorySpanExporter();
    const warnings: string[] = [];
    const runtime = createOtelTracingRuntime({
      endpoint: "http://collector.invalid",
      serviceName: "admin-api-test",
      sampler: "parentbased_always_on-s3cr3t-token-123",
      exporter,
      onWarning: (message) => {
        warnings.push(message);
        throw new Error("warning sink boom");
      },
    });
    runtime
      .startSpan({
        traceId: TRACE_A,
        parentSpanId: null,
        name: "unknown-sampler",
      })
      .end();

    expect(exporter.getFinishedSpans()).toHaveLength(1);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("parentbased_always_on");
    expect(warnings[0]).not.toContain("s3cr3t-token-123");
    await runtime.shutdown();
  });

  it("非法 compression：告警不含原值、不阻断导出（按 none 处理）", async () => {
    const exporter = new InMemorySpanExporter();
    const warnings: string[] = [];
    const runtime = createOtelTracingRuntime({
      endpoint: "http://collector.invalid",
      serviceName: "admin-api-test",
      sampler: "always_on",
      compression: "br-secret-tenant",
      exporter,
      onWarning: (message) => warnings.push(message),
    });
    runtime
      .startSpan({
        traceId: TRACE_A,
        parentSpanId: null,
        name: "bad-compression",
      })
      .end();
    expect(exporter.getFinishedSpans()).toHaveLength(1);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("COMPRESSION");
    expect(warnings[0]).not.toContain("br-secret-tenant");
    await runtime.shutdown();
  });

  it("默认关闭上限 5000ms；有界 shutdown 在低上限下 reject 且不挂起", async () => {
    expect(DEFAULT_SHUTDOWN_TIMEOUT_MS).toBe(5000);
    const neverExport: SpanExporter = {
      export: jest.fn(() => undefined),
      shutdown: jest.fn(() => new Promise<void>(() => undefined)),
    };
    const runtime = createOtelTracingRuntime({
      endpoint: "http://collector.invalid",
      serviceName: "admin-api-test",
      sampler: "always_on",
      exporter: neverExport,
      shutdownTimeoutMs: 50,
    });
    runtime
      .startSpan({
        traceId: TRACE_A,
        parentSpanId: null,
        name: "hanging-export",
      })
      .end();

    const flushStartedAt = Date.now();
    await expect(runtime.forceFlush()).rejects.toBeDefined();
    expect(Date.now() - flushStartedAt).toBeLessThan(1500);

    const shutdownStartedAt = Date.now();
    await expect(runtime.shutdown()).rejects.toThrow(/shutdown 超时/);
    expect(Date.now() - shutdownStartedAt).toBeLessThan(1500);
  }, 10000);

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

describe("R36 OTLP TLS/mTLS exporter 配置（buildOtlpExporterConfig）", () => {
  it("无 TLS：不写 httpAgentOptions，其余字段与 R35 相同", () => {
    const cfg = buildOtlpExporterConfig({
      endpoint: "https://collector.example:4318",
      serviceName: "admin-api-test",
      headers: { Authorization: "Bearer token-1" },
      compression: "gzip",
      timeoutMillis: 1234,
    });
    expect(cfg).toEqual({
      url: "https://collector.example:4318/v1/traces",
      headers: { Authorization: "Bearer token-1" },
      compression: "gzip",
      timeoutMillis: 1234,
    });
    expect(cfg).not.toHaveProperty("httpAgentOptions");
    expect(
      buildOtlpExporterConfig({
        endpoint: "https://collector.example:4318",
        serviceName: "admin-api-test",
      }),
    ).toEqual({ url: "https://collector.example:4318/v1/traces" });
  });

  it("TLS 材料有效：httpAgentOptions = keepAlive + ca/cert/key；不设 rejectUnauthorized", () => {
    const cfg = buildOtlpExporterConfig(
      {
        endpoint: "https://collector.example:4318",
        serviceName: "admin-api-test",
      },
      {
        configured: true,
        material: { ca: "CA-PEM", cert: "CERT-PEM", key: "KEY-PEM" },
        warnings: [],
      },
    );
    expect(cfg.httpAgentOptions).toEqual({
      keepAlive: true,
      ca: "CA-PEM",
      cert: "CERT-PEM",
      key: "KEY-PEM",
    });
    expect(cfg.httpAgentOptions).not.toHaveProperty("rejectUnauthorized");
  });

  it("配置了 TLS 但材料无效：仍显式传 {keepAlive:true} 覆盖 SDK env fallback（不带坏材料）", () => {
    const cfg = buildOtlpExporterConfig(
      {
        endpoint: "https://collector.example:4318",
        serviceName: "admin-api-test",
      },
      { configured: true, material: {}, warnings: [] },
    );
    expect(cfg.httpAgentOptions).toEqual({ keepAlive: true });
    expect(cfg.httpAgentOptions).not.toHaveProperty("rejectUnauthorized");
    expect(cfg.httpAgentOptions).not.toHaveProperty("ca");
    expect(cfg.httpAgentOptions).not.toHaveProperty("cert");
    expect(cfg.httpAgentOptions).not.toHaveProperty("key");
  });
});

describe("R36 runtime TLS 接线（fail-safe 告警）", () => {
  it("TLS 路径读失败 + http endpoint：告警只含 env/路径/errno，runtime 仍能创建", async () => {
    const warnings: string[] = [];
    const runtime = createOtelTracingRuntime({
      endpoint: "http://collector.invalid",
      serviceName: "admin-api-test",
      sampler: "always_on",
      tlsCertificatePath: "/definitely/missing/otlp-ca.pem",
      onWarning: (message) => warnings.push(message),
    });
    expect(
      warnings.some(
        (message) =>
          message.includes("OTEL_EXPORTER_OTLP_CERTIFICATE") &&
          message.includes("读取失败") &&
          message.includes("ENOENT"),
      ),
    ).toBe(true);
    expect(warnings.some((message) => message.includes("不是 https://"))).toBe(
      true,
    );
    expect(warnings.join("\n")).not.toContain("BEGIN");
    expect(warnings.join("\n")).not.toContain("PRIVATE KEY");
    await runtime.shutdown();
  });

  it("只配 client cert 缺 key：告警成对校验、且不读盘（无 ENOENT）", async () => {
    const warnings: string[] = [];
    const runtime = createOtelTracingRuntime({
      endpoint: "https://collector.invalid",
      serviceName: "admin-api-test",
      sampler: "always_on",
      tlsClientCertificatePath: "/definitely/missing/client.crt",
      onWarning: (message) => warnings.push(message),
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("必须成对");
    expect(warnings[0]).not.toContain("ENOENT");
    await runtime.shutdown();
  });

  it("注入测试 exporter 时不读 TLS 文件、不告警（测试接缝）", async () => {
    const exporter = new InMemorySpanExporter();
    const warnings: string[] = [];
    const runtime = createOtelTracingRuntime({
      endpoint: "https://collector.invalid",
      serviceName: "admin-api-test",
      sampler: "always_on",
      exporter,
      tlsCertificatePath: "/definitely/missing/otlp-ca.pem",
      onWarning: (message) => warnings.push(message),
    });
    expect(warnings).toEqual([]);
    await runtime.shutdown();
  });
});
