import { randomBytes } from "crypto";
import { createRequire } from "module";
import type { Attributes, Context, Span, Tracer } from "@opentelemetry/api";
import type {
  IdGenerator,
  Sampler,
  SpanExporter,
  SpanProcessor,
} from "@opentelemetry/sdk-trace";

/**
 * F3b：OTel SDK 的懒加载边界。
 *
 * 这个模块只做 type-only import；真正的 `@opentelemetry/sdk-trace` /
 * exporter 只在 createOtelTracingRuntime() 被调用时才 require。TracingService
 * 仅在 OTEL_ENABLED=true 且配了 OTEL_EXPORTER_OTLP_ENDPOINT 时才会调它，
 * 因此默认关闭 / enabled 但无 endpoint 都不加载 SDK、不发起任何出站。
 */
type SdkTraceModule = typeof import("@opentelemetry/sdk-trace");
type ResourcesModule = typeof import("@opentelemetry/resources");
type OtlpHttpExporterModule =
  typeof import("@opentelemetry/exporter-trace-otlp-http");
type OtelApiModule = typeof import("@opentelemetry/api");

const load = createRequire(__filename);

export interface OtelTracingRuntimeOptions {
  /** OTLP/HTTP collector 基址或完整 `/v1/traces` URL。 */
  endpoint: string;
  serviceName: string;
  /** OTel 标准采样口径；不认识的取值按 parentbased_always_on 处理。 */
  sampler?: string;
  /** traceidratio / parentbased_traceidratio 的 0~1 比例。 */
  samplerArg?: string;
  /**
   * 测试接缝：直接注入 exporter（如 InMemorySpanExporter）时改用
   * SimpleSpanProcessor，不走 OTLP/网络；生产不传，使用 BatchSpanProcessor
   * + OTLPTraceExporter。
   */
  exporter?: SpanExporter;
}

export interface OtelStartedSpan {
  spanId: string;
  sampled: boolean;
  end(error?: string): void;
}

export interface OtelTracingRuntime {
  startSpan(input: {
    traceId: string;
    parentSpanId: string | null;
    parentSampled?: boolean;
    name: string;
    attributes?: Record<string, unknown>;
  }): OtelStartedSpan;
  forceFlush(): Promise<void>;
  shutdown(): Promise<void>;
}

/** OTLP/HTTP 的 traces 路径按规范是 base endpoint + `/v1/traces`。 */
export function resolveOtlpTracesUrl(endpoint: string): string {
  const trimmed = endpoint.trim().replace(/\/+$/, "");
  return trimmed.endsWith("/v1/traces") ? trimmed : `${trimmed}/v1/traces`;
}

function parseSampleRatio(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return 1;
  const ratio = Number(raw);
  if (!Number.isFinite(ratio)) return 1;
  return Math.min(1, Math.max(0, ratio));
}

function buildSampler(
  sdk: SdkTraceModule,
  name: string | undefined,
  arg: string | undefined,
): Sampler {
  const normalized = (name ?? "").trim().toLowerCase();
  const ratio = parseSampleRatio(arg);
  switch (normalized) {
    case "always_on":
      return new sdk.AlwaysOnSampler();
    case "always_off":
      return new sdk.AlwaysOffSampler();
    case "traceidratio":
      return new sdk.TraceIdRatioBasedSampler(ratio);
    case "parentbased_always_off":
      return new sdk.ParentBasedSampler({
        root: new sdk.AlwaysOffSampler(),
      });
    case "parentbased_traceidratio":
      return new sdk.ParentBasedSampler({
        root: new sdk.TraceIdRatioBasedSampler(ratio),
      });
    case "parentbased_always_on":
    default:
      return new sdk.ParentBasedSampler({ root: new sdk.AlwaysOnSampler() });
  }
}

/**
 * 把应用属性（unknown 值）收敛为 OTel Attributes。原始 span 日志仍保留
 * 原 attributes 对象；这里只决定导出到 OTel 的值，绝不因坏属性抛异常。
 */
function toOtelAttributes(
  attributes: Record<string, unknown> | undefined,
): Attributes {
  const out: Attributes = {};
  if (!attributes) return out;
  for (const [key, value] of Object.entries(attributes)) {
    if (value === null || value === undefined) continue;
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      out[key] = value;
      continue;
    }
    if (
      Array.isArray(value) &&
      value.every(
        (item) =>
          typeof item === "string" ||
          typeof item === "number" ||
          typeof item === "boolean",
      )
    ) {
      out[key] = value as Attributes[string];
      continue;
    }
    try {
      out[key] = JSON.stringify(value);
    } catch {
      out[key] = String(value);
    }
  }
  return out;
}

/**
 * 根 span 必须沿用调用方给定的 traceId（不是 SDK 随机 traceId）。OTel SDK
 * 只允许 root span 用 idGenerator 决定 traceId，因此用一个同步的一次性
 * override：startSpan 调用是同步的，单线程内 set → tracer.startSpan → clear。
 */
class TraceIdOverrideGenerator implements IdGenerator {
  private nextTraceId: string | undefined;

  setNextTraceId(traceId: string | undefined): void {
    this.nextTraceId = traceId;
  }

  generateTraceId(): string {
    const override = this.nextTraceId;
    this.nextTraceId = undefined;
    return override ?? randomBytes(16).toString("hex");
  }

  generateSpanId(): string {
    return randomBytes(8).toString("hex");
  }
}

export function createOtelTracingRuntime(
  options: OtelTracingRuntimeOptions,
): OtelTracingRuntime {
  if (!options.exporter && !options.endpoint.trim()) {
    throw new Error("未提供测试 exporter 时必须配置 OTLP endpoint");
  }

  const sdk = load("@opentelemetry/sdk-trace") as SdkTraceModule;
  const resources = load("@opentelemetry/resources") as ResourcesModule;
  const api = load("@opentelemetry/api") as OtelApiModule;

  let exporter: SpanExporter;
  let processor: SpanProcessor;
  if (options.exporter) {
    exporter = options.exporter;
    processor = new sdk.SimpleSpanProcessor({ exporter });
  } else {
    const otlpHttp = load(
      "@opentelemetry/exporter-trace-otlp-http",
    ) as OtlpHttpExporterModule;
    exporter = new otlpHttp.OTLPTraceExporter({
      url: resolveOtlpTracesUrl(options.endpoint),
    });
    processor = new sdk.BatchSpanProcessor({ exporter });
  }

  const idGenerator = new TraceIdOverrideGenerator();
  const provider = new sdk.TracerProvider({
    resource: resources.resourceFromAttributes({
      "service.name": options.serviceName,
    }),
    sampler: buildSampler(sdk, options.sampler, options.samplerArg),
    idGenerator,
    spanProcessors: [processor],
  });
  const tracer: Tracer = provider.getTracer("autocodeflow-admin-api");

  return {
    startSpan(input) {
      const isRoot = !input.parentSpanId;
      let parentContext: Context = api.ROOT_CONTEXT;
      if (input.parentSpanId) {
        parentContext = api.trace.setSpanContext(api.ROOT_CONTEXT, {
          traceId: input.traceId,
          spanId: input.parentSpanId,
          traceFlags: input.parentSampled
            ? api.TraceFlags.SAMPLED
            : api.TraceFlags.NONE,
          isRemote: false,
        });
      }
      if (isRoot) idGenerator.setNextTraceId(input.traceId);
      let span: Span;
      try {
        span = tracer.startSpan(
          input.name,
          { attributes: toOtelAttributes(input.attributes) },
          parentContext,
        );
      } finally {
        if (isRoot) idGenerator.setNextTraceId(undefined);
      }

      const spanContext = span.spanContext();
      let ended = false;
      return {
        spanId: spanContext.spanId,
        sampled:
          (spanContext.traceFlags & api.TraceFlags.SAMPLED) !==
          api.TraceFlags.NONE,
        end(error?: string) {
          if (ended) return;
          ended = true;
          if (error) {
            span.setStatus({
              code: api.SpanStatusCode.ERROR,
              message: error,
            });
            span.setAttribute("error.message", error);
          }
          span.end();
        },
      };
    },
    forceFlush() {
      return provider.forceFlush();
    },
    shutdown() {
      return provider.shutdown();
    },
  };
}
