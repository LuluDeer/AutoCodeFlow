import { Injectable, Logger, OnModuleDestroy, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { randomBytes } from "crypto";
import { AsyncLocalStorage } from "async_hooks";
import {
  generateTraceparent,
  extractTraceId,
  buildTraceparent,
} from "./traceparent.util";
import { createOtelTracingRuntime } from "./otel-tracing.runtime";
import type {
  OtelStartedSpan,
  OtelTracingRuntime,
} from "./otel-tracing.runtime";
import { redactSensitiveValues } from "./otel-tracing.options";

/**
 * OBS-01 / F3a / F3b: 极薄 span 管理（进程内父子 + 可选 OTel 外发）。
 *
 * - OTEL_ENABLED=false（默认）：所有方法先短路——不产 span、不写
 *   AsyncLocalStorage、不生成 traceparent、不加载 OTel SDK，零行为变化。
 * - OTEL_ENABLED=true 且未配 OTEL_EXPORTER_OTLP_ENDPOINT：保持原「进程内
 *   span + 结构化日志」；SDK 懒加载边界见 otel-tracing.runtime.ts，不发起
 *   任何出站。
 * - OTEL_ENABLED=true 且配 endpoint：首次 startSpan 懒加载 @opentelemetry/
 *   sdk-trace 3.x TracerProvider 与 OTLP/HTTP exporter（BatchSpanProcessor），
 *   把 startSpan/end 映射为 OTel span（沿用任务 traceId，父子关系由本进程
 *   AsyncLocalStorage 栈传入）；OnModuleDestroy 负责 forceFlush + shutdown，
 *   两者各自受 `OTEL_SHUTDOWN_TIMEOUT_MS`（默认 5000ms）约束，collector
 *   不可达时停机不会无限挂起。
 *   采样口径由 OTEL_TRACES_SAMPLER / OTEL_TRACES_SAMPLER_ARG 控制；未知
 *   sampler 名告警一次并回落 parentbased_always_on。
 * - OTLP/HTTP 认证/租户 header 由 `OTEL_EXPORTER_OTLP_HEADERS` 提供
 *   （W3C key=value 列表，值可 percent-encode）；压缩由
 *   `OTEL_EXPORTER_OTLP_COMPRESSION`（none/gzip）、单次导出超时由
 *   `OTEL_EXPORTER_OTLP_TIMEOUT_MS` 控制。**header 值是秘密**：本服务的
 *   OTel 告警统一经 redactSensitiveValues 脱敏，绝不把值写进日志/错误。
 *
 * span 树在本进程内自管理（AsyncLocalStorage 串联父子）并输出结构化日志
 * （`[trace] start/end` 行）；只有配置了 collector endpoint 才额外外发。
 */

/** 进程内 span 记录（日志输出形态；OTel 外发由 runtime 另行映射）。 */
export interface TraceSpan {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  startedAt: number;
  endedAt?: number;
  attributes?: Record<string, unknown>;
  error?: string;
}

/**
 * 进程内 span 上下文（F3a）：只用于同一 TracingService 实例的父子关联与
 * end 恢复。previous 指向 start 时的上一上下文（可能属于另一个 traceId，
 * 只用于恢复，绝不拿来当 parentSpanId）。
 */
interface LocalSpanContext {
  readonly traceId: string;
  readonly spanId: string;
  readonly previous?: LocalSpanContext;
  /** OTel 采样结果（TraceFlags.SAMPLED）；无 OTel 时恒 false，仅作子 span 父标志。 */
  readonly sampled: boolean;
  ended: boolean;
}

const OTEL_TRACE_ID_RE = /^[0-9a-f]{32}$/;

function randomHexId(bytes: number): string {
  return randomBytes(bytes).toString("hex");
}

@Injectable()
export class TracingService implements OnModuleDestroy {
  private readonly logger = new Logger(TracingService.name);
  private readonly enabled: boolean;
  private readonly otlpEndpoint?: string;
  private readonly tracesSampler: string;
  private readonly tracesSamplerArg?: string;
  /** OTLP/HTTP header（认证/租户）；值属秘密，只用于透传与告警脱敏。 */
  private readonly otlpHeaders?: Record<string, string>;
  private readonly otlpCompression?: string;
  private readonly otlpTimeoutMs?: number;
  private readonly shutdownTimeoutMs?: number;
  /** R36：OTLP/HTTPS TLS/mTLS 文件路径（只在 runtime 建 exporter 时读盘）。 */
  private readonly otlpTlsCertificatePath?: string;
  private readonly otlpTlsClientCertificatePath?: string;
  private readonly otlpTlsClientKeyPath?: string;
  /** undefined = 尚未尝试初始化；null = 未配置 endpoint 或初始化失败（降级仅日志）。 */
  private otelRuntime: OtelTracingRuntime | null | undefined;
  private readonly spanContext = new AsyncLocalStorage<
    LocalSpanContext | undefined
  >();

  constructor(@Optional() configService?: ConfigService) {
    // @Optional：既有单测装配（直接 new / 未提供 ConfigService 的模块）
    // 降级为 disabled——与「默认关闭」语义一致，零破坏。
    this.enabled = configService?.get<boolean>("tracing.enabled") ?? false;
    this.otlpEndpoint =
      configService?.get<string>("tracing.otlpEndpoint")?.trim() || undefined;
    this.tracesSampler =
      configService?.get<string>("tracing.tracesSampler") ||
      "parentbased_always_on";
    this.tracesSamplerArg =
      configService?.get<string>("tracing.tracesSamplerArg")?.trim() ||
      undefined;
    const headers = configService?.get<Record<string, string>>(
      "tracing.otlpHeaders",
    );
    this.otlpHeaders =
      headers && Object.keys(headers).length > 0 ? { ...headers } : undefined;
    this.otlpCompression =
      configService?.get<string>("tracing.otlpCompression")?.trim() ||
      undefined;
    this.otlpTimeoutMs = configService?.get<number>("tracing.otlpTimeoutMs");
    this.shutdownTimeoutMs = configService?.get<number>(
      "tracing.shutdownTimeoutMs",
    );
    this.otlpTlsCertificatePath =
      configService?.get<string>("tracing.otlpTlsCertificatePath")?.trim() ||
      undefined;
    this.otlpTlsClientCertificatePath =
      configService
        ?.get<string>("tracing.otlpTlsClientCertificatePath")
        ?.trim() || undefined;
    this.otlpTlsClientKeyPath =
      configService?.get<string>("tracing.otlpTlsClientKeyPath")?.trim() ||
      undefined;
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * 测试可覆写的 OTel runtime 工厂。生产仅在 enabled 且配了 endpoint 时
   * 懒创建；未配 endpoint 返回 null（保持仅日志、不加载 SDK）。
   */
  protected createOtelRuntime(): OtelTracingRuntime | null {
    if (!this.enabled || !this.otlpEndpoint) return null;
    return createOtelTracingRuntime({
      endpoint: this.otlpEndpoint,
      serviceName: "admin-api",
      sampler: this.tracesSampler,
      samplerArg: this.tracesSamplerArg,
      headers: this.otlpHeaders,
      compression: this.otlpCompression,
      timeoutMillis: this.otlpTimeoutMs,
      shutdownTimeoutMs: this.shutdownTimeoutMs,
      tlsCertificatePath: this.otlpTlsCertificatePath,
      tlsClientCertificatePath: this.otlpTlsClientCertificatePath,
      tlsClientKeyPath: this.otlpTlsClientKeyPath,
      onWarning: (message) => this.warnOtel(message),
    });
  }

  /** OTel 告警统一出口：先把 header 值（秘密）从文案里抹掉再进日志。 */
  private warnOtel(message: string): void {
    this.logger.warn(
      redactSensitiveValues(
        message,
        this.otlpHeaders ? Object.values(this.otlpHeaders) : undefined,
      ),
    );
  }

  private resolveOtelRuntime(): OtelTracingRuntime | null {
    if (!this.enabled) return null;
    if (this.otelRuntime !== undefined) return this.otelRuntime;
    try {
      this.otelRuntime = this.createOtelRuntime();
    } catch (error) {
      this.otelRuntime = null;
      this.warnOtel(
        `[trace] OpenTelemetry SDK 初始化失败，降级为仅日志：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return this.otelRuntime ?? null;
  }

  /** 生成新 trace 根（traceparent 头值形态）。disabled 时返回 null。 */
  startTrace(): string | null {
    if (!this.enabled) return null;
    return generateTraceparent();
  }

  /**
   * 从入站 traceparent 头提取 traceId（回调回传关联）。
   * 空头/畸形头 fail-open 返回 null，绝不阻断主链。
   */
  extractContext(traceparentHeader: string | undefined | null): string | null {
    if (!this.enabled) return null;
    return extractTraceId(traceparentHeader);
  }

  /**
   * 注入出站请求头（dispatch 指令透传给执行器）。disabled 或 traceparent
   * 非法时返回原对象（不带头）——调用方零分支消费。
   */
  injectContext(
    headers: Record<string, string>,
    traceparent: string | null | undefined,
  ): Record<string, string> {
    if (!this.enabled || !traceparent) return headers;
    const traceId = extractTraceId(traceparent);
    if (!traceId) return headers;
    return { ...headers, traceparent };
  }

  /**
   * 开一个进程内 span 并挂到当前上下文（AsyncLocalStorage 父子串联）。
   * disabled 时返回 no-op endSpan。enabled 时记录 start 日志行。
   *
   * 边界（F3a 审计）：`enterWith` 作用于「当前异步执行上下文」，不是
   * 回调作用域。同一同步上下文中连续开两个未结束 span 会形成父子链；
   * 真正的并发兄弟必须各自在自己的异步分支里 start（或先结束前者）。
   * end 只在本 span 仍是栈顶时恢复 previous，并跳过已结束祖先；重复或
   * 乱序 end 不抛错、也不会把上下文改回已结束的 span。
   */
  startSpan(
    traceId: string | null | undefined,
    name: string,
    attributes?: Record<string, unknown>,
  ): (error?: string) => void {
    if (!this.enabled || !traceId || !OTEL_TRACE_ID_RE.test(traceId)) {
      return () => {};
    }
    const previous = this.spanContext.getStore();
    // 只有「同 traceId 且仍存活」的当前 span 才能当父；不同 trace 的上下文
    // 只保留在 previous 里供 end 恢复，绝不错挂 parentSpanId。
    const sameTraceParent =
      previous && previous.traceId === traceId && !previous.ended
        ? previous
        : null;
    const parentSpanId = sameTraceParent?.spanId ?? null;
    const runtime = this.resolveOtelRuntime();
    let otelSpan: OtelStartedSpan | null = null;
    if (runtime) {
      try {
        otelSpan = runtime.startSpan({
          traceId,
          parentSpanId,
          parentSampled: sameTraceParent?.sampled ?? false,
          name,
          attributes,
        });
      } catch (error) {
        // 追踪永远不能打断主链：首次 OTel 失败即停用 runtime，后续仅日志。
        this.otelRuntime = null;
        this.warnOtel(
          `[trace] OpenTelemetry span 创建失败，降级为仅日志：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    const spanId = otelSpan?.spanId ?? randomHexId(8);
    const span: TraceSpan = {
      traceId,
      spanId,
      parentSpanId,
      name,
      startedAt: Date.now(),
      attributes,
    };
    const current: LocalSpanContext = {
      traceId,
      spanId,
      previous,
      sampled: otelSpan?.sampled ?? false,
      ended: false,
    };
    // 审计建议的 enterWith 方案：保存 previous 并在 end 时恢复。
    this.spanContext.enterWith(current);
    this.logger.log(
      `[trace] start span=${spanId} trace=${traceId} parent=${parentSpanId ?? "null"} name=${name}` +
        (attributes ? ` attrs=${JSON.stringify(attributes)}` : ""),
    );
    let ended = false;
    return (error?: string) => {
      if (ended) return;
      ended = true;
      current.ended = true;
      span.endedAt = Date.now();
      if (error) span.error = error;
      this.logger.log(
        `[trace] end span=${spanId} trace=${traceId} name=${name} durationMs=${span.endedAt - span.startedAt}` +
          (error ? ` error=${error}` : ""),
      );
      if (otelSpan) {
        try {
          otelSpan.end(error);
        } catch (otelError) {
          this.warnOtel(
            `[trace] OpenTelemetry span end 失败（已忽略）：${otelError instanceof Error ? otelError.message : String(otelError)}`,
          );
        }
      }
      // 只有本 span 仍是栈顶时才恢复：乱序结束外层时不能覆盖仍在进行的内层。
      // 恢复链跳过已结束祖先（外层先 end 后，内层 end 不能把上下文恢复成
      // 已结束的外层）。
      if (this.spanContext.getStore() === current) {
        let restore = current.previous;
        while (restore?.ended) restore = restore.previous;
        this.spanContext.enterWith(restore);
      }
    };
  }

  /** Nest 关闭时先 flush 再 shutdown OTel；未初始化/未配 endpoint 时 no-op。 */
  async onModuleDestroy(): Promise<void> {
    const runtime = this.otelRuntime;
    this.otelRuntime = null;
    if (!runtime) return;
    try {
      await runtime.forceFlush();
    } catch (error) {
      this.warnOtel(
        `[trace] OpenTelemetry forceFlush 失败（继续 shutdown）：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    try {
      await runtime.shutdown();
    } catch (error) {
      this.warnOtel(
        `[trace] OpenTelemetry shutdown 失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * 构造回传用 traceparent 头值（executor 回调带 traceparent 头时的解析
   * 对侧：admin 在响应头回传 traceparent 供抓包关联，及内部构造校验）。
   */
  buildTraceparentFromTraceId(
    traceId: string | null | undefined,
  ): string | null {
    if (!this.enabled) return null;
    return buildTraceparent(traceId);
  }

  /** traceId 合法性守卫（落库前校验——脏值不入库）。 */
  isValidTraceId(traceId: string | null | undefined): traceId is string {
    return typeof traceId === "string" && OTEL_TRACE_ID_RE.test(traceId);
  }
}
