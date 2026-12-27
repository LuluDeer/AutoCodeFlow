import { createHash } from "crypto";
import {
  BadRequestException,
  HttpStatus,
  NotFoundException,
} from "@nestjs/common";
import { HTTP_CODE_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import type { ConfigService } from "@nestjs/config";
import { IS_PUBLIC_KEY } from "../../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import type { TracingService } from "../../../../common/tracing/tracing.service";
import { UserRole } from "../../../users/entities/user.entity";
import { GenAiOtelController } from "../genai-otel.controller";
import { GenAiOtelService } from "../genai-otel.service";
import { GEN_AI_SEMCONV_VERSION } from "../genai-otel.types";
import type { GenAiSpanRecord } from "../genai-otel.types";
import {
  buildGenAiSpanAttributes,
  buildOtlpTracePayload,
  canonicalJson,
  computeTraceWaterfall,
  extractRedactedEndpointHost,
  isForbiddenSpanAttributeKey,
  resolveRingCapacity,
} from "../genai-otel.util";

function makeConfig(values: Record<string, unknown>): ConfigService {
  return {
    get: <T>(key: string): T | undefined => values[key] as T | undefined,
  } as unknown as ConfigService;
}

describe("GenAiOtel util & GenAiOtelService", () => {
  describe("buildGenAiSpanAttributes (metadata-only & secret scrubbing)", () => {
    it("emits all standard gen_ai.* and acf.* metadata attributes with proper types", () => {
      const attrs = buildGenAiSpanAttributes({
        system: "anthropic",
        operation: "chat",
        requestModel: "claude-sonnet-4-5",
        responseModel: "claude-sonnet-4-5-20250929",
        finishReasons: ["tool_calls", "stop"],
        inputTokens: 1200.9,
        outputTokens: 340.2,
        cacheReadInputTokens: 512,
        cacheCreationInputTokens: 64,
        sessionId: "550e8400-e29b-41d4-a716-446655440000",
        employeeId: "emp-01",
        toolName: "kb.search",
        costMicroUsd: 4250,
        degradedModality: "vision->text",
        extraAttributes: {
          "acf.retry.attempt": 2,
          "acf.provider.region": "us-east-1",
        },
      });

      expect(attrs).toEqual({
        "gen_ai.system": "anthropic",
        "gen_ai.operation.name": "chat",
        "gen_ai.request.model": "claude-sonnet-4-5",
        "gen_ai.response.model": "claude-sonnet-4-5-20250929",
        "gen_ai.response.finish_reasons": ["tool_calls", "stop"],
        "gen_ai.usage.input_tokens": 1200,
        "gen_ai.usage.output_tokens": 340,
        "gen_ai.usage.cache_read_input_tokens": 512,
        "gen_ai.usage.cache_creation_input_tokens": 64,
        "acf.session.id": "550e8400-e29b-41d4-a716-446655440000",
        "acf.employee.id": "emp-01",
        "acf.tool.name": "kb.search",
        "acf.cost.micro_usd": 4250,
        "acf.degraded_modality": "vision->text",
        "acf.provider.region": "us-east-1",
        "acf.retry.attempt": 2,
      });
    });

    it("strips forbidden raw-content and secret keys while preserving usage token counters", () => {
      const attrs = buildGenAiSpanAttributes({
        system: "openai",
        operation: "chat",
        requestModel: "gpt-4o",
        inputTokens: 500,
        outputTokens: 100,
        extraAttributes: {
          prompt: "secret user prompt",
          "gen_ai.prompt": "never store me",
          completion: "assistant raw completion",
          "gen_ai.input.messages": "raw messages",
          "gen_ai.tool.call.arguments": '{"sql":"select 1"}',
          api_key: "sk-proj-1234567890abcdef1234567890",
          apiKey: "sk-proj-1234567890abcdef1234567890",
          authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc",
          cookie: "sid=abc123",
          access_token: "tok_abc",
          token: "raw-token",
          password: "super-secret-password",
          client_secret: "shhh",
          private_key: "-----BEGIN PRIVATE KEY-----",
          nested_obj: { hidden: "prompt" },
          "acf.safe_tag": "ok",
        },
      });

      expect(attrs["gen_ai.usage.input_tokens"]).toBe(500);
      expect(attrs["gen_ai.usage.output_tokens"]).toBe(100);
      expect(attrs["acf.safe_tag"]).toBe("ok");

      const forbiddenKeys = [
        "prompt",
        "gen_ai.prompt",
        "completion",
        "gen_ai.input.messages",
        "gen_ai.tool.call.arguments",
        "api_key",
        "apiKey",
        "authorization",
        "cookie",
        "access_token",
        "token",
        "password",
        "client_secret",
        "private_key",
        "nested_obj",
      ];
      for (const k of forbiddenKeys) {
        expect(attrs[k]).toBeUndefined();
      }
      expect(isForbiddenSpanAttributeKey("gen_ai.usage.input_tokens")).toBe(
        false,
      );
      expect(isForbiddenSpanAttributeKey("gen_ai.prompt")).toBe(true);
      expect(isForbiddenSpanAttributeKey("x-api-key")).toBe(true);
    });

    it("scrubs embedded secrets from allowed string attributes via sanitizeSecrets", () => {
      const attrs = buildGenAiSpanAttributes({
        system: "openai",
        operation: "chat",
        requestModel:
          "gpt-4o Authorization: Bearer sk-live-secret123456789012345",
        toolName: "http.fetch token=ghp_1234567890abcdefghij1234567890abcd",
      });

      expect(String(attrs["gen_ai.request.model"])).not.toContain(
        "sk-live-secret",
      );
      expect(String(attrs["gen_ai.request.model"])).toContain("[REDACTED]");
      expect(String(attrs["acf.tool.name"])).not.toContain("ghp_1234567890");
      expect(String(attrs["acf.tool.name"])).toContain("[REDACTED]");
    });
  });

  describe("buildOtlpTracePayload & canonicalJson", () => {
    const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
    const rootSpanId = "00f067aa0ba902b7";
    const childSpanId = "b7ad6b7169203331";

    const makeSpan = (
      overrides: Partial<GenAiSpanRecord>,
    ): GenAiSpanRecord => ({
      traceId,
      spanId: rootSpanId,
      parentSpanId: null,
      name: "chat claude-sonnet-4-5",
      operation: "chat",
      kind: "CLIENT",
      status: "ok",
      system: "anthropic",
      requestModel: "claude-sonnet-4-5",
      responseModel: "claude-sonnet-4-5",
      finishReasons: ["stop"],
      sessionId: "sess-1",
      employeeId: "emp-1",
      toolName: null,
      degradedModality: null,
      errorMessage: null,
      startTimeMs: 1_700_000_000_000,
      endTimeMs: 1_700_000_001_200,
      tokensIn: 100,
      tokensOut: 50,
      cacheReadTokens: 20,
      cacheCreationTokens: 0,
      costMicroUsd: 1200,
      attributes: buildGenAiSpanAttributes({
        system: "anthropic",
        operation: "chat",
        requestModel: "claude-sonnet-4-5",
        inputTokens: 100,
        outputTokens: 50,
      }),
      ...overrides,
    });

    it("produces valid OTLP/JSON with deterministic sha256 independent of input ordering", () => {
      const root = makeSpan({ spanId: rootSpanId });
      const child = makeSpan({
        spanId: childSpanId,
        parentSpanId: rootSpanId,
        name: "execute_tool kb.search",
        operation: "execute_tool",
        kind: "INTERNAL",
        status: "error",
        errorMessage:
          "upstream timeout Bearer sk-live-secret999999999999999999",
        startTimeMs: 1_700_000_000_300,
        endTimeMs: 1_700_000_000_800,
      });

      const a = buildOtlpTracePayload([root, child], {
        serviceName: "admin-api",
        serviceVersion: "2.0.0",
        deploymentEnv: "staging",
      });
      const b = buildOtlpTracePayload([child, root], {
        serviceName: "admin-api",
        serviceVersion: "2.0.0",
        deploymentEnv: "staging",
      });

      expect(a.payloadSha256).toBe(b.payloadSha256);
      expect(a.payloadSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(a.spanCount).toBe(2);
      expect(a.traceCount).toBe(1);

      const expectedHash = createHash("sha256")
        .update(canonicalJson(a.payload), "utf8")
        .digest("hex");
      expect(a.payloadSha256).toBe(expectedHash);

      const otlpSpans = a.payload.resourceSpans[0].scopeSpans[0].spans;
      expect(otlpSpans).toHaveLength(2);
      expect(otlpSpans[0].traceId).toBe(traceId);
      expect(otlpSpans[0].spanId).toBe(rootSpanId);
      expect("parentSpanId" in otlpSpans[0]).toBe(false);
      expect(otlpSpans[0].kind).toBe(3); // CLIENT
      expect(otlpSpans[0].status.code).toBe(1); // OK
      expect(otlpSpans[0].startTimeUnixNano).toBe("1700000000000000000");

      expect(otlpSpans[1].parentSpanId).toBe(rootSpanId);
      expect(otlpSpans[1].kind).toBe(1); // INTERNAL
      expect(otlpSpans[1].status.code).toBe(2); // ERROR
      expect(otlpSpans[1].status.message).not.toContain("sk-live-secret");
      expect(otlpSpans[1].status.message).toContain("[REDACTED]");
    });

    it("rejects malformed or all-zero W3C traceId / spanId", () => {
      expect(() =>
        buildOtlpTracePayload([makeSpan({ traceId: "0".repeat(32) })]),
      ).toThrow(/Invalid W3C traceId/);
      expect(() =>
        buildOtlpTracePayload([makeSpan({ traceId: "not-hex" })]),
      ).toThrow(/Invalid W3C traceId/);
      expect(() =>
        buildOtlpTracePayload([makeSpan({ spanId: "0".repeat(16) })]),
      ).toThrow(/Invalid W3C spanId/);
      expect(() =>
        buildOtlpTracePayload([makeSpan({ parentSpanId: "bad" })]),
      ).toThrow(/Invalid W3C parentSpanId/);
    });
  });

  describe("computeTraceWaterfall", () => {
    const traceId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    it("computes nested tree, merged-interval selfMs, criticalPath, and totals", () => {
      const base = 1_700_000_000_000;
      const root: GenAiSpanRecord = {
        traceId,
        spanId: "1111111111111111",
        parentSpanId: null,
        name: "chat claude-sonnet-4-5",
        operation: "chat",
        kind: "CLIENT",
        status: "ok",
        system: "anthropic",
        requestModel: "claude-sonnet-4-5",
        responseModel: "claude-sonnet-4-5",
        finishReasons: ["tool_calls"],
        sessionId: "sess-wf",
        employeeId: "emp-wf",
        toolName: null,
        degradedModality: null,
        errorMessage: null,
        startTimeMs: base,
        endTimeMs: base + 1000,
        tokensIn: 500,
        tokensOut: 100,
        cacheReadTokens: 200,
        cacheCreationTokens: 50,
        costMicroUsd: 2000,
        attributes: {},
      };
      // Two overlapping parallel tool children: [100..600] and [200..700] -> union [100..700] = 600ms
      const childA: GenAiSpanRecord = {
        ...root,
        spanId: "2222222222222222",
        parentSpanId: root.spanId,
        name: "execute_tool toolA",
        operation: "execute_tool",
        kind: "INTERNAL",
        toolName: "toolA",
        startTimeMs: base + 100,
        endTimeMs: base + 600, // 500ms
        tokensIn: 0,
        tokensOut: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        costMicroUsd: 0,
      };
      const childB: GenAiSpanRecord = {
        ...root,
        spanId: "3333333333333333",
        parentSpanId: root.spanId,
        name: "execute_tool toolB",
        operation: "execute_tool",
        kind: "INTERNAL",
        status: "error",
        errorMessage: "tool timeout",
        toolName: "toolB",
        startTimeMs: base + 200,
        endTimeMs: base + 750, // 550ms -> heaviest child
        tokensIn: 0,
        tokensOut: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        costMicroUsd: 100,
      };

      const wf = computeTraceWaterfall([childB, root, childA]);

      expect(wf.traceId).toBe(traceId);
      expect(wf.totalDurationMs).toBe(1000);
      expect(wf.spanCount).toBe(3);
      expect(wf.maxDepth).toBe(1);
      expect(wf.status).toBe("error");
      expect(wf.errorCount).toBe(1);
      expect(wf.totalTokensIn).toBe(500);
      expect(wf.totalTokensOut).toBe(100);
      expect(wf.cacheReadTokens).toBe(200);
      expect(wf.cacheCreationTokens).toBe(50);
      expect(wf.totalCostMicroUsd).toBe(2100);

      expect(wf.roots).toHaveLength(1);
      const rootNode = wf.roots[0];
      expect(rootNode.offsetMs).toBe(0);
      expect(rootNode.durationMs).toBe(1000);
      // Merged children cover [100..750] = 650ms => selfMs = 350ms
      expect(rootNode.selfMs).toBe(350);
      expect(rootNode.criticalPath).toBe(true);
      expect(rootNode.children).toHaveLength(2);
      expect(rootNode.children[0].spanId).toBe("2222222222222222");
      expect(rootNode.children[0].criticalPath).toBe(false);
      expect(rootNode.children[1].spanId).toBe("3333333333333333");
      expect(rootNode.children[1].criticalPath).toBe(true);
      expect(wf.criticalPathSpanIds).toEqual([
        "1111111111111111",
        "3333333333333333",
      ]);
      expect(wf.spans.map((s) => s.spanId)).toEqual([
        "1111111111111111",
        "2222222222222222",
        "3333333333333333",
      ]);
    });

    it("survives orphan parent links and cyclic parentSpanId graphs", () => {
      const base = 1_700_000_000_000;
      const a: GenAiSpanRecord = {
        traceId,
        spanId: "aaaaaaaaaaaaaaaa",
        parentSpanId: "bbbbbbbbbbbbbbbb",
        name: "cycleA",
        operation: "chat",
        kind: "CLIENT",
        status: "ok",
        system: "openai",
        requestModel: "gpt-4o",
        responseModel: null,
        finishReasons: [],
        sessionId: null,
        employeeId: null,
        toolName: null,
        degradedModality: null,
        errorMessage: null,
        startTimeMs: base,
        endTimeMs: base + 100,
        tokensIn: 10,
        tokensOut: 5,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        costMicroUsd: 0,
        attributes: {},
      };
      const b: GenAiSpanRecord = {
        ...a,
        spanId: "bbbbbbbbbbbbbbbb",
        parentSpanId: "aaaaaaaaaaaaaaaa",
        name: "cycleB",
        startTimeMs: base + 10,
        endTimeMs: base + 90,
      };
      const orphan: GenAiSpanRecord = {
        ...a,
        spanId: "cccccccccccccccc",
        parentSpanId: "dddddddddddddddd",
        name: "orphan",
        startTimeMs: base + 20,
        endTimeMs: base + 50,
      };

      const wf = computeTraceWaterfall([a, b, orphan]);
      expect(wf.spanCount).toBe(3);
      expect(wf.spans).toHaveLength(3);
    });
  });

  describe("GenAiOtelService ring buffer, queries, OTLP export & OTel delegation", () => {
    it("enforces bounded FIFO ring eviction and reports accurate config summary", () => {
      const svc = new GenAiOtelService(
        makeConfig({
          GENAI_OTEL_RING_CAPACITY: "10",
          "tracing.enabled": true,
          "tracing.otlpEndpoint":
            "https://user:supersecret@otel.example.com:4318/v1/traces?api_key=leak",
        }),
      );

      const firstIds: string[] = [];
      for (let i = 0; i < 14; i += 1) {
        const rec = svc.recordSpan({
          system: "openai",
          operation: "chat",
          requestModel: `gpt-4o-${i}`,
          inputTokens: 10 + i,
          outputTokens: 5,
          startTimeMs: 1_700_000_000_000 + i * 100,
          endTimeMs: 1_700_000_000_050 + i * 100,
        });
        firstIds.push(rec.traceId);
      }

      const cfg = svc.getConfigSummary();
      expect(cfg.ringCapacity).toBe(10);
      expect(cfg.ringSize).toBe(10);
      expect(cfg.totalRecordedSpans).toBe(14);
      expect(cfg.evictedSpans).toBe(4);
      expect(cfg.utilizationPercent).toBe(100);
      expect(cfg.specVersion).toBe(GEN_AI_SEMCONV_VERSION);
      expect(cfg.otelEnabled).toBe(true);
      expect(cfg.otlpEndpointConfigured).toBe(true);
      // Host-only redaction: no userinfo, no path, no query
      expect(cfg.otlpEndpointHost).toBe("otel.example.com:4318");
      expect(cfg.redactionPolicy.metadataOnlyDefault).toBe(true);
      expect(cfg.redactionPolicy.rawContentCaptureEnabled).toBe(false);

      // Oldest 4 spans were evicted FIFO
      expect(() => svc.getTraceWaterfall(firstIds[0])).toThrow(
        NotFoundException,
      );
      expect(svc.getTraceWaterfall(firstIds[13]).traceId).toBe(firstIds[13]);
    });

    it("supports startGenAiSpan lifecycle with idempotent end() and fail-open TracingService delegation", () => {
      const delegatedEnd = jest.fn();
      const delegatedStart = jest.fn().mockReturnValue(delegatedEnd);
      const mockTracing = {
        isEnabled: true,
        startSpan: delegatedStart,
      } as unknown as TracingService;

      const svc = new GenAiOtelService(makeConfig({}), mockTracing);
      const handle = svc.startGenAiSpan({
        system: "anthropic",
        operation: "compaction",
        requestModel: "claude-haiku-4-5",
        sessionId: "sess-live-1",
        startTimeMs: 1_700_000_000_000,
      });

      expect(delegatedStart).toHaveBeenCalledTimes(1);

      const first = handle.end({
        inputTokens: 800,
        outputTokens: 120,
        costMicroUsd: 950,
        endTimeMs: 1_700_000_000_400,
      });
      const second = handle.end({ inputTokens: 9999 });

      expect(delegatedEnd).toHaveBeenCalledTimes(1);
      expect(first.spanId).toBe(handle.spanId);
      expect(second.tokensIn).toBe(800);
      expect(svc.getConfigSummary().ringSize).toBe(1);
    });

    it("filters traces by sessionId, model, system, operation, status, and limit", () => {
      const svc = new GenAiOtelService(makeConfig({}));

      svc.recordDiagnosticSample({
        sessionId: "sess-alpha",
        system: "anthropic",
        model: "claude-sonnet-4-5",
        includeError: false,
      });
      svc.recordDiagnosticSample({
        sessionId: "sess-beta",
        system: "openai",
        model: "gpt-4.1-mini",
        includeError: true,
      });
      svc.recordSpan({
        system: "google",
        operation: "embeddings",
        requestModel: "text-embedding-004",
        sessionId: "sess-gamma",
        inputTokens: 320,
      });

      expect(svc.listTraces({}).total).toBe(3);
      expect(svc.listTraces({ sessionId: "sess-alpha" }).items).toHaveLength(1);
      expect(svc.listTraces({ model: "4.1-MINI" }).items).toHaveLength(1);
      expect(svc.listTraces({ system: "google" }).items).toHaveLength(1);
      expect(svc.listTraces({ operation: "embeddings" }).items).toHaveLength(1);
      expect(svc.listTraces({ status: "error" }).items).toHaveLength(1);

      const limited = svc.listTraces({ limit: 2 });
      expect(limited.items).toHaveLength(2);
      expect(limited.total).toBe(3);
      expect(limited.truncated).toBe(true);
    });

    it("exports OTLP/JSON for single trace, recent traces, and includeSampleWhenEmpty without mutating ring", () => {
      const svc = new GenAiOtelService(makeConfig({}));

      const emptyExport = svc.exportOtlpJson({});
      expect(emptyExport.spanCount).toBe(0);
      expect(emptyExport.traceCount).toBe(0);
      expect(emptyExport.synthesizedSample).toBe(false);

      const synthesized = svc.exportOtlpJson({ includeSampleWhenEmpty: true });
      expect(synthesized.format).toBe("otlp/json");
      expect(synthesized.synthesizedSample).toBe(true);
      expect(synthesized.traceCount).toBe(1);
      expect(synthesized.spanCount).toBe(3);
      expect(synthesized.payloadSha256).toMatch(/^[0-9a-f]{64}$/);
      // Ring buffer remains empty because sample synthesis is non-mutating
      expect(svc.getConfigSummary().ringSize).toBe(0);

      // Now record a real sample into ring and export by traceId
      const sample = svc.recordDiagnosticSample({ sessionId: "sess-export" });
      expect(sample.spanCount).toBe(3);
      expect(svc.getConfigSummary().ringSize).toBe(3);

      const byTrace = svc.exportOtlpJson({ traceId: sample.traceId });
      expect(byTrace.traceCount).toBe(1);
      expect(byTrace.spanCount).toBe(3);
      expect(byTrace.synthesizedSample).toBe(false);

      expect(() => svc.exportOtlpJson({ traceId: "0".repeat(32) })).toThrow(
        BadRequestException,
      );
      expect(() => svc.exportOtlpJson({ traceId: "f".repeat(32) })).toThrow(
        NotFoundException,
      );
      expect(() => svc.getTraceWaterfall("invalid-id")).toThrow(
        BadRequestException,
      );
    });

    it("clamps ring capacity and redacts malformed endpoints safely", () => {
      expect(resolveRingCapacity(undefined)).toBe(500);
      expect(resolveRingCapacity("2")).toBe(10);
      expect(resolveRingCapacity("999999")).toBe(10_000);
      expect(resolveRingCapacity("NaN")).toBe(500);
      expect(
        extractRedactedEndpointHost("http://admin:pw@127.0.0.1:4318/v1/traces"),
      ).toBe("127.0.0.1:4318");
      expect(extractRedactedEndpointHost("not-a-url")).toBeNull();
    });
  });

  describe("GenAiOtelController auth & static-before-param route invariants", () => {
    it("enforces ADMIN-only @Roles without @WriteGuard or @Public, HTTP 200 POSTs, and static routes before :traceId", () => {
      expect(Reflect.getMetadata(PATH_METADATA, GenAiOtelController)).toBe(
        "metrics/genai-traces",
      );
      expect(Reflect.getMetadata(ROLES_KEY, GenAiOtelController)).toEqual([
        UserRole.ADMIN,
      ]);
      expect(
        Reflect.getMetadata(IS_PUBLIC_KEY, GenAiOtelController),
      ).toBeUndefined();

      const proto = GenAiOtelController.prototype;
      const methods = Object.getOwnPropertyNames(proto).filter(
        (k) => k !== "constructor",
      );

      for (const name of methods) {
        const handler = (proto as unknown as Record<string, object>)[name];
        expect(Reflect.getMetadata(WRITE_GUARD_KEY, handler)).toBeUndefined();
        expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBeUndefined();
      }

      // POST actions explicitly return HTTP 200
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto.exportOtlp)).toBe(
        HttpStatus.OK,
      );
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto.recordSample)).toBe(
        HttpStatus.OK,
      );

      // Static routes declared strictly before parameterized :traceId
      const routePaths = methods.map((m) => ({
        name: m,
        path: String(
          Reflect.getMetadata(
            PATH_METADATA,
            (proto as unknown as Record<string, object>)[m],
          ) ?? "",
        ),
      }));
      const paramIdx = routePaths.findIndex((r) => r.path.includes(":traceId"));
      const configIdx = routePaths.findIndex((r) => r.path === "config");
      const exportIdx = routePaths.findIndex((r) => r.path === "export-otlp");
      const sampleIdx = routePaths.findIndex((r) => r.path === "record-sample");
      expect(paramIdx).toBeGreaterThan(-1);
      expect(configIdx).toBeLessThan(paramIdx);
      expect(exportIdx).toBeLessThan(paramIdx);
      expect(sampleIdx).toBeLessThan(paramIdx);
    });
  });
});
