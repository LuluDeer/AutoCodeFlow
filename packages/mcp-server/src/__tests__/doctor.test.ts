/**
 * Unit tests for `--doctor [--json]` self-check (`src/doctor.ts`) and CLI
 * wiring (`src/index.ts` parseCliArgs).
 */
import { describe, it, expect, vi } from "vitest";
import { parseCliArgs } from "../index";
import {
  JWT_OR_ADMIN_TOOL_NAMES,
  computePolicyReport,
  runDoctor,
  scrubSecrets,
} from "../doctor";
import { TOOL_TIERS, readAccessPolicy } from "../access-policy";
import { PROMPT_CATALOG } from "../prompts";
import {
  registerApplicationTools,
  registerAuditTools,
  registerDeploymentTools,
  registerEmployeeTools,
  registerEnterpriseTools,
  registerExecutorTools,
  registerGovernanceTools,
  registerWave55EnterpriseTools,
  registerWave56EnterpriseTools,
  registerWave57EnterpriseTools,
  registerWave58EnterpriseTools,
  registerMutexTools,
  registerObservabilityTools,
  registerProjectTools,
  registerSopTools,
  registerTaskTools,
  registerTurnaroundTools,
  registerWave48DiagnosticTools,
  withStructuredToolErrors,
} from "../tools";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("CLI --doctor argument parsing", () => {
  it("parses --doctor and --doctor --json in either order", () => {
    expect(parseCliArgs(["--doctor"])).toEqual({
      action: "doctor",
      output: "",
      exitCode: 0,
      json: false,
    });
    expect(parseCliArgs(["--doctor", "--json"])).toEqual({
      action: "doctor",
      output: "",
      exitCode: 0,
      json: true,
    });
    expect(parseCliArgs(["--json", "--doctor"])).toEqual({
      action: "doctor",
      output: "",
      exitCode: 0,
      json: true,
    });
  });

  it("--help mentions --doctor [--json]", () => {
    const res = parseCliArgs(["--help"]);
    expect(res.action).toBe("exit");
    expect(res.exitCode).toBe(0);
    expect(res.output).toContain("--doctor [--json]");
  });
});

describe("runDoctor", () => {
  it("passes (exit 0) for API key via /health/ready + /presence/overview without leaking the key", async () => {
    const secretKey = "acf_live_super_secret_token_987654321";
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "http://localhost:3105/api/health/ready") {
        return jsonResponse({
          code: 200,
          message: "success",
          data: { status: "ready", timestamp: "2026-12-26T18:00:00Z" },
        });
      }
      if (url === "http://localhost:3105/api/presence/overview") {
        const authHeader = (init?.headers as Record<string, string>)?.Authorization;
        expect(authHeader).toBe(`Bearer ${secretKey}`);
        return jsonResponse({
          code: 200,
          message: "success",
          data: {
            degraded: false,
            executors: { online: 3, busy: 1 },
            employees: [{ id: "e1" }, { id: "e2" }],
            activeSessions: [{ id: "s1" }],
          },
        });
      }
      return jsonResponse({ message: "Not Found" }, 404);
    });

    const env = {
      AUTOCODEFLOW_API_URL: "http://localhost:3105",
      AUTOCODEFLOW_API_KEY: secretKey,
    };

    const textRun = await runDoctor({
      env,
      fetchImpl: fetchMock as unknown as typeof fetch,
      json: false,
    });
    expect(textRun.exitCode).toBe(0);
    expect(textRun.report.ok).toBe(true);
    expect(textRun.report.connectivity.endpoint).toBe("/health/ready");
    expect(textRun.report.auth.endpoint).toBe("/presence/overview");
    expect(textRun.report.auth.credentialKind).toBe("api_key");
    expect(textRun.report.auth.presenceSummary).toEqual({
      degraded: false,
      employees: 2,
      activeSessions: 1,
      executorsOnline: 3,
    });
    expect(textRun.report.policy.tools).toEqual({
      total: 100,
      enabled: 81,
      blocked: 19,
      readonly: { total: 66, enabled: 66, blocked: 0 },
      mutating: { total: 15, enabled: 15, blocked: 0 },
      destructive: { total: 19, enabled: 0, blocked: 19 },
    });
    expect(textRun.report.policy.resources).toBe(5);
    expect(textRun.report.policy.prompts).toBe(PROMPT_CATALOG.length);
    expect(textRun.report.policy.prompts).toBe(7);
    expect(textRun.report.warnings).toHaveLength(1);
    expect(textRun.report.warnings[0]).toContain(
      `${JWT_OR_ADMIN_TOOL_NAMES.length} of 100`,
    );
    expect(textRun.report.warnings[0]).toContain("user JWT");
    expect(textRun.output).toContain("[PASS] Connectivity");
    expect(textRun.output).toContain("[PASS] Credential");
    expect(textRun.output).toContain("[WARN] API key credential detected");
    expect(textRun.output).toContain("Status: OK");
    expect(textRun.output).not.toContain(secretKey);
    expect(textRun.output).not.toContain("acf_live_");

    const jsonRun = await runDoctor({
      env,
      fetchImpl: fetchMock as unknown as typeof fetch,
      json: true,
    });
    expect(jsonRun.exitCode).toBe(0);
    expect(jsonRun.output).not.toContain(secretKey);
    const parsed = JSON.parse(jsonRun.output);
    expect(parsed.ok).toBe(true);
    expect(parsed.policy.tools.total).toBe(100);
    expect(parsed.warnings).toHaveLength(1);
    expect(parsed.warnings[0]).toContain("401/403");
  });

  it("falls back /health/ready → /health and validates JWT identity via /auth/profile without leaking tokens", async () => {
    const jwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI3In0.signature_secret_xyz";
    const refresh =
      "eyJhbGciOiJIUzI1NiJ9.eyJ0eXBlIjoicmVmcmVzaCJ9.refresh_secret_abc";

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "https://api.example.com/api/health/ready") {
        return jsonResponse({ message: "Not Found" }, 404);
      }
      if (url === "https://api.example.com/api/health") {
        return jsonResponse({ status: "healthy" }, 200);
      }
      if (url === "https://api.example.com/api/auth/profile") {
        return jsonResponse({
          code: 200,
          message: "success",
          data: { id: 7, username: "ops-admin", role: "admin" },
        });
      }
      return jsonResponse({ message: "Unexpected" }, 500);
    });

    const result = await runDoctor({
      env: {
        AUTOCODEFLOW_API_URL: "https://api.example.com/api",
        AUTOCODEFLOW_API_TOKEN: jwt,
        AUTOCODEFLOW_API_REFRESH_TOKEN: refresh,
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
      json: true,
    });

    expect(result.exitCode).toBe(0);
    expect(result.report.connectivity.ok).toBe(true);
    expect(result.report.connectivity.endpoint).toBe("/health");
    expect(result.report.auth.ok).toBe(true);
    expect(result.report.auth.endpoint).toBe("/auth/profile");
    expect(result.report.auth.credentialKind).toBe("jwt");
    expect(result.report.auth.hasRefreshToken).toBe(true);
    expect(result.report.auth.identity).toEqual({
      userId: "7",
      username: "ops-admin",
      role: "admin",
    });
    expect(result.report.warnings).toEqual([]);
    expect(result.output).not.toContain("[WARN]");
    expect(result.output).not.toContain(jwt);
    expect(result.output).not.toContain(refresh);
    expect(result.output).not.toContain("signature_secret_xyz");
  });

  it("falls back /auth/profile → /presence/overview for JWT when /auth/profile is 404", async () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig_fallback_123";
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/health/ready")) {
        return jsonResponse({ status: "ready" }, 200);
      }
      if (url.endsWith("/auth/profile")) {
        return jsonResponse({ message: "Not Found" }, 404);
      }
      if (url.endsWith("/presence/overview")) {
        return jsonResponse({ degraded: false, employees: [] }, 200);
      }
      return jsonResponse({}, 404);
    });

    const result = await runDoctor({
      env: {
        AUTOCODEFLOW_API_URL: "http://localhost:3105",
        AUTOCODEFLOW_API_TOKEN: jwt,
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result.exitCode).toBe(0);
    expect(result.report.auth.endpoint).toBe("/presence/overview");
    expect(result.output).not.toContain(jwt);
  });

  it("exits 1 when credentials are missing", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ status: "ready" }, 200));

    const result = await runDoctor({
      env: { AUTOCODEFLOW_API_URL: "http://localhost:3105" },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result.exitCode).toBe(1);
    expect(result.report.ok).toBe(false);
    expect(result.report.connectivity.ok).toBe(true);
    expect(result.report.auth.ok).toBe(false);
    expect(result.report.auth.configured).toBe(false);
    expect(result.output).toContain("[FAIL] Credential: not configured");
    expect(result.output).toContain("Status: FAILED");
  });

  it("exits 1 on 401 and scrubs echoed secrets and URL userinfo from error details", async () => {
    const secretKey = "acf_secret_leaked_in_upstream_body_1234";
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/health/ready")) {
        return jsonResponse({ status: "ready" }, 200);
      }
      return jsonResponse(
        {
          statusCode: 401,
          message: `Invalid key ${secretKey} on https://admin:dbpass@internal.local/api`,
        },
        401,
      );
    });

    const result = await runDoctor({
      env: {
        AUTOCODEFLOW_API_URL: "https://svc:urlpass@api.internal:3105",
        AUTOCODEFLOW_API_KEY: secretKey,
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
      json: true,
    });

    expect(result.exitCode).toBe(1);
    expect(result.report.auth.ok).toBe(false);
    expect(result.report.auth.statusCode).toBe(401);
    expect(result.report.apiUrl).toBe("https://[redacted]@api.internal:3105");
    expect(result.output).not.toContain(secretKey);
    expect(result.output).not.toContain("urlpass");
    expect(result.output).not.toContain("dbpass");
    expect(result.report.auth.error).toContain("[redacted]");
  });

  it("exits 1 when Admin API is unreachable and skips auth probe", async () => {
    const fetchMock = vi.fn(async () => {
      const err = new TypeError("fetch failed");
      (err as TypeError & { cause: Error }).cause = new Error(
        "connect ECONNREFUSED 127.0.0.1:3105",
      );
      throw err;
    });

    const result = await runDoctor({
      env: {
        AUTOCODEFLOW_API_URL: "http://127.0.0.1:3105",
        AUTOCODEFLOW_API_KEY: "acf_unreachable_test_key",
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result.exitCode).toBe(1);
    expect(result.report.connectivity.ok).toBe(false);
    expect(result.report.connectivity.reachable).toBe(false);
    expect(result.report.auth.ok).toBe(false);
    expect(result.report.auth.skipped).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.output).not.toContain("acf_unreachable_test_key");
  });

  it("exits 1 when /health/ready returns 503 not_ready while still reporting auth status", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/health/ready")) {
        return jsonResponse({ status: "not_ready" }, 503);
      }
      return jsonResponse({ degraded: true, employees: [] }, 200);
    });

    const result = await runDoctor({
      env: {
        AUTOCODEFLOW_API_URL: "http://localhost:3105",
        AUTOCODEFLOW_API_KEY: "acf_key_for_503_check",
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result.exitCode).toBe(1);
    expect(result.report.ok).toBe(false);
    expect(result.report.connectivity.ok).toBe(false);
    expect(result.report.connectivity.reachable).toBe(true);
    expect(result.report.connectivity.statusCode).toBe(503);
    expect(result.report.connectivity.serverStatus).toBe("not_ready");
    expect(result.report.auth.ok).toBe(true);
  });

  it("accurately computes readonly / mutating / destructive tool statistics for every AccessPolicy mode", () => {
    const readonlyPolicy = computePolicyReport(
      readAccessPolicy({ AUTOCODEFLOW_MCP_READONLY: "1" }),
    );
    expect(readonlyPolicy.readonlyMode).toBe(true);
    expect(readonlyPolicy.tools).toEqual({
      total: 100,
      enabled: 66,
      blocked: 34,
      readonly: { total: 66, enabled: 66, blocked: 0 },
      mutating: { total: 15, enabled: 0, blocked: 15 },
      destructive: { total: 19, enabled: 0, blocked: 19 },
    });

    const allowlistPolicy = computePolicyReport(
      readAccessPolicy({
        AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE: "update_task, delete_task",
      }),
    );
    expect(allowlistPolicy.allowDestructiveMode).toBe("allowlist");
    expect(allowlistPolicy.allowDestructiveList).toEqual([
      "delete_task",
      "update_task",
    ]);
    expect(allowlistPolicy.tools).toEqual({
      total: 100,
      enabled: 83,
      blocked: 17,
      readonly: { total: 66, enabled: 66, blocked: 0 },
      mutating: { total: 15, enabled: 15, blocked: 0 },
      destructive: { total: 19, enabled: 2, blocked: 17 },
    });

    const wildcardPolicy = computePolicyReport(
      readAccessPolicy({ AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE: "*" }),
    );
    expect(wildcardPolicy.allowDestructiveMode).toBe("all");
    expect(wildcardPolicy.tools).toEqual({
      total: 100,
      enabled: 100,
      blocked: 0,
      readonly: { total: 66, enabled: 66, blocked: 0 },
      mutating: { total: 15, enabled: 15, blocked: 0 },
      destructive: { total: 19, enabled: 19, blocked: 0 },
    });
  });

  it("BUG-PLAT-06: scrubSecrets scrubs secrets, URL userinfo, Bearer, acf_*, and JWTs BEFORE 256-char truncation", () => {
    const unknownJwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI5OSIsImVtYWlsIjoibGVha0BleGFtcGxlLmNvbSJ9.super_secret_jwt_sig_999";
    // Place JWT starting at index 210 so it straddles the 256-char truncation boundary
    const jwtBoundaryInput = `${"x".repeat(210)} jwt=${unknownJwt}`;
    const jwtScrubbed = scrubSecrets(jwtBoundaryInput, []);
    expect(jwtScrubbed.length).toBeLessThanOrEqual(256);
    expect(jwtScrubbed).toContain("jwt=[redacted]");
    expect(jwtScrubbed).not.toContain("eyJhbGci");
    expect(jwtScrubbed).not.toContain("eyJzdWI");
    expect(jwtScrubbed).not.toContain("super_secret_jwt_sig_999");

    // Bearer <opaque_token> straddling the 256-char boundary (and case-insensitive + idempotent)
    const bearerBoundary = `${"b".repeat(225)} Authorization: Bearer opaque_tok_crossing_256_boundary_xyz`;
    const bearerScrubbed = scrubSecrets(bearerBoundary, []);
    expect(bearerScrubbed).not.toContain("opaque_tok");
    expect(bearerScrubbed).toContain("Bearer [red");
    expect(scrubSecrets("header: bearer my_opaque_secret, retry", [])).toBe(
      "header: bearer [redacted], retry",
    );
    expect(scrubSecrets("Authorization: Bearer [redacted]", [])).toBe(
      "Authorization: Bearer [redacted]",
    );

    // acf_* key straddling the 256-char boundary
    const acfBoundary = `${"k".repeat(245)} key=acf_live_boundary_key_999999`;
    const acfScrubbed = scrubSecrets(acfBoundary, []);
    expect(acfScrubbed).not.toContain("acf_live_");
    expect(acfScrubbed).not.toContain("boundary_key");

    // Explicit env secret straddling the 256-char boundary
    const rawSecret = "custom_opaque_secret_straddling_256_chars";
    const secretBoundary = `${"s".repeat(240)} ${rawSecret}`;
    const secretScrubbed = scrubSecrets(secretBoundary, [rawSecret]);
    expect(secretScrubbed).not.toContain("custom_opaque");

    // URL userinfo straddling the 256-char boundary
    const urlBoundary = `${"u".repeat(240)} https://admin:verysecretpw@internal.local/api`;
    const urlScrubbed = scrubSecrets(urlBoundary, []);
    expect(urlScrubbed).not.toContain("verysecretpw");
    expect(urlScrubbed).toContain("https://[");
  });

  it("BUG-PLAT-06: runDoctor never leaks an upstream 401 JWT or Bearer token crossing char 256", async () => {
    const upstreamJwt =
      "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJhZG1pbiIsIm9yZyI6InByb2QifQ.rsa_sig_never_leak_12345";
    const bearerOpaque = "opaque_upstream_bearer_token_987654321";
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/health/ready")) {
        return jsonResponse({ status: "ready" }, 200);
      }
      return jsonResponse(
        {
          statusCode: 401,
          message:
            `${"P".repeat(200)} Bearer ${bearerOpaque} token=${upstreamJwt}`,
        },
        401,
      );
    });

    const result = await runDoctor({
      env: {
        AUTOCODEFLOW_API_URL: "http://localhost:3105",
        AUTOCODEFLOW_API_KEY: "acf_caller_key_123456",
      },
      fetchImpl: fetchMock as unknown as typeof fetch,
      json: true,
    });

    expect(result.exitCode).toBe(1);
    expect(result.output).not.toContain("eyJhbGci");
    expect(result.output).not.toContain("eyJzdWI");
    expect(result.output).not.toContain("rsa_sig_never_leak");
    expect(result.output).not.toContain("opaque_upstream_bearer_token");
    expect(result.report.auth.error).toContain("Bearer [redacted]");
    expect(result.report.auth.error).toContain("token=[redacted]");
  });

  it("JWT_OR_ADMIN_TOOL_NAMES stays aligned with registered ADMIN-only and JWT-only tool descriptions", () => {
    const descriptions = new Map<string, string>();
    const fakeServer = {
      _registeredTools: {},
      tool: (name: string, description: string) => {
        descriptions.set(name, description);
      },
    };
    const wrapped = withStructuredToolErrors(fakeServer as never);
    const call = vi.fn().mockResolvedValue({ ok: true });
    for (const fn of [
      registerTaskTools,
      registerApplicationTools,
      registerMutexTools,
      registerDeploymentTools,
      registerExecutorTools,
      registerObservabilityTools,
      registerAuditTools,
      registerProjectTools,
      registerSopTools,
      registerTurnaroundTools,
      registerEmployeeTools,
      registerEnterpriseTools,
      registerWave48DiagnosticTools,
      registerGovernanceTools,
      registerWave55EnterpriseTools,
      registerWave56EnterpriseTools,
      registerWave57EnterpriseTools,
      registerWave58EnterpriseTools,
    ]) {
      fn(wrapped as never, call as never);
    }

    const detected = [...descriptions.entries()]
      .filter(([, desc]) => /ADMIN only|JWT-only|JWT\/ADMIN/i.test(desc))
      .map(([name]) => name)
      .sort();

    for (const name of JWT_OR_ADMIN_TOOL_NAMES) {
      expect(TOOL_TIERS[name], `${name} must exist in TOOL_TIERS`).toBeDefined();
    }
    // Regression lock (Auditor 3 P2-1): @Roles(ADMIN, USER) tools reject acf_* API keys
    // with 403 under RolesGuard (ApiKeyUser has no .role) and must stay in JWT_OR_ADMIN_TOOL_NAMES.
    for (const rolesGated of [
      "list_orchestration_blueprints",
      "classify_shell_readonly",
      "inspect_cron_fleet_clashes",
      "inspect_capability_surface",
      "search_mcp_tools_bm25",
      "get_dependency_dag_graph",
      "get_employee_skill_matrix",
      "preflight_tool_call_sandbox",
      "simulate_llm_failover_chaos",
      "list_mcp_hub_profiles",
      "list_employee_roundtables",
      "get_kb_index_health",
      "get_traffic_lanes_status",
    ]) {
      expect(JWT_OR_ADMIN_TOOL_NAMES).toContain(rolesGated);
    }
    expect([...JWT_OR_ADMIN_TOOL_NAMES].sort()).toEqual(detected);
  });
});
