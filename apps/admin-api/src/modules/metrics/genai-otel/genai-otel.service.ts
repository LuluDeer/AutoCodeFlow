import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { AppError } from "../../../common/errors/app-error";
import { getEnvVar } from "../../../config/env";
import { TracingService } from "../../../common/tracing/tracing.service";
import {
  ExportOtlpJsonDto,
  ExportOtlpJsonResponseDto,
  GenAiOtelConfigResponseDto,
  GenAiTraceListResponseDto,
  GenAiTraceWaterfallResponseDto,
  ListGenAiTracesQueryDto,
  RecordSampleTraceDto,
  RecordSampleTraceResponseDto,
} from "./dto/genai-otel.dto";
import {
  GEN_AI_ALLOWED_ATTRIBUTE_KEYS,
  GEN_AI_BLOCKED_KEY_PATTERNS,
  GEN_AI_DEFAULT_SERVICE_NAME,
  GEN_AI_OPERATIONS,
  GEN_AI_SEMCONV_VERSION,
  GEN_AI_SPAN_KINDS,
  GEN_AI_SPAN_STATUSES,
} from "./genai-otel.types";
import type {
  FinishGenAiSpanInput,
  GenAiOperation,
  GenAiSpanRecord,
  GenAiSpanStatus,
  GenAiTraceSummary,
  RecordGenAiSpanInput,
  StartGenAiSpanHandle,
  StartGenAiSpanInput,
} from "./genai-otel.types";
import {
  buildGenAiSpanAttributes,
  buildOtlpTracePayload,
  computeTraceWaterfall,
  defaultSpanKindForOperation,
  defaultSpanName,
  extractRedactedEndpointHost,
  generateW3cSpanId,
  generateW3cTraceId,
  isGenAiOperation,
  normalizeW3cSpanId,
  normalizeW3cTraceId,
  resolveRingCapacity,
  scrubSpanText,
  summarizeTraceSpans,
  synthesizeDiagnosticSampleSpans,
} from "./genai-otel.util";

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;
const DEFAULT_EXPORT_LIMIT = 20;
const MAX_EXPORT_LIMIT = 100;

@Injectable()
export class GenAiOtelService {
  private readonly logger = new Logger(GenAiOtelService.name);
  private readonly ringCapacity: number;
  private readonly serviceName: string;
  private readonly serviceVersion: string;
  private readonly deploymentEnv: string;
  private readonly ring: GenAiSpanRecord[] = [];
  private totalRecordedSpans = 0;
  private evictedSpans = 0;

  constructor(
    @Optional() private readonly configService?: ConfigService,
    @Optional() private readonly tracingService?: TracingService,
  ) {
    // ConfigService is preferred in Nest DI; getEnvVar fallback covers standalone
    // unit instantiation without ConfigModule (ARCH-27 / metrics-scraper precedent).
    const rawCapacity =
      this.configService?.get<unknown>("GENAI_OTEL_RING_CAPACITY") ??
      getEnvVar("GENAI_OTEL_RING_CAPACITY");
    this.ringCapacity = resolveRingCapacity(rawCapacity);

    const rawServiceName =
      this.configService?.get<string>("OTEL_SERVICE_NAME") ??
      getEnvVar("OTEL_SERVICE_NAME");
    this.serviceName =
      scrubSpanText(rawServiceName || GEN_AI_DEFAULT_SERVICE_NAME, 128) ||
      GEN_AI_DEFAULT_SERVICE_NAME;

    const rawVersion =
      this.configService?.get<string>("APP_VERSION") ??
      getEnvVar("npm_package_version");
    this.serviceVersion = scrubSpanText(rawVersion || "1.0.0", 64) || "1.0.0";

    const rawEnv =
      this.configService?.get<string>("NODE_ENV") ?? getEnvVar("NODE_ENV");
    this.deploymentEnv =
      scrubSpanText(rawEnv || "development", 64) || "development";
  }

  /**
   * Records a completed GenAI span into the bounded FIFO ring buffer with
   * strict metadata-only `gen_ai.*` attribute scrubbing.
   *
   * When global OpenTelemetry tracing is enabled, optionally mirrors the
   * sanitized span to `TracingService` (fail-open).
   */
  recordSpan(
    input: RecordGenAiSpanInput,
    options: { skipOtelDelegate?: boolean } = {},
  ): GenAiSpanRecord {
    const traceId = normalizeW3cTraceId(input.traceId) ?? generateW3cTraceId();
    const spanId = normalizeW3cSpanId(input.spanId) ?? generateW3cSpanId();
    const parentSpanId = normalizeW3cSpanId(input.parentSpanId);

    const operation: GenAiOperation = isGenAiOperation(input.operation)
      ? input.operation
      : "chat";
    const attributes = buildGenAiSpanAttributes({ ...input, operation });

    const system = String(attributes["gen_ai.system"] ?? "unknown");
    const requestModel =
      typeof attributes["gen_ai.request.model"] === "string"
        ? attributes["gen_ai.request.model"]
        : null;
    const responseModel =
      typeof attributes["gen_ai.response.model"] === "string"
        ? attributes["gen_ai.response.model"]
        : null;
    const finishReasons = Array.isArray(
      attributes["gen_ai.response.finish_reasons"],
    )
      ? [...attributes["gen_ai.response.finish_reasons"]]
      : [];
    const sessionId =
      typeof attributes["acf.session.id"] === "string"
        ? attributes["acf.session.id"]
        : null;
    const employeeId =
      typeof attributes["acf.employee.id"] === "string"
        ? attributes["acf.employee.id"]
        : null;
    const toolName =
      typeof attributes["acf.tool.name"] === "string"
        ? attributes["acf.tool.name"]
        : null;
    const degradedModality =
      typeof attributes["acf.degraded_modality"] === "string"
        ? attributes["acf.degraded_modality"]
        : null;

    const tokensIn =
      typeof attributes["gen_ai.usage.input_tokens"] === "number"
        ? attributes["gen_ai.usage.input_tokens"]
        : 0;
    const tokensOut =
      typeof attributes["gen_ai.usage.output_tokens"] === "number"
        ? attributes["gen_ai.usage.output_tokens"]
        : 0;
    const cacheReadTokens =
      typeof attributes["gen_ai.usage.cache_read_input_tokens"] === "number"
        ? attributes["gen_ai.usage.cache_read_input_tokens"]
        : 0;
    const cacheCreationTokens =
      typeof attributes["gen_ai.usage.cache_creation_input_tokens"] === "number"
        ? attributes["gen_ai.usage.cache_creation_input_tokens"]
        : 0;
    const costMicroUsd =
      typeof attributes["acf.cost.micro_usd"] === "number"
        ? attributes["acf.cost.micro_usd"]
        : 0;

    const errorMessage = input.errorMessage
      ? scrubSpanText(input.errorMessage, 512) || null
      : null;

    const status: GenAiSpanStatus =
      input.status ?? (errorMessage ? "error" : "ok");
    const kind = input.kind ?? defaultSpanKindForOperation(operation);
    const name =
      (input.name ? scrubSpanText(input.name, 160) : "") ||
      defaultSpanName(operation, requestModel, toolName);

    const nowMs = Date.now();
    const startTimeMs =
      typeof input.startTimeMs === "number" &&
      Number.isFinite(input.startTimeMs)
        ? Math.max(0, Math.trunc(input.startTimeMs))
        : nowMs;
    const endTimeMs =
      typeof input.endTimeMs === "number" && Number.isFinite(input.endTimeMs)
        ? Math.max(startTimeMs, Math.trunc(input.endTimeMs))
        : Math.max(startTimeMs, nowMs);

    const record: GenAiSpanRecord = {
      traceId,
      spanId,
      parentSpanId,
      name,
      operation,
      kind,
      status,
      system,
      requestModel,
      responseModel,
      finishReasons,
      sessionId,
      employeeId,
      toolName,
      degradedModality,
      errorMessage,
      startTimeMs,
      endTimeMs,
      tokensIn,
      tokensOut,
      cacheReadTokens,
      cacheCreationTokens,
      costMicroUsd,
      attributes,
    };

    this.pushToRing(record);

    if (!options.skipOtelDelegate) {
      this.mirrorCompletedSpanToOtel(record);
    }

    return this.cloneSpan(record);
  }

  /**
   * Starts a live GenAI span handle for `AiService` / `AgentRuntimeService`
   * instrumentation. Calling `end()` is idempotent, closes any delegated live
   * OTel span fail-open, and persists the sanitized span into the FIFO ring.
   */
  startGenAiSpan(input: StartGenAiSpanInput): StartGenAiSpanHandle {
    const traceId = normalizeW3cTraceId(input.traceId) ?? generateW3cTraceId();
    const spanId = generateW3cSpanId();
    const parentSpanId = normalizeW3cSpanId(input.parentSpanId);
    const startedAtMs =
      typeof input.startTimeMs === "number" &&
      Number.isFinite(input.startTimeMs)
        ? Math.max(0, Math.trunc(input.startTimeMs))
        : Date.now();

    const operation: GenAiOperation = isGenAiOperation(input.operation)
      ? input.operation
      : "chat";
    const initialAttrs = buildGenAiSpanAttributes({ ...input, operation });
    const spanName =
      (input.name ? scrubSpanText(input.name, 160) : "") ||
      defaultSpanName(operation, input.requestModel, input.toolName);

    let endDelegatedSpan: ((error?: string) => void) | null = null;
    if (this.tracingService?.isEnabled) {
      try {
        endDelegatedSpan = this.tracingService.startSpan(
          traceId,
          spanName,
          initialAttrs,
        );
      } catch (err: unknown) {
        this.logger.warn(
          `[genai-otel] Delegated OTel startSpan failed (ignored): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    let finishedRecord: GenAiSpanRecord | null = null;

    return {
      traceId,
      spanId,
      parentSpanId,
      startedAtMs,
      end: (finish: FinishGenAiSpanInput = {}): GenAiSpanRecord => {
        if (finishedRecord) {
          return this.cloneSpan(finishedRecord);
        }

        const mergedExtra =
          input.extraAttributes || finish.extraAttributes
            ? {
                ...(input.extraAttributes ?? {}),
                ...(finish.extraAttributes ?? {}),
              }
            : undefined;

        const safeErr = finish.errorMessage
          ? scrubSpanText(finish.errorMessage, 512) || null
          : null;

        if (endDelegatedSpan) {
          try {
            endDelegatedSpan(safeErr ?? undefined);
          } catch (err: unknown) {
            this.logger.warn(
              `[genai-otel] Delegated OTel endSpan failed (ignored): ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
          }
          endDelegatedSpan = null;
        }

        finishedRecord = this.recordSpan(
          {
            ...input,
            traceId,
            spanId,
            parentSpanId,
            name: spanName,
            operation,
            responseModel: finish.responseModel ?? input.responseModel,
            finishReasons: finish.finishReasons ?? input.finishReasons,
            inputTokens: finish.inputTokens ?? input.inputTokens,
            outputTokens: finish.outputTokens ?? input.outputTokens,
            cacheReadInputTokens:
              finish.cacheReadInputTokens ?? input.cacheReadInputTokens,
            cacheCreationInputTokens:
              finish.cacheCreationInputTokens ?? input.cacheCreationInputTokens,
            costMicroUsd: finish.costMicroUsd ?? input.costMicroUsd,
            degradedModality: finish.degradedModality ?? input.degradedModality,
            extraAttributes: mergedExtra,
            status: finish.status ?? (safeErr ? "error" : "ok"),
            errorMessage: safeErr,
            startTimeMs: startedAtMs,
            endTimeMs: finish.endTimeMs ?? Date.now(),
          },
          { skipOtelDelegate: true },
        );

        return this.cloneSpan(finishedRecord);
      },
    };
  }

  /**
   * Lists grouped GenAI traces from the bounded FIFO ring buffer, newest first.
   */
  listTraces(query: ListGenAiTracesQueryDto = {}): GenAiTraceListResponseDto {
    const grouped = this.groupSpansByTrace();

    const sessionFilter = query.sessionId?.trim() || null;
    const modelFilter = query.model?.trim().toLowerCase() || null;
    const systemFilter = query.system?.trim().toLowerCase() || null;
    const operationFilter = query.operation ?? null;
    const statusFilter = query.status ?? null;

    const rawLimit = query.limit ?? DEFAULT_LIST_LIMIT;
    const limit = Math.min(MAX_LIST_LIMIT, Math.max(1, Math.trunc(rawLimit)));

    const matched: Array<{ summary: GenAiTraceSummary; startedAtMs: number }> =
      [];

    for (const spans of grouped.values()) {
      const summary = summarizeTraceSpans(spans);

      if (
        sessionFilter &&
        summary.sessionId !== sessionFilter &&
        !spans.some((s) => s.sessionId === sessionFilter)
      ) {
        continue;
      }

      if (modelFilter) {
        const modelHit =
          (summary.model?.toLowerCase().includes(modelFilter) ?? false) ||
          spans.some(
            (s) =>
              (s.requestModel?.toLowerCase().includes(modelFilter) ?? false) ||
              (s.responseModel?.toLowerCase().includes(modelFilter) ?? false),
          );
        if (!modelHit) continue;
      }

      if (systemFilter) {
        const systemHit =
          summary.system.toLowerCase() === systemFilter ||
          spans.some((s) => s.system.toLowerCase() === systemFilter);
        if (!systemHit) continue;
      }

      if (operationFilter) {
        const opHit =
          summary.rootOperation === operationFilter ||
          spans.some((s) => s.operation === operationFilter);
        if (!opHit) continue;
      }

      if (statusFilter && summary.status !== statusFilter) {
        continue;
      }

      const minStart = Math.min(...spans.map((s) => s.startTimeMs));
      matched.push({ summary, startedAtMs: minStart });
    }

    matched.sort((a, b) => {
      if (b.startedAtMs !== a.startedAtMs) {
        return b.startedAtMs - a.startedAtMs;
      }
      return a.summary.traceId < b.summary.traceId
        ? -1
        : a.summary.traceId > b.summary.traceId
          ? 1
          : 0;
    });

    const total = matched.length;
    const items = matched.slice(0, limit).map((entry) => entry.summary);

    return {
      items,
      total,
      ringSize: this.ring.length,
      ringCapacity: this.ringCapacity,
      truncated: total > items.length,
    };
  }

  /**
   * Returns the full nested waterfall tree and flat DFS span breakdown for a
   * specific W3C `traceId`.
   */
  getTraceWaterfall(traceId: string): GenAiTraceWaterfallResponseDto {
    const normalized = normalizeW3cTraceId(traceId);
    if (!normalized) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "Invalid W3C traceId: expected 32 non-zero hexadecimal characters",
      });
    }

    const spans = this.ring.filter((s) => s.traceId === normalized);
    if (spans.length === 0) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `GenAI trace "${normalized}" was not found in the active ring buffer`,
      });
    }

    return computeTraceWaterfall(spans);
  }

  /**
   * Exports sanitized spans in OTLP/JSON format (`resourceSpans[0].scopeSpans[0].spans[]`)
   * accompanied by a deterministic canonical-JSON SHA-256 digest.
   */
  exportOtlpJson(dto: ExportOtlpJsonDto = {}): ExportOtlpJsonResponseDto {
    let targetSpans: GenAiSpanRecord[] = [];
    let synthesizedSample = false;

    if (dto.traceId) {
      const normalized = normalizeW3cTraceId(dto.traceId);
      if (!normalized) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail:
            "Invalid W3C traceId: expected 32 non-zero hexadecimal characters",
        });
      }
      targetSpans = this.ring.filter((s) => s.traceId === normalized);
      if (targetSpans.length === 0) {
        throw new AppError("STATUS_NOT_FOUND", {
          detail: `GenAI trace "${normalized}" was not found in the active ring buffer`,
        });
      }
    } else {
      const grouped = this.groupSpansByTrace();
      const rawLimit = dto.limit ?? DEFAULT_EXPORT_LIMIT;
      const traceLimit = Math.min(
        MAX_EXPORT_LIMIT,
        Math.max(1, Math.trunc(rawLimit)),
      );

      const orderedGroups = [...grouped.entries()]
        .map(([tid, spans]) => ({
          traceId: tid,
          spans,
          startedAtMs: Math.min(...spans.map((s) => s.startTimeMs)),
        }))
        .sort((a, b) => {
          if (b.startedAtMs !== a.startedAtMs) {
            return b.startedAtMs - a.startedAtMs;
          }
          return a.traceId < b.traceId ? -1 : a.traceId > b.traceId ? 1 : 0;
        })
        .slice(0, traceLimit);

      for (const group of orderedGroups) {
        targetSpans.push(...group.spans);
      }

      if (targetSpans.length === 0 && dto.includeSampleWhenEmpty) {
        targetSpans = synthesizeDiagnosticSampleSpans();
        synthesizedSample = true;
      }
    }

    const built = buildOtlpTracePayload(targetSpans, {
      serviceName: dto.serviceName || this.serviceName,
      serviceVersion: dto.serviceVersion || this.serviceVersion,
      deploymentEnv: dto.deploymentEnv || this.deploymentEnv,
    });

    return {
      format: "otlp/json",
      specVersion: GEN_AI_SEMCONV_VERSION,
      exportedAt: new Date().toISOString(),
      traceCount: built.traceCount,
      spanCount: built.spanCount,
      synthesizedSample,
      payloadSha256: built.payloadSha256,
      payload: built.payload,
    };
  }

  /**
   * Records a synthetic diagnostic 3-span GenAI trace (`chat` -> `execute_tool`
   * -> `chat`) into the active ring buffer so operators can verify the
   * waterfall inspector and OTLP export pipeline immediately.
   */
  recordDiagnosticSample(
    dto: RecordSampleTraceDto = {},
  ): RecordSampleTraceResponseDto {
    const synthetic = synthesizeDiagnosticSampleSpans({
      sessionId: dto.sessionId,
      employeeId: dto.employeeId,
      system: dto.system,
      model: dto.model,
      includeError: dto.includeError,
    });

    const recorded = synthetic.map((span) =>
      this.recordSpan({
        traceId: span.traceId,
        spanId: span.spanId,
        parentSpanId: span.parentSpanId,
        name: span.name,
        operation: span.operation,
        kind: span.kind,
        status: span.status,
        system: span.system,
        requestModel: span.requestModel,
        responseModel: span.responseModel,
        finishReasons: span.finishReasons,
        inputTokens: span.tokensIn,
        outputTokens: span.tokensOut,
        cacheReadInputTokens: span.cacheReadTokens,
        cacheCreationInputTokens: span.cacheCreationTokens,
        sessionId: span.sessionId,
        employeeId: span.employeeId,
        toolName: span.toolName,
        costMicroUsd: span.costMicroUsd,
        degradedModality: span.degradedModality,
        errorMessage: span.errorMessage,
        startTimeMs: span.startTimeMs,
        endTimeMs: span.endTimeMs,
      }),
    );

    const summary = summarizeTraceSpans(recorded);
    const waterfall = computeTraceWaterfall(recorded);

    return {
      traceId: summary.traceId,
      spanCount: recorded.length,
      recordedAt: new Date().toISOString(),
      summary,
      waterfall,
    };
  }

  /**
   * Returns current OpenTelemetry runtime posture, ring buffer utilization,
   * metadata-only redaction policy, and supported semantic convention enums.
   */
  getConfigSummary(): GenAiOtelConfigResponseDto {
    const otelEnabled =
      this.tracingService?.isEnabled ??
      this.configService?.get<boolean>("tracing.enabled") ??
      getEnvVar("OTEL_ENABLED") === "true";

    const rawEndpoint =
      this.configService?.get<string>("tracing.otlpEndpoint") ??
      getEnvVar("OTEL_EXPORTER_OTLP_ENDPOINT");
    const otlpEndpointHost = extractRedactedEndpointHost(rawEndpoint);
    const otlpEndpointConfigured = Boolean(rawEndpoint && rawEndpoint.trim());

    const traceCount = this.groupSpansByTrace().size;
    const utilizationPercent =
      this.ringCapacity > 0
        ? Math.round((this.ring.length / this.ringCapacity) * 1000) / 10
        : 0;

    return {
      otelEnabled,
      otlpEndpointConfigured,
      otlpEndpointHost,
      serviceName: this.serviceName,
      specVersion: GEN_AI_SEMCONV_VERSION,
      ringCapacity: this.ringCapacity,
      ringSize: this.ring.length,
      traceCount,
      utilizationPercent,
      totalRecordedSpans: this.totalRecordedSpans,
      evictedSpans: this.evictedSpans,
      redactionPolicy: {
        metadataOnlyDefault: true,
        rawContentCaptureEnabled: false,
        secretScrubbingEnabled: true,
        allowedAttributeKeys: [...GEN_AI_ALLOWED_ATTRIBUTE_KEYS],
        blockedKeyPatterns: [...GEN_AI_BLOCKED_KEY_PATTERNS],
      },
      supportedOperations: [...GEN_AI_OPERATIONS],
      supportedStatuses: [...GEN_AI_SPAN_STATUSES],
      supportedSpanKinds: [...GEN_AI_SPAN_KINDS],
    };
  }

  // ── Internal Helpers ──────────────────────────────────────────────────────

  private pushToRing(record: GenAiSpanRecord): void {
    if (this.ring.length >= this.ringCapacity) {
      this.ring.shift();
      this.evictedSpans += 1;
    }
    this.ring.push(record);
    this.totalRecordedSpans += 1;
  }

  private groupSpansByTrace(): Map<string, GenAiSpanRecord[]> {
    const grouped = new Map<string, GenAiSpanRecord[]>();
    for (const span of this.ring) {
      const bucket = grouped.get(span.traceId);
      if (bucket) {
        bucket.push(span);
      } else {
        grouped.set(span.traceId, [span]);
      }
    }
    return grouped;
  }

  private mirrorCompletedSpanToOtel(record: GenAiSpanRecord): void {
    if (!this.tracingService?.isEnabled) return;
    try {
      const end = this.tracingService.startSpan(
        record.traceId,
        record.name,
        record.attributes,
      );
      end(record.errorMessage ?? undefined);
    } catch (err: unknown) {
      this.logger.warn(
        `[genai-otel] Delegated OTel span mirror failed (ignored): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private cloneSpan(record: GenAiSpanRecord): GenAiSpanRecord {
    return {
      ...record,
      finishReasons: [...record.finishReasons],
      attributes: { ...record.attributes },
    };
  }
}
