/**
 * Wave 48 enterprise diagnostic & comparison MCP tools unit tests (4 read-only tools):
 *   - compare_task_executions
 *   - get_ops_briefing
 *   - preflight_employee
 *   - diff_sop_versions
 *
 * Every invocation runs through `z.object(tool.schema).parse(args)` to match the
 * production MCP SDK inbound parsing path (stripping undeclared keys and enforcing
 * all Zod refinements/bounds). Also verifies annotations, parameter descriptions,
 * two-layer output redaction, and UTF-8 byte-bounded truncation.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { z } from "zod";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import {
  WAVE48_DIAGNOSTIC_TOOL_NAMES,
  WAVE48_MAX_OUTPUT_BYTES,
  WAVE48_SAMPLE_INPUTS_MAX_BYTES,
  WAVE48_SAMPLE_INPUTS_MAX_KEYS,
  WAVE48_SAMPLE_PROMPT_MAX_LENGTH,
  WAVE48_SOP_VERSION_MAX_LENGTH,
  boundedSanitizedJsonContent,
  registerWave48DiagnosticTools,
} from "../tools/wave48-diagnostics";

type ToolHandler = (
  args: Record<string, unknown>,
) => Promise<{
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}>;

interface RegisteredTool {
  name: string;
  description: string;
  schema: Record<string, z.ZodTypeAny>;
  annotations?: ToolAnnotations;
  handler: ToolHandler;
}

const RFC_UUID_1 = "123e4567-e89b-42d3-a456-426614174000";
const RFC_UUID_2 = "223e4567-e89b-42d3-a456-426614174111";
const V0_UUID_SHAPE = "00000000-0000-0000-0000-000000000001";

function setup() {
  const tools = new Map<string, RegisteredTool>();
  const call = vi.fn().mockResolvedValue({ ok: true });
  const fakeServer = {
    tool: (
      name: string,
      description: string,
      schema: Record<string, z.ZodTypeAny>,
      fourth: ToolAnnotations | ToolHandler,
      fifth?: ToolHandler,
    ) => {
      tools.set(name, {
        name,
        description,
        schema,
        annotations: fifth ? (fourth as ToolAnnotations) : undefined,
        handler: (fifth ?? fourth) as ToolHandler,
      });
    },
  };
  registerWave48DiagnosticTools(fakeServer as never, call as never);
  return { tools, call };
}

let tools: Map<string, RegisteredTool>;
let call: ReturnType<typeof vi.fn>;

beforeEach(() => {
  ({ tools, call } = setup());
  call.mockReset();
  call.mockResolvedValue({ ok: true });
});

const parse = (r: { content: Array<{ text: string }> }) =>
  JSON.parse(r.content[0].text);

/** Mirror production MCP SDK inbound parsing before calling handler. */
async function invoke(name: string, args: Record<string, unknown>) {
  const tool = tools.get(name)!;
  const parsed = z.object(tool.schema).parse(args) as Record<string, unknown>;
  return tool.handler(parsed);
}

describe("wave48-diagnostics registration surface & annotations", () => {
  it("registers exactly the 4 exported WAVE48_DIAGNOSTIC_TOOL_NAMES", () => {
    expect([...WAVE48_DIAGNOSTIC_TOOL_NAMES]).toEqual([
      "compare_task_executions",
      "get_ops_briefing",
      "preflight_employee",
      "diff_sop_versions",
    ]);
    expect([...tools.keys()].sort()).toEqual(
      [...WAVE48_DIAGNOSTIC_TOOL_NAMES].sort(),
    );
  });

  it("declares strict read-only closed-world annotations on every tool", () => {
    for (const name of WAVE48_DIAGNOSTIC_TOOL_NAMES) {
      const tool = tools.get(name)!;
      expect(tool.annotations, name).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
    }
  });

  it("provides clear descriptions on every tool and every parameter, plus ADMIN-only hints", () => {
    const adminOnly = new Set(["get_ops_briefing", "preflight_employee"]);
    for (const tool of tools.values()) {
      expect(tool.description.trim().length, tool.name).toBeGreaterThan(40);
      if (adminOnly.has(tool.name)) {
        expect(
          tool.description.startsWith("ADMIN only."),
          `${tool.name} must start with ADMIN only.`,
        ).toBe(true);
      } else {
        expect(
          tool.description.startsWith("ADMIN only"),
          `${tool.name} should not be marked ADMIN only`,
        ).toBe(false);
      }
      for (const [param, field] of Object.entries(tool.schema)) {
        expect(
          field.description?.trim().length ?? 0,
          `${tool.name}.${param} description`,
        ).toBeGreaterThan(0);
      }
    }
  });
});

describe("compare_task_executions", () => {
  it("calls GET /tasks/executions/compare in pair mode with tuning options", async () => {
    call.mockResolvedValueOnce({
      base: { id: RFC_UUID_1, status: "success" },
      target: { id: RFC_UUID_2, status: "failed" },
      deltas: { durationDeltaMs: 1200 },
      logDiff: { hunks: [] },
    });

    const res = await invoke("compare_task_executions", {
      baseId: RFC_UUID_1,
      targetId: RFC_UUID_2,
      maxLogLines: 500,
      contextLines: 5,
      normalizeLogs: false,
    });

    const expectedQs = new URLSearchParams({
      baseId: RFC_UUID_1,
      targetId: RFC_UUID_2,
      maxLogLines: "500",
      contextLines: "5",
      normalizeLogs: "false",
    });
    expect(call).toHaveBeenCalledWith(
      "GET",
      `/tasks/executions/compare?${expectedQs}`,
    );
    expect(res.isError).toBeUndefined();
    expect(parse(res).deltas.durationDeltaMs).toBe(1200);
  });

  it("calls GET /tasks/:taskId/executions/:executionId/compare-last-success in baseline mode", async () => {
    call.mockResolvedValueOnce({
      hasBaseline: true,
      base: { id: RFC_UUID_1, status: "success" },
      target: { id: RFC_UUID_2, status: "failed" },
    });

    const res = await invoke("compare_task_executions", {
      taskId: V0_UUID_SHAPE,
      executionId: RFC_UUID_2,
    });

    expect(call).toHaveBeenCalledWith(
      "GET",
      `/tasks/${V0_UUID_SHAPE}/executions/${RFC_UUID_2}/compare-last-success`,
    );
    expect(res.isError).toBeUndefined();
    expect(parse(res).hasBaseline).toBe(true);

    call.mockClear();
    await invoke("compare_task_executions", {
      taskId: RFC_UUID_1,
      executionId: RFC_UUID_2,
      maxLogLines: 200,
      contextLines: 0,
      normalizeLogs: true,
    });
    const qs = new URLSearchParams({
      maxLogLines: "200",
      contextLines: "0",
      normalizeLogs: "true",
    });
    expect(call).toHaveBeenCalledWith(
      "GET",
      `/tasks/${RFC_UUID_1}/executions/${RFC_UUID_2}/compare-last-success?${qs}`,
    );
  });

  it("returns structured isError locally when mode arguments are missing, incomplete, or conflicting", async () => {
    const empty = await invoke("compare_task_executions", {});
    expect(empty.isError).toBe(true);
    expect(parse(empty).error).toBe("MISSING_COMPARE_PARAMETERS");

    const conflicting = await invoke("compare_task_executions", {
      baseId: RFC_UUID_1,
      targetId: RFC_UUID_2,
      taskId: RFC_UUID_1,
      executionId: RFC_UUID_2,
    });
    expect(conflicting.isError).toBe(true);
    expect(parse(conflicting).error).toBe("CONFLICTING_COMPARE_MODES");

    const halfPair = await invoke("compare_task_executions", {
      baseId: RFC_UUID_1,
    });
    expect(halfPair.isError).toBe(true);
    expect(parse(halfPair).error).toBe("INCOMPLETE_PAIR_PARAMETERS");

    const halfLastSuccess = await invoke("compare_task_executions", {
      taskId: RFC_UUID_1,
    });
    expect(halfLastSuccess.isError).toBe(true);
    expect(parse(halfLastSuccess).error).toBe(
      "INCOMPLETE_LAST_SUCCESS_PARAMETERS",
    );

    expect(call).not.toHaveBeenCalled();
  });

  it("enforces UUID path safety and numeric bounds on maxLogLines / contextLines", () => {
    const schema = z.object(tools.get("compare_task_executions")!.schema);

    expect(() => schema.parse({ baseId: "../escape", targetId: RFC_UUID_2 })).toThrow();
    expect(() => schema.parse({ taskId: RFC_UUID_1, executionId: "bad/id" })).toThrow();

    expect(() => schema.parse({ maxLogLines: 50 })).not.toThrow();
    expect(() => schema.parse({ maxLogLines: 1500 })).not.toThrow();
    expect(() => schema.parse({ maxLogLines: 49 })).toThrow();
    expect(() => schema.parse({ maxLogLines: 1501 })).toThrow();
    expect(() => schema.parse({ maxLogLines: 100.5 })).toThrow();

    expect(() => schema.parse({ contextLines: 0 })).not.toThrow();
    expect(() => schema.parse({ contextLines: 20 })).not.toThrow();
    expect(() => schema.parse({ contextLines: -1 })).toThrow();
    expect(() => schema.parse({ contextLines: 21 })).toThrow();
    expect(() => schema.parse({ contextLines: 2.5 })).toThrow();
  });
});

describe("get_ops_briefing", () => {
  it("defaults to GET /ops-briefing/summary and forwards windowHours without leaking lang", async () => {
    call.mockResolvedValueOnce({
      healthScore: 92,
      healthLevel: "healthy",
      windowHours: 24,
      actionItems: [],
    });

    const res = await invoke("get_ops_briefing", {});
    expect(call).toHaveBeenCalledWith("GET", "/ops-briefing/summary");
    expect(parse(res).healthScore).toBe(92);

    call.mockClear();
    await invoke("get_ops_briefing", {
      windowHours: 72,
      format: "summary",
      lang: "en",
    });
    expect(call).toHaveBeenCalledWith(
      "GET",
      "/ops-briefing/summary?windowHours=72",
    );
  });

  it("calls GET /ops-briefing/markdown when format='markdown' and forwards windowHours & lang", async () => {
    call.mockResolvedValueOnce({
      markdown: "# Ops Briefing (24h)\n- Health: 95/100",
      healthScore: 95,
      windowHours: 24,
      lang: "en",
      filename: "ops-briefing-24h-en.md",
    });

    const res = await invoke("get_ops_briefing", {
      format: "markdown",
    });
    expect(call).toHaveBeenCalledWith("GET", "/ops-briefing/markdown");
    expect(parse(res).filename).toBe("ops-briefing-24h-en.md");

    call.mockClear();
    await invoke("get_ops_briefing", {
      windowHours: 168,
      format: "markdown",
      lang: "zh",
    });
    expect(call).toHaveBeenCalledWith(
      "GET",
      "/ops-briefing/markdown?windowHours=168&lang=zh",
    );
  });

  it("enforces windowHours 1..168 and enum values for format and lang", () => {
    const schema = z.object(tools.get("get_ops_briefing")!.schema);

    expect(() => schema.parse({ windowHours: 1 })).not.toThrow();
    expect(() => schema.parse({ windowHours: 168 })).not.toThrow();
    expect(() => schema.parse({ windowHours: 0 })).toThrow();
    expect(() => schema.parse({ windowHours: 169 })).toThrow();
    expect(() => schema.parse({ windowHours: 12.5 })).toThrow();

    expect(() => schema.parse({ format: "html" })).toThrow();
    expect(() => schema.parse({ lang: "jp" })).toThrow();
  });
});

describe("preflight_employee", () => {
  it("calls POST /employees/:employeeId/preflight with {} by default and forwards optional fields", async () => {
    call.mockResolvedValueOnce({
      readiness: "ready",
      score: 98,
      blockers: [],
      warnings: [],
      toolMatrix: [{ toolName: "list_tasks", decision: "allow" }],
      envChecks: [{ key: "APP_ENV", status: "ok" }],
    });

    const res = await invoke("preflight_employee", {
      employeeId: RFC_UUID_1,
    });
    expect(call).toHaveBeenCalledWith(
      "POST",
      `/employees/${RFC_UUID_1}/preflight`,
      {},
    );
    expect(parse(res).readiness).toBe("ready");

    call.mockClear();
    await invoke("preflight_employee", {
      employeeId: RFC_UUID_1,
      versionId: RFC_UUID_2,
      projectId: V0_UUID_SHAPE,
      sampleInputs: { env: "staging", dryRun: true },
      samplePrompt: "Summarize recent deployment anomalies",
    });
    expect(call).toHaveBeenCalledWith(
      "POST",
      `/employees/${RFC_UUID_1}/preflight`,
      {
        versionId: RFC_UUID_2,
        projectId: V0_UUID_SHAPE,
        sampleInputs: { env: "staging", dryRun: true },
        samplePrompt: "Summarize recent deployment anomalies",
      },
    );
  });

  it("enforces UUID path safety, sampleInputs key/byte caps, and samplePrompt code-point cap", () => {
    const schema = z.object(tools.get("preflight_employee")!.schema);

    expect(() => schema.parse({ employeeId: "../escape" })).toThrow();
    expect(() =>
      schema.parse({ employeeId: RFC_UUID_1, versionId: "not-a-uuid" }),
    ).toThrow();
    expect(() =>
      schema.parse({ employeeId: RFC_UUID_1, projectId: "bad/project" }),
    ).toThrow();

    // Key count boundary (50 ok, 51 rejected)
    const maxKeys: Record<string, number> = {};
    for (let i = 0; i < WAVE48_SAMPLE_INPUTS_MAX_KEYS; i += 1) {
      maxKeys[`k${i}`] = i;
    }
    expect(() =>
      schema.parse({ employeeId: RFC_UUID_1, sampleInputs: maxKeys }),
    ).not.toThrow();
    expect(() =>
      schema.parse({
        employeeId: RFC_UUID_1,
        sampleInputs: { ...maxKeys, extra: 1 },
      }),
    ).toThrow();

    // Serialized UTF-8 byte boundary (multi-byte characters counted in UTF-8 bytes)
    const oversizedUtf8 = "中".repeat(
      Math.ceil(WAVE48_SAMPLE_INPUTS_MAX_BYTES / 3),
    );
    expect(() =>
      schema.parse({
        employeeId: RFC_UUID_1,
        sampleInputs: { note: oversizedUtf8 },
      }),
    ).toThrow();

    // samplePrompt counted in Unicode code points (8000 emoji ok, 8001 rejected)
    expect(() =>
      schema.parse({
        employeeId: RFC_UUID_1,
        samplePrompt: "🔍".repeat(WAVE48_SAMPLE_PROMPT_MAX_LENGTH),
      }),
    ).not.toThrow();
    expect(() =>
      schema.parse({
        employeeId: RFC_UUID_1,
        samplePrompt: "🔍".repeat(WAVE48_SAMPLE_PROMPT_MAX_LENGTH + 1),
      }),
    ).toThrow();
  });
});

describe("diff_sop_versions", () => {
  it("calls GET /sops/:sopId/diff with optional trimmed fromVersion / toVersion", async () => {
    call.mockResolvedValueOnce({
      sopId: RFC_UUID_1,
      slug: "prod-release",
      hasChanges: true,
      highestRisk: "high",
      riskAlerts: [
        {
          severity: "high",
          code: "CAPABILITY_PRIVILEGE_ESCALATION",
        },
      ],
    });

    const res = await invoke("diff_sop_versions", { sopId: RFC_UUID_1 });
    expect(call).toHaveBeenCalledWith("GET", `/sops/${RFC_UUID_1}/diff`);
    expect(parse(res).highestRisk).toBe("high");

    call.mockClear();
    await invoke("diff_sop_versions", {
      sopId: V0_UUID_SHAPE,
      fromVersion: " 1.0.0 ",
      toVersion: "draft",
    });
    expect(call).toHaveBeenCalledWith(
      "GET",
      `/sops/${V0_UUID_SHAPE}/diff?fromVersion=1.0.0&toVersion=draft`,
    );
  });

  it("rejects invalid sopId, empty/control-char version tags, and >32 code-point versions", () => {
    const schema = z.object(tools.get("diff_sop_versions")!.schema);

    expect(() => schema.parse({ sopId: "../etc/passwd" })).toThrow();
    expect(() =>
      schema.parse({ sopId: RFC_UUID_1, fromVersion: "" }),
    ).toThrow();
    expect(() =>
      schema.parse({ sopId: RFC_UUID_1, fromVersion: "   " }),
    ).toThrow();
    expect(() =>
      schema.parse({ sopId: RFC_UUID_1, toVersion: "1.0.0\nEvil: true" }),
    ).toThrow();

    expect(() =>
      schema.parse({
        sopId: RFC_UUID_1,
        fromVersion: "v".repeat(WAVE48_SOP_VERSION_MAX_LENGTH),
      }),
    ).not.toThrow();
    expect(() =>
      schema.parse({
        sopId: RFC_UUID_1,
        toVersion: "v".repeat(WAVE48_SOP_VERSION_MAX_LENGTH + 1),
      }),
    ).toThrow();
  });
});

describe("output redaction & UTF-8 byte-bounded truncation", () => {
  it("redacts sensitive keys and URL userinfo credentials across nested diagnostic payloads", async () => {
    call.mockResolvedValueOnce({
      healthScore: 80,
      totalTokensIn: 12345,
      leakedApiKey: "acf_live_secret_value",
      nested: {
        env: {
          NODE_ENV: "production",
          DB_PASSWORD: "super-secret-password",
        },
        logLine:
          "Cloning https://deploy-bot:ghp_secret123@github.internal/org/repo.git failed; db=postgres://root:pw99@db.internal:5432/acf",
      },
    });

    const res = await invoke("get_ops_briefing", {});
    const rawText = res.content[0].text;
    const out = parse(res);

    expect(out.healthScore).toBe(80);
    expect(out.totalTokensIn).toBe(12345);
    expect(out.leakedApiKey).toBe("[redacted]");
    expect(out.nested.env.NODE_ENV).toBe("production");
    expect(out.nested.env.DB_PASSWORD).toBe("[redacted]");
    expect(out.nested.logLine).toContain(
      "https://[redacted]@github.internal/org/repo.git",
    );
    expect(out.nested.logLine).toContain(
      "postgres://[redacted]@db.internal:5432/acf",
    );
    expect(rawText).not.toContain("acf_live_secret_value");
    expect(rawText).not.toContain("super-secret-password");
    expect(rawText).not.toContain("ghp_secret123");
    expect(rawText).not.toContain("pw99");
  });

  it("truncates oversized diagnostic payloads (>64 KiB) into valid JSON while preserving summary fields", async () => {
    const hugeLines = Array.from({ length: 1200 }, (_, i) => ({
      type: "add",
      targetLineNo: i + 1,
      text: `line-${i}: https://user:secret_pass_${i}@internal.host/api ` + "🔥".repeat(25),
    }));
    call.mockResolvedValueOnce({
      sopId: RFC_UUID_1,
      highestRisk: "high",
      riskAlerts: [{ severity: "high", code: "SANDBOX_RELAXED" }],
      lineDiff: {
        addedLines: 1200,
        hunks: [{ baseStart: 1, targetStart: 1, lines: hugeLines }],
      },
    });

    const res = await invoke("diff_sop_versions", { sopId: RFC_UUID_1 });
    const text = res.content[0].text;
    const bytes = Buffer.byteLength(text, "utf8");

    expect(bytes).toBeLessThanOrEqual(WAVE48_MAX_OUTPUT_BYTES);
    expect(text).not.toContain("secret_pass_");

    const out = parse(res);
    expect(out._truncated).toBe(true);
    expect(out._truncation.originalBytes).toBeGreaterThan(
      WAVE48_MAX_OUTPUT_BYTES,
    );
    expect(out._truncation.maxBytes).toBe(WAVE48_MAX_OUTPUT_BYTES);
    // Structural shrinkage preserves top-level diagnostic summary fields.
    expect(out.highestRisk).toBe("high");
    expect(out.riskAlerts[0].code).toBe("SANDBOX_RELAXED");
  });

  it("guarantees valid bounded JSON even on hard fallback with tiny budget and multi-byte text", () => {
    const hugeWideObject: Record<string, string> = {};
    for (let i = 0; i < 200; i += 1) {
      hugeWideObject[`field_${i}`] = `🚀日志内容_${i}_https://u:pw@host.local/path`;
    }

    const res = boundedSanitizedJsonContent(hugeWideObject, 512);
    const text = res.content[0].text;

    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(512);
    expect(text).not.toContain(":pw@");
    const parsed = parse(res);
    expect(parsed._truncated).toBe(true);
  });
});
