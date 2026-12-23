import { randomBytes } from "crypto";
import { createRequire } from "module";
import type { Attributes, Context, Span, Tracer } from "@opentelemetry/api";
import type {
  IdGenerator,
  Sampler,
  SpanExporter,
  SpanProcessor,
} from "@opentelemetry/sdk-trace";
import {
  isKnownOtelSampler,
  normalizeOtlpCompression,
} from "./otel-tracing.options";
import { resolveOtlpTlsMaterial } from "./otel-tracing.tls";
import type { OtlpTlsResolution } from "./otel-tracing.tls";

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
/** 用 exporter 的构造参数推导配置类型，避免直接 import 传递依赖包。 */
type OtlpExporterConfig = NonNullable<
  ConstructorParameters<OtlpHttpExporterModule["OTLPTraceExporter"]>[0]
>;

const load = createRequire(__filename);

/**
 * OnModuleDestroy 有界关闭的默认上限：forceFlush 与 shutdown **各自**最多
 * 等这么久。不再沿用 sdk 默认 forceFlush 超时（30s）——控制面
 * 停机不能因为 collector 不可达而卡住进程。
 */
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5000;

export interface OtelTracingRuntimeOptions {
  /** OTLP/HTTP collector 基址或完整 `/v1/traces` URL。 */
  endpoint: string;
  serviceName: string;
  /** OTel 标准采样口径；不认识的取值按 parentbased_always_on 处理。 */
  sampler?: string;
  /** traceidratio / parentbased_traceidratio 的 0~1 比例。 */
  samplerArg?: string;
  /**
   * 附加到 OTLP/HTTP 请求的 header（通常是认证/租户标识）。仅非空对象
   * 才传给 exporter；空对象/undefined = 不显式配置，保持 R34 行为。
   * 值属秘密，本 runtime 的告警/错误文案绝不打印它们。
   */
  headers?: Record<string, string>;
  /**
   * `none` / `gzip`（大小写不敏感）。合法值显式传给 exporter；空 =
   * 不配置；其它值告警后按 exporter 默认 none 处理（告警不含原值）。
   */
  compression?: string;
  /** 单次 OTLP 导出超时（毫秒）；非法/缺省由 exporter 用 SDK 默认 10000。 */
  timeoutMillis?: number;
  /**
   * R36 platform-otlp-tls：OTLP/HTTPS 自定义 CA 文件路径（PEM）。
   * 对应 OTEL_EXPORTER_OTLP_CERTIFICATE；只配路径才读盘，读失败/非法告警后
   * 忽略并保持 Node 默认 CA 校验。未配置 = R35 行为（不传 httpAgentOptions）。
   */
  tlsCertificatePath?: string;
  /** R36：mTLS 客户端证书路径（OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE，PEM）。 */
  tlsClientCertificatePath?: string;
  /** R36：mTLS 客户端私钥路径（OTEL_EXPORTER_OTLP_CLIENT_KEY，PEM）。 */
  tlsClientKeyPath?: string;
  /** forceFlush / shutdown 各自的上限；缺省 DEFAULT_SHUTDOWN_TIMEOUT_MS。 */
  shutdownTimeoutMs?: number;
  /**
   * 非致命配置问题的告警出口（未知 sampler / 非法 compression）。回调
   * 自身抛错会被吞掉——telemetry 不能打断主链。文案不含任何配置原值。
   */
  onWarning?: (message: string) => void;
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

/** onWarning 是外部注入回调：它抛错也只能吞掉，绝不让追踪打断主链。 */
function emitWarning(
  onWarning: ((message: string) => void) | undefined,
  message: string,
): void {
  if (!onWarning) return;
  try {
    onWarning(message);
  } catch {
    // 故意的：告警通道故障 ≠ 追踪/业务故障。
  }
}

function resolveShutdownTimeout(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_SHUTDOWN_TIMEOUT_MS;
  }
  return Math.max(1, Math.floor(value));
}

/**
 * 给 `provider.shutdown()` 加本地超时。sdk 3.1.2 的 shutdown 没有 timeout
 * 参数（内部会等导出完成，export 自身受 exporter timeoutMillis 约束），
 * 因此这里用 Promise.race；race 已经给底层 promise 挂了 handler，超时后
 * 它再 reject 也不会变成 unhandled。timer 在 settle 时清除（含 reject）。
 */
function raceWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} 超时（${timeoutMs}ms）`)),
      timeoutMs,
    );
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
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

/**
 * 组装 OTLPTraceExporter 构造参数（R35 原有字段 + R36 TLS agent 选项）。
 *
 * - 没有任何 TLS 配置时不写 `httpAgentOptions` 键：配置对象与 R35 逐字一致
 *   （不无条件加空 agent 选项）。
 * - 只要配置了任一 TLS 路径（即使材料校验失败）就显式传
 *   `{ keepAlive: true, ...validMaterial }`：exporter 0.302 自己也会读那三个
 *   TLS env 作 fallback，显式 httpAgentOptions 覆盖该 fallback，保证半套
 *   cert/key 或坏材料不会绕过 resolveOtlpTlsMaterial 的成对/有效性校验。
 * - `rejectUnauthorized` 永不由我们设置：Node https.Agent 默认 true。
 */
export function buildOtlpExporterConfig(
  options: OtelTracingRuntimeOptions,
  tls?: OtlpTlsResolution,
): OtlpExporterConfig {
  const exporterConfig: OtlpExporterConfig = {
    url: resolveOtlpTracesUrl(options.endpoint),
  };
  if (options.headers && Object.keys(options.headers).length > 0) {
    exporterConfig.headers = { ...options.headers };
  }
  const compression = normalizeOtlpCompression(options.compression);
  if (compression) {
    exporterConfig.compression =
      compression as OtlpExporterConfig["compression"];
  }
  if (
    typeof options.timeoutMillis === "number" &&
    Number.isFinite(options.timeoutMillis) &&
    options.timeoutMillis > 0
  ) {
    exporterConfig.timeoutMillis = Math.max(
      1,
      Math.floor(options.timeoutMillis),
    );
  }
  if (tls?.configured) {
    exporterConfig.httpAgentOptions = { keepAlive: true, ...tls.material };
  }
  return exporterConfig;
}

export function createOtelTracingRuntime(
  options: OtelTracingRuntimeOptions,
): OtelTracingRuntime {
  if (!options.exporter && !options.endpoint.trim()) {
    throw new Error("未提供测试 exporter 时必须配置 OTLP endpoint");
  }

  const samplerName = (options.sampler ?? "").trim();
  if (samplerName && !isKnownOtelSampler(samplerName)) {
    emitWarning(
      options.onWarning,
      "OTEL_TRACES_SAMPLER 值无法识别，已回落 parentbased_always_on",
    );
  }
  const compression = normalizeOtlpCompression(options.compression);
  if ((options.compression ?? "").trim() && !compression) {
    emitWarning(
      options.onWarning,
      "OTEL_EXPORTER_OTLP_COMPRESSION 无法识别（仅支持 none/gzip），已按 none 处理",
    );
  }
  const shutdownTimeoutMs = resolveShutdownTimeout(options.shutdownTimeoutMs);
  // R36：只有真实 exporter 路径才读 TLS 文件（注入 exporter 的测试接缝不读盘）。
  const tls = options.exporter
    ? undefined
    : resolveOtlpTlsMaterial({
        certificatePath: options.tlsCertificatePath,
        clientCertificatePath: options.tlsClientCertificatePath,
        clientKeyPath: options.tlsClientKeyPath,
      });
  if (tls) {
    for (const warning of tls.warnings) {
      emitWarning(options.onWarning, warning);
    }
    if (tls.configured && !/^https:\/\//i.test(options.endpoint.trim())) {
      emitWarning(
        options.onWarning,
        "已配置 OTLP TLS 证书，但 OTEL_EXPORTER_OTLP_ENDPOINT 不是 https://，TLS 配置不会生效",
      );
    }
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
    const exporterConfig = buildOtlpExporterConfig(options, tls);
    exporter = new otlpHttp.OTLPTraceExporter(exporterConfig);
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
      // sdk 自己按 processor 建 timer；超时 reject errors 数组（不是 Error）。
      return provider.forceFlush({ timeoutMillis: shutdownTimeoutMs });
    },
    shutdown() {
      return raceWithTimeout(
        Promise.resolve(provider.shutdown()),
        shutdownTimeoutMs,
        "OpenTelemetry shutdown",
      );
    },
  };
}
