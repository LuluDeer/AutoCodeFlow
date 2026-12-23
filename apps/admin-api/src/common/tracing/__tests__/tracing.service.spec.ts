import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { TracingService } from "../tracing.service";
import { extractTraceId } from "../traceparent.util";
import * as tracingRuntimeModule from "../otel-tracing.runtime";
import type {
  OtelStartedSpan,
  OtelTracingRuntime,
} from "../otel-tracing.runtime";

const KNOWN_TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736";
const KNOWN_TRACEPARENT = `00-${KNOWN_TRACE_ID}-00f067aa0ba902b7-01`;

function makeService(enabled: boolean): TracingService {
  return new TracingService({
    get: jest.fn((key: string) =>
      key === "tracing.enabled" ? enabled : undefined,
    ),
  } as unknown as ConfigService);
}

describe("TracingService（OBS-01）", () => {
  describe("OTEL_ENABLED=false 短路（默认关闭零副作用）", () => {
    const disabled = makeService(false);

    it("isEnabled=false", () => {
      expect(disabled.isEnabled).toBe(false);
    });

    it("startTrace 返回 null", () => {
      expect(disabled.startTrace()).toBeNull();
    });

    it("extractContext 即使有合法头也返回 null", () => {
      expect(disabled.extractContext(KNOWN_TRACEPARENT)).toBeNull();
    });

    it("injectContext 不添加任何头（返回原对象内容）", () => {
      const headers = { Authorization: "Bearer x" };
      const out = disabled.injectContext(headers, KNOWN_TRACEPARENT);
      expect(out).toEqual({ Authorization: "Bearer x" });
      expect(out.traceparent).toBeUndefined();
    });

    it("startSpan 返回 no-op endSpan，endSpan 调用零异常", () => {
      const endSpan = disabled.startSpan(KNOWN_TRACE_ID, "dispatch");
      expect(() => endSpan()).not.toThrow();
    });

    it("buildTraceparentFromTraceId 返回 null", () => {
      expect(disabled.buildTraceparentFromTraceId(KNOWN_TRACE_ID)).toBeNull();
    });
  });

  describe("OTEL_ENABLED=true", () => {
    const enabled = makeService(true);

    it("isEnabled=true 且 startTrace 产出可提取的合法 traceparent", () => {
      expect(enabled.isEnabled).toBe(true);
      const tp = enabled.startTrace();
      expect(tp).not.toBeNull();
      expect(extractTraceId(tp)).toMatch(/^[0-9a-f]{32}$/);
    });

    it("extractContext 解析合法头返回 traceId；畸形头 fail-open 返回 null", () => {
      expect(enabled.extractContext(KNOWN_TRACEPARENT)).toEqual(KNOWN_TRACE_ID);
      expect(enabled.extractContext("garbage")).toBeNull();
      expect(enabled.extractContext(undefined)).toBeNull();
    });

    it("injectContext 在合法 traceparent 时追加头且保留既有头", () => {
      const out = enabled.injectContext(
        { Authorization: "Bearer x" },
        KNOWN_TRACEPARENT,
      );
      expect(out.Authorization).toEqual("Bearer x");
      expect(out.traceparent).toEqual(KNOWN_TRACEPARENT);
    });

    it("injectContext 对畸形 traceparent 不注入（防脏头出站）", () => {
      const out = enabled.injectContext({}, "garbage");
      expect(out).toEqual({});
    });

    it("startSpan 合法 traceId 返回可调用的 endSpan；非法 traceId 返回 no-op", () => {
      const end = enabled.startSpan(KNOWN_TRACE_ID, "dispatch", {
        executionId: "e1",
      });
      expect(typeof end).toBe("function");
      expect(() => end("timeout")).not.toThrow();
      const noop = enabled.startSpan("not-a-trace-id", "dispatch");
      expect(() => noop()).not.toThrow();
    });

    it("startSpan null traceId（开关关闭期产生的历史执行）no-op", () => {
      const noop = enabled.startSpan(null, "dispatch");
      expect(() => noop()).not.toThrow();
    });

    it("buildTraceparentFromTraceId 构造可解析的回传头", () => {
      const tp = enabled.buildTraceparentFromTraceId(KNOWN_TRACE_ID);
      expect(enabled.extractContext(tp)).toEqual(KNOWN_TRACE_ID);
    });
  });

  describe("无 ConfigService 装配（既有单测兼容）", () => {
    it("@Optional 缺省降级为 disabled", () => {
      const svc = new (TracingService as any)();
      expect(svc.isEnabled).toBe(false);
    });
  });

  describe("isValidTraceId 守卫", () => {
    it("合法 32 hex true；脏值 false（防落库）", () => {
      const enabled = makeService(true);
      expect(enabled.isValidTraceId(KNOWN_TRACE_ID)).toBe(true);
      expect(enabled.isValidTraceId("short")).toBe(false);
      expect(enabled.isValidTraceId(null)).toBe(false);
      expect(enabled.isValidTraceId(undefined)).toBe(false);
      expect(enabled.isValidTraceId(KNOWN_TRACE_ID.toUpperCase())).toBe(false);
    });
  });
});

const HEADER_SECRET = "s3cr3t-token-123";

function makeOtelConfig(
  overrides: Record<string, unknown> = {},
): ConfigService {
  const values: Record<string, unknown> = {
    "tracing.enabled": true,
    "tracing.otlpEndpoint": "http://collector.invalid",
    "tracing.tracesSampler": "always_on",
    ...overrides,
  };
  return {
    get: jest.fn((key: string) => values[key]),
  } as unknown as ConfigService;
}

function fakeSpan(): OtelStartedSpan {
  return {
    spanId: "0123456789abcdef",
    sampled: true,
    end: jest.fn(),
  };
}

class RuntimeInjectingService extends TracingService {
  constructor(
    private readonly injectedRuntime: OtelTracingRuntime,
    config: ConfigService = makeOtelConfig(),
  ) {
    super(config);
  }

  protected override createOtelRuntime(): OtelTracingRuntime {
    return this.injectedRuntime;
  }
}

describe("TracingService OTel 失败降级与告警脱敏（F3b/R35）", () => {
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    warnSpy = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("初始化 throw：降级仅日志、warn 带 [REDACTED] 且不含 header 值", () => {
    class ThrowingInitService extends TracingService {
      protected override createOtelRuntime(): OtelTracingRuntime {
        throw new Error(`collector rejected Bearer ${HEADER_SECRET}`);
      }
    }
    const service = new ThrowingInitService(
      makeOtelConfig({
        "tracing.otlpHeaders": {
          Authorization: `Bearer ${HEADER_SECRET}`,
        },
      }),
    );

    const end = service.startSpan(KNOWN_TRACE_ID, "init-failure");
    expect(() => end()).not.toThrow();
    expect((service as any).otelRuntime).toBeNull();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const message = String(warnSpy.mock.calls[0][0]);
    expect(message).toContain("初始化失败");
    expect(message).toContain("[REDACTED]");
    expect(message).not.toContain(HEADER_SECRET);
  });

  it("runtime.startSpan throw：不向主链抛错、runtime 置空、warn 脱敏", () => {
    const runtime: OtelTracingRuntime = {
      startSpan: jest.fn(() => {
        throw new Error(`span failed Bearer ${HEADER_SECRET}`);
      }),
      forceFlush: jest.fn(async () => undefined),
      shutdown: jest.fn(async () => undefined),
    };
    const service = new RuntimeInjectingService(
      runtime,
      makeOtelConfig({
        "tracing.otlpHeaders": {
          Authorization: `Bearer ${HEADER_SECRET}`,
        },
      }),
    );

    const end = service.startSpan(KNOWN_TRACE_ID, "start-failure");
    expect(() => end()).not.toThrow();
    expect((service as any).otelRuntime).toBeNull();
    const message = String(warnSpy.mock.calls[0][0]);
    expect(message).toContain("span 创建失败");
    expect(message).not.toContain(HEADER_SECRET);
  });

  it("otelSpan.end throw：end 不向主链抛错、warn 脱敏", async () => {
    const runtime: OtelTracingRuntime = {
      startSpan: jest.fn(() => ({
        spanId: "0123456789abcdef",
        sampled: true,
        end: () => {
          throw new Error(`end failed Bearer ${HEADER_SECRET}`);
        },
      })),
      forceFlush: jest.fn(async () => undefined),
      shutdown: jest.fn(async () => undefined),
    };
    const service = new RuntimeInjectingService(
      runtime,
      makeOtelConfig({
        "tracing.otlpHeaders": {
          Authorization: `Bearer ${HEADER_SECRET}`,
        },
      }),
    );

    const end = service.startSpan(KNOWN_TRACE_ID, "end-failure");
    expect(() => end()).not.toThrow();
    const message = String(warnSpy.mock.calls[0][0]);
    expect(message).toContain("end 失败");
    expect(message).not.toContain(HEADER_SECRET);
    await service.onModuleDestroy();
  });

  it("runtime.shutdown reject：onModuleDestroy 仍 resolve、warn 脱敏", async () => {
    const runtime: OtelTracingRuntime = {
      startSpan: jest.fn(() => fakeSpan()),
      forceFlush: jest.fn(async () => undefined),
      shutdown: jest.fn(async () => {
        throw new Error(`shutdown failed Bearer ${HEADER_SECRET}`);
      }),
    };
    const service = new RuntimeInjectingService(
      runtime,
      makeOtelConfig({
        "tracing.otlpHeaders": {
          Authorization: `Bearer ${HEADER_SECRET}`,
        },
      }),
    );
    service.startSpan(KNOWN_TRACE_ID, "shutdown-failure")();

    await expect(service.onModuleDestroy()).resolves.toBeUndefined();
    expect(runtime.forceFlush).toHaveBeenCalledTimes(1);
    expect(runtime.shutdown).toHaveBeenCalledTimes(1);
    const message = String(warnSpy.mock.calls[0][0]);
    expect(message).toContain("shutdown 失败");
    expect(message).not.toContain(HEADER_SECRET);
  });

  it("createOtelRuntime 透传 headers/compression/timeout/关闭上限，onWarning 走脱敏 warn", async () => {
    const runtime: OtelTracingRuntime = {
      startSpan: jest.fn(() => fakeSpan()),
      forceFlush: jest.fn(async () => undefined),
      shutdown: jest.fn(async () => undefined),
    };
    const factory = jest
      .spyOn(tracingRuntimeModule, "createOtelTracingRuntime")
      .mockReturnValue(runtime);
    try {
      const service = new TracingService(
        makeOtelConfig({
          "tracing.otlpHeaders": {
            Authorization: `Bearer ${HEADER_SECRET}`,
          },
          "tracing.otlpCompression": "gzip",
          "tracing.otlpTimeoutMs": 1234,
          "tracing.shutdownTimeoutMs": 50,
          "tracing.otlpTlsCertificatePath": " /etc/ssl/otel/ca.crt ",
          "tracing.otlpTlsClientCertificatePath": "/etc/ssl/otel/client.crt",
          "tracing.otlpTlsClientKeyPath": "/etc/ssl/otel/client.key",
        }),
      );
      service.startSpan(KNOWN_TRACE_ID, "options")();
      expect(factory).toHaveBeenCalledWith(
        expect.objectContaining({
          endpoint: "http://collector.invalid",
          serviceName: "admin-api",
          sampler: "always_on",
          headers: { Authorization: `Bearer ${HEADER_SECRET}` },
          compression: "gzip",
          timeoutMillis: 1234,
          shutdownTimeoutMs: 50,
          tlsCertificatePath: "/etc/ssl/otel/ca.crt",
          tlsClientCertificatePath: "/etc/ssl/otel/client.crt",
          tlsClientKeyPath: "/etc/ssl/otel/client.key",
          onWarning: expect.any(Function),
        }),
      );

      const options = factory.mock.calls[0][0];
      options.onWarning?.(`warn with Bearer ${HEADER_SECRET}`);
      const message = String(warnSpy.mock.calls[0][0]);
      expect(message).toContain("[REDACTED]");
      expect(message).not.toContain(HEADER_SECRET);
    } finally {
      factory.mockRestore();
    }
  });
});
