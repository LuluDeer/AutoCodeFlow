/**
 * Real MCP protocol round-trip tests (McpServer + InMemoryTransport + Client)
 * for the 5 read-only AutoCodeFlow ResourceTemplates in `src/resources.ts`.
 */
import { describe, it, expect, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import {
  RESOURCE_TEMPLATES,
  callResource,
  registerResources,
} from "../resources";
import { MAX_RESPONSE_FIELD_BYTES } from "../tools/shared";
import type { ApiCall } from "../tools/shared";

const VALID_UUID_1 = "11111111-1111-4111-8111-111111111111";
const VALID_UUID_2 = "22222222-2222-4222-8222-222222222222";
const VALID_UUID_3 = "33333333-3333-4333-8333-333333333333";
const VALID_UUID_4 = "44444444-4444-4444-8444-444444444444";

async function createConnectedClient(call: ApiCall) {
  const server = new McpServer({ name: "acf-resources-test", version: "0.0.0" });
  registerResources(server, call);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "acf-test-client", version: "0.0.0" });
  await client.connect(clientTransport);
  return { client, server };
}

describe("MCP Resources (5 read-only ResourceTemplates)", () => {
  it("lists all 5 resource templates with exact URI patterns and metadata", async () => {
    const call = vi.fn();
    const { client } = await createConnectedClient(call as unknown as ApiCall);

    const listed = await client.listResourceTemplates();
    expect(listed.resourceTemplates).toHaveLength(5);

    const uris = listed.resourceTemplates.map((t) => t.uriTemplate);
    expect(uris).toEqual([
      "acf://sops/{slug}",
      "acf://employees/{employeeId}/profile",
      "acf://executions/{executionId}/timeline",
      "acf://kb/{docId}",
      "acf://orchestration/runs/{runId}",
    ]);
    expect(uris).toEqual(RESOURCE_TEMPLATES.map((t) => t.uriTemplate));
    for (const tpl of listed.resourceTemplates) {
      expect(tpl.mimeType).toBe("application/json");
      expect(tpl.description?.length).toBeGreaterThan(10);
    }
    expect(call).not.toHaveBeenCalled();
  });

  it("acf://sops/{slug} reads GET /sop/by-slug/:slug and redacts secrets & URL credentials", async () => {
    const call = vi.fn().mockResolvedValue({
      id: VALID_UUID_1,
      slug: "prod-db-failover",
      title: "Prod DB Failover",
      status: "published",
      currentVersion: "v2",
      applicationId: VALID_UUID_2,
      frontMatterJson: {
        capabilities: ["http"],
        acceptance: [{ kind: "command", run: "check-db", expect: "ok" }],
        apiKey: "super-secret-value",
      },
      bodyMarkdown:
        "Connect to postgres://admin:p4ssw0rd@db.internal:5432/prod and run failover.",
      createdBy: "user:1",
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-10T00:00:00Z",
      internalOnlyUnusedField: "should-not-leak",
    });
    const { client } = await createConnectedClient(call as unknown as ApiCall);

    const res = await client.readResource({ uri: "acf://sops/prod-db-failover" });
    expect(call).toHaveBeenCalledWith("GET", "/sop/by-slug/prod-db-failover");
    expect(res.contents).toHaveLength(1);
    expect(res.contents[0].mimeType).toBe("application/json");

    const parsed = JSON.parse((res.contents[0] as { text: string }).text);
    expect(parsed.resource).toBe("sop");
    expect(parsed.slug).toBe("prod-db-failover");
    expect(parsed.status).toBe("published");
    expect(parsed.frontMatter.capabilities).toEqual(["http"]);
    expect(parsed.frontMatter.apiKey).toBe("[redacted]");
    expect(parsed.bodyMarkdown).toContain("postgres://[redacted]@db.internal:5432/prod");
    expect(parsed.bodyMarkdown).not.toContain("p4ssw0rd");
    expect(parsed.internalOnlyUnusedField).toBeUndefined();
  });

  it("acf://employees/{employeeId}/profile reads GET /employees/:employeeId with capability overview", async () => {
    const call = vi.fn().mockResolvedValue({
      id: VALID_UUID_1,
      projectId: VALID_UUID_2,
      name: "SRE On-Call",
      title: "Incident Responder",
      grade: "senior",
      status: "published",
      currentVersionId: VALID_UUID_3,
      currentVersion: {
        id: VALID_UUID_3,
        version: 4,
        status: "published",
        personaPrompt: "Investigate alerts using https://bot:topsecret@ops.local/api",
        capabilitySet: ["http", "filesystem"],
        memoryPolicy: { retentionDays: 30 },
        triggerConfig: [{ type: "cron", expr: "*/5 * * * *", webhookSecret: "whsec_123" }],
        approvalPolicy: { requireApprovalForDestructive: true },
        changelog: "Added alert correlation",
      },
    });
    const { client } = await createConnectedClient(call as unknown as ApiCall);

    const res = await client.readResource({
      uri: `acf://employees/${VALID_UUID_1}/profile`,
    });
    expect(call).toHaveBeenCalledWith("GET", `/employees/${VALID_UUID_1}`);

    const parsed = JSON.parse((res.contents[0] as { text: string }).text);
    expect(parsed.resource).toBe("employee_profile");
    expect(parsed.name).toBe("SRE On-Call");
    expect(parsed.capabilityOverview).toEqual({
      capabilityCount: 2,
      capabilities: ["http", "filesystem"],
      triggerCount: 1,
      hasApprovalPolicy: true,
    });
    expect(parsed.currentVersion.personaPrompt).not.toContain("topsecret");
    expect(parsed.currentVersion.personaPrompt).toContain(
      "https://[redacted]@ops.local/api",
    );
    expect(parsed.currentVersion.triggerConfig[0].webhookSecret).toBe("[redacted]");
  });

  it("acf://executions/{executionId}/timeline reads GET /tasks/executions/:executionId, strips logs, adds triageSummary", async () => {
    const call = vi.fn().mockResolvedValue({
      id: VALID_UUID_2,
      taskId: VALID_UUID_1,
      taskName: "nightly-etl",
      status: "failed",
      executorId: "exec-node-01",
      startTime: "2026-12-26T10:00:00.000Z",
      endTime: "2026-12-26T10:00:12.500Z",
      duration: 12500,
      exitCode: 137,
      retryCount: 2,
      errorMessage: "OOM killed while calling https://svc:secret99@etl.local/run",
      logs: "HUGE 512KB RAW LOG PAYLOAD ...",
      secrets: { DB_PASS: "must-never-appear" },
      params: { env: "prod", accessToken: "tok_abc" },
    });
    const { client } = await createConnectedClient(call as unknown as ApiCall);

    const res = await client.readResource({
      uri: `acf://executions/${VALID_UUID_2}/timeline`,
    });
    expect(call).toHaveBeenCalledWith("GET", `/tasks/executions/${VALID_UUID_2}`);

    const parsed = JSON.parse((res.contents[0] as { text: string }).text);
    expect(parsed.resource).toBe("execution_timeline");
    expect(parsed.logsStripped).toBe(true);
    expect(parsed.note).toContain("get_execution_logs");
    expect(parsed.execution.logs).toBeUndefined();
    expect(parsed.execution.secrets).toBeUndefined();
    expect(parsed.execution.params).toEqual({
      env: "prod",
      accessToken: "[redacted]",
    });
    expect(parsed.triageSummary).toMatchObject({
      status: "failed",
      phase: "terminal",
      elapsedMs: 12500,
      exitCode: 137,
      hasError: true,
      retryCount: 2,
      executorId: "exec-node-01",
      taskId: VALID_UUID_1,
    });
    expect(parsed.triageSummary.errorPreview).toContain(
      "https://[redacted]@etl.local/run",
    );
    expect(parsed.triageSummary.errorPreview).not.toContain("secret99");
  });

  it("acf://kb/{docId} reads GET /kb-docs/:docId and omits internal ACL/owner IDs", async () => {
    const call = vi.fn().mockResolvedValue({
      id: VALID_UUID_3,
      title: "Redis Failover Handbook",
      content: "Use sentinel endpoint redis://default:s3cr3t@redis.internal:6379",
      folder: "sre/databases",
      tags: ["redis", "dr"],
      visibility: "team",
      sensitivity: "internal",
      projectId: VALID_UUID_1,
      aclUserIds: [101, 102],
      ownerUserId: 101,
      updatedByUserId: 102,
      version: 5,
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-20T00:00:00Z",
      archivedAt: null,
    });
    const { client } = await createConnectedClient(call as unknown as ApiCall);

    const res = await client.readResource({ uri: `acf://kb/${VALID_UUID_3}` });
    expect(call).toHaveBeenCalledWith("GET", `/kb-docs/${VALID_UUID_3}`);

    const parsed = JSON.parse((res.contents[0] as { text: string }).text);
    expect(parsed.resource).toBe("kb_document");
    expect(parsed.title).toBe("Redis Failover Handbook");
    expect(parsed.version).toBe(5);
    expect(parsed.content).toContain("redis://[redacted]@redis.internal:6379");
    expect(parsed.content).not.toContain("s3cr3t");
    // Least-information projection: internal ACL fields omitted
    expect(parsed.aclUserIds).toBeUndefined();
    expect(parsed.ownerUserId).toBeUndefined();
    expect(parsed.updatedByUserId).toBeUndefined();
  });

  it("acf://orchestration/runs/{runId} reads GET /orchestration-runs/:runId with waiting overview", async () => {
    const call = vi.fn().mockResolvedValue({
      id: VALID_UUID_4,
      graphId: VALID_UUID_1,
      graphVersion: 3,
      rootWorkItemId: VALID_UUID_2,
      traceId: "trace-abc",
      state: "waiting",
      idempotencyKey: "idem-internal-only",
      startedAt: "2026-12-26T11:00:00Z",
      finishedAt: null,
      createdAt: "2026-12-26T10:59:59Z",
      waitingOn: { kind: "human_approval", nodeKey: "approve_release" },
      waitingNodes: [{ nodeRunId: "nr-2", nodeKey: "approve_release", reason: "approval" }],
      nodeRuns: [
        { id: "nr-1", nodeKey: "build", state: "succeeded" },
        { id: "nr-2", nodeKey: "approve_release", state: "waiting" },
        { id: "nr-3", nodeKey: "deploy", state: "pending" },
      ],
      contextSnapshot: { releaseTag: "v2.8.0", clientSecret: "cs_999" },
    });
    const { client } = await createConnectedClient(call as unknown as ApiCall);

    const res = await client.readResource({
      uri: `acf://orchestration/runs/${VALID_UUID_4}`,
    });
    expect(call).toHaveBeenCalledWith("GET", `/orchestration-runs/${VALID_UUID_4}`);

    const parsed = JSON.parse((res.contents[0] as { text: string }).text);
    expect(parsed.resource).toBe("orchestration_run");
    expect(parsed.state).toBe("waiting");
    expect(parsed.waitingOn).toEqual({
      kind: "human_approval",
      nodeKey: "approve_release",
    });
    expect(parsed.waitingNodes).toHaveLength(1);
    expect(parsed.overview).toEqual({
      totalNodes: 3,
      waitingNodeCount: 1,
      isWaiting: true,
      stateCounts: {
        succeeded: 1,
        waiting: 1,
        pending: 1,
      },
    });
    expect(parsed.contextSnapshot).toEqual({
      releaseTag: "v2.8.0",
      clientSecret: "[redacted]",
    });
    expect(parsed.idempotencyKey).toBeUndefined();
  });

  it("rejects path traversal and malformed UUIDs before issuing any API call", async () => {
    const call = vi.fn();
    const { client } = await createConnectedClient(call as unknown as ApiCall);

    const invalidUris = [
      "acf://sops/..%2Fusers",
      "acf://sops/bad..slug",
      "acf://employees/not-a-uuid/profile",
      "acf://executions/..%2Fadmin/timeline",
      "acf://kb/not-a-uuid",
      "acf://orchestration/runs/12345",
    ];

    for (const uri of invalidUris) {
      await expect(client.readResource({ uri })).rejects.toThrow(/Invalid/i);
    }
    expect(call).not.toHaveBeenCalled();
  });

  it("propagates backend errors (e.g. 403/404) without privilege bypass", async () => {
    const call = vi
      .fn()
      .mockRejectedValue(new Error("Forbidden (403): ADMIN role required"));
    const { client } = await createConnectedClient(call as unknown as ApiCall);

    await expect(
      client.readResource({ uri: "acf://sops/admin-only-sop" }),
    ).rejects.toThrow(/403/);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("BUG-PLAT-06: callResource wraps non-McpError as sanitized InternalError and strips URL credentials/ANSI/newlines", async () => {
    const boundaryUrl = `${"e".repeat(240)} https://svc:super_secret_pw@internal.local/api\n    at secret.ts:42\u001b[31m`;
    const call = vi.fn().mockRejectedValue(new Error(boundaryUrl));
    const { client } = await createConnectedClient(call as unknown as ApiCall);

    let caught: unknown;
    try {
      await client.readResource({ uri: "acf://sops/my-sop" });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(McpError);
    const mcpErr = caught as McpError;
    expect(mcpErr.code).toBe(ErrorCode.InternalError);
    expect(mcpErr.message).not.toContain("super_secret_pw");
    expect(mcpErr.message).not.toContain("\u001b");
    expect(mcpErr.message).not.toContain("\n");
    expect(mcpErr.message).not.toContain("at secret.ts:42");

    // Non-Error throws are also safely wrapped as InternalError without leaking credentials
    await expect(
      callResource(async () => {
        throw "raw failure at postgres://admin:db_secret@db.internal:5432/acf\nstack";
      }),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof McpError &&
        err.code === ErrorCode.InternalError &&
        err.message.includes("postgres://[redacted]@db.internal:5432/acf") &&
        !err.message.includes("db_secret") &&
        !err.message.includes("\n")
      );
    });

    // Explicit InvalidParams McpError is preserved without being downgraded
    await expect(
      callResource(async () => {
        throw new McpError(ErrorCode.InvalidParams, "bad slug");
      }),
    ).rejects.toSatisfy((err: unknown) => {
      return err instanceof McpError && err.code === ErrorCode.InvalidParams;
    });
  });

  it("BUG-PLAT-15: truncates oversized SOP bodyMarkdown (>64 KiB) safely with redaction before cut", async () => {
    const oversizedBody =
      "A".repeat(MAX_RESPONSE_FIELD_BYTES - 10) +
      "https://ops:boundary_pw@db.internal/run" +
      "😀".repeat(2000);
    const call = vi.fn().mockResolvedValue({
      id: VALID_UUID_1,
      slug: "huge-sop",
      title: "Huge SOP",
      status: "published",
      bodyMarkdown: oversizedBody,
    });
    const { client } = await createConnectedClient(call as unknown as ApiCall);

    const res = await client.readResource({ uri: "acf://sops/huge-sop" });
    const text = (res.contents[0] as { text: string }).text;
    const parsed = JSON.parse(text);

    expect(parsed.truncated).toBe(true);
    expect(parsed.originalChars).toBeGreaterThan(MAX_RESPONSE_FIELD_BYTES);
    expect(typeof parsed.bodyMarkdown).toBe("string");
    expect(Buffer.byteLength(parsed.bodyMarkdown, "utf8")).toBeLessThanOrEqual(
      MAX_RESPONSE_FIELD_BYTES,
    );
    expect(text).not.toContain("boundary_pw");
  });

  it("BUG-PLAT-15: truncates oversized KB content (>64 KiB) to valid JSON without breaking surrogate pairs", async () => {
    // 25,000 emoji = 100,000 UTF-8 bytes > 64 KiB (each emoji is 4 bytes / 2 UTF-16 code units)
    const oversizedContent = "📘".repeat(25_000);
    const call = vi.fn().mockResolvedValue({
      id: VALID_UUID_3,
      title: "Huge KB Doc",
      content: oversizedContent,
    });
    const { client } = await createConnectedClient(call as unknown as ApiCall);

    const res = await client.readResource({ uri: `acf://kb/${VALID_UUID_3}` });
    const parsed = JSON.parse((res.contents[0] as { text: string }).text);

    expect(parsed.truncated).toBe(true);
    expect(parsed.originalChars).toBe(oversizedContent.length);
    expect(Buffer.byteLength(parsed.content, "utf8")).toBeLessThanOrEqual(
      MAX_RESPONSE_FIELD_BYTES,
    );
    // Ensure we never end on an unpaired UTF-16 high surrogate
    const lastCode = parsed.content.charCodeAt(parsed.content.length - 1);
    expect(lastCode < 0xd800 || lastCode > 0xdbff).toBe(true);
  });

  it("BUG-PLAT-15: truncates oversized execution.result (both string and object) and redacts secrets before truncation", async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce({
        id: VALID_UUID_2,
        taskId: VALID_UUID_1,
        status: "success",
        result: "R".repeat(80_000),
      })
      .mockResolvedValueOnce({
        id: VALID_UUID_2,
        taskId: VALID_UUID_1,
        status: "success",
        result: {
          apiKey: "super_secret_key",
          cookie: "sid=secret_cookie",
          url: "https://u:obj_pw@host.internal/api",
          blob: "Z".repeat(80_000),
        },
      });
    const { client } = await createConnectedClient(call as unknown as ApiCall);

    // Case 1: oversized string result
    const resStr = await client.readResource({
      uri: `acf://executions/${VALID_UUID_2}/timeline`,
    });
    const parsedStr = JSON.parse((resStr.contents[0] as { text: string }).text);
    expect(parsedStr.truncated).toBe(true);
    expect(parsedStr.originalChars).toBe(80_000);
    expect(typeof parsedStr.execution.result).toBe("string");
    expect(
      Buffer.byteLength(parsedStr.execution.result, "utf8"),
    ).toBeLessThanOrEqual(MAX_RESPONSE_FIELD_BYTES);

    // Case 2: oversized object result (secrets redacted BEFORE preview serialization)
    const resObj = await client.readResource({
      uri: `acf://executions/${VALID_UUID_2}/timeline`,
    });
    const objText = (resObj.contents[0] as { text: string }).text;
    const parsedObj = JSON.parse(objText);
    expect(parsedObj.truncated).toBe(true);
    expect(parsedObj.originalChars).toBeGreaterThan(80_000);
    expect(parsedObj.execution.result.truncated).toBe(true);
    expect(
      Buffer.byteLength(parsedObj.execution.result.preview, "utf8"),
    ).toBeLessThanOrEqual(MAX_RESPONSE_FIELD_BYTES);
    expect(objText).not.toContain("super_secret_key");
    expect(objText).not.toContain("secret_cookie");
    expect(objText).not.toContain("obj_pw");
  });

  it("BUG-PLAT-15: truncates oversized orchestration contextSnapshot and nodeRuns while preserving accurate overview counts", async () => {
    const manyNodeRuns = Array.from({ length: 800 }, (_, i) => ({
      id: `nr-${i}`,
      nodeKey: `step_${i}`,
      state: i % 2 === 0 ? "succeeded" : "failed",
      summary: "x".repeat(120),
    }));
    const call = vi
      .fn()
      .mockResolvedValueOnce({
        id: VALID_UUID_4,
        state: "running",
        nodeRuns: manyNodeRuns,
        waitingNodes: [],
        contextSnapshot: {
          cookie: "sid=ctx_secret",
          hugeState: "C".repeat(90_000),
        },
      })
      .mockResolvedValueOnce({
        id: VALID_UUID_4,
        state: "running",
        nodeRuns: [
          {
            id: "nr-big-1",
            nodeKey: "extract",
            state: "succeeded",
            output: "O".repeat(80_000),
            apiKey: "node_secret_val",
          },
          {
            id: "nr-big-2",
            nodeKey: "load",
            state: "running",
            output: "small",
          },
        ],
        waitingNodes: [],
        contextSnapshot: { ok: true },
      });
    const { client } = await createConnectedClient(call as unknown as ApiCall);

    // Case 1: huge contextSnapshot + 800 nodeRuns
    const res1 = await client.readResource({
      uri: `acf://orchestration/runs/${VALID_UUID_4}`,
    });
    const text1 = (res1.contents[0] as { text: string }).text;
    const parsed1 = JSON.parse(text1);
    expect(parsed1.truncated).toBe(true);
    expect(parsed1.truncatedFields).toEqual(["contextSnapshot", "nodeRuns"]);
    expect(parsed1.contextSnapshot.truncated).toBe(true);
    expect(
      Buffer.byteLength(parsed1.contextSnapshot.preview, "utf8"),
    ).toBeLessThanOrEqual(MAX_RESPONSE_FIELD_BYTES);
    expect(text1).not.toContain("ctx_secret");
    // Overview still reflects all 800 original nodes
    expect(parsed1.overview.totalNodes).toBe(800);
    expect(parsed1.overview.stateCounts).toEqual({
      succeeded: 400,
      failed: 400,
    });
    expect(parsed1.nodeRunsTruncation.truncated).toBe(true);
    expect(parsed1.nodeRunsTruncation.originalCount).toBe(800);
    expect(parsed1.nodeRunsTruncation.keptCount).toBeLessThan(800);
    expect(
      Buffer.byteLength(JSON.stringify(parsed1.nodeRuns), "utf8"),
    ).toBeLessThanOrEqual(MAX_RESPONSE_FIELD_BYTES);

    // Case 2: few nodeRuns with oversized per-item payload (compacts item while keeping all entries)
    const res2 = await client.readResource({
      uri: `acf://orchestration/runs/${VALID_UUID_4}`,
    });
    const text2 = (res2.contents[0] as { text: string }).text;
    const parsed2 = JSON.parse(text2);
    expect(parsed2.truncated).toBe(true);
    expect(parsed2.truncatedFields).toEqual(["nodeRuns"]);
    expect(parsed2.nodeRuns).toHaveLength(2);
    expect(parsed2.nodeRuns[0].truncated).toBe(true);
    expect(parsed2.nodeRuns[0].apiKey).toBe("[redacted]");
    expect(text2).not.toContain("node_secret_val");
    expect(
      Buffer.byteLength(JSON.stringify(parsed2.nodeRuns), "utf8"),
    ).toBeLessThanOrEqual(MAX_RESPONSE_FIELD_BYTES);
  });

  it("MCP SDK 1.32 list callbacks enumerate bounded resources across all 5 templates and scrub URL credentials", async () => {
    const call = vi.fn(async (_method: string, path: string) => {
      if (path.startsWith("/sop?")) {
        return {
          items: [
            {
              slug: "prod-failover",
              title: "Prod Failover https://admin:pw@ops.local",
              description: "Failover runbook",
            },
            { slug: "../invalid", title: "Should Skip" },
          ],
        };
      }
      if (path.startsWith("/employees?")) {
        return {
          data: [
            { id: VALID_UUID_1, name: "SRE Bot", title: "On-Call Responder" },
            { id: "bad-id", name: "Skip Me" },
          ],
        };
      }
      if (path.startsWith("/tasks/executions/all?")) {
        return {
          data: [{ id: VALID_UUID_2, taskName: "nightly-etl", status: "failed" }],
        };
      }
      if (path.startsWith("/kb-docs?")) {
        return {
          data: [
            { id: VALID_UUID_3, title: "Redis Handbook", folder: "sre/db" },
          ],
        };
      }
      if (path.startsWith("/orchestration-runs?")) {
        return {
          items: [
            { id: VALID_UUID_4, state: "waiting", traceId: "trace-1" },
          ],
        };
      }
      return { items: [] };
    });
    const { client } = await createConnectedClient(call as unknown as ApiCall);

    const listed = await client.listResources();
    const uris = listed.resources.map((r) => r.uri);
    expect(uris).toEqual([
      "acf://sops/prod-failover",
      `acf://employees/${VALID_UUID_1}/profile`,
      `acf://executions/${VALID_UUID_2}/timeline`,
      `acf://kb/${VALID_UUID_3}`,
      `acf://orchestration/runs/${VALID_UUID_4}`,
    ]);
    expect(listed.resources[0].name).not.toContain(":pw@");
    expect(listed.resources[0].name).toContain("https://[redacted]@ops.local");
  });

  it("list callbacks fail open with empty arrays when API calls return 403/500/network errors", async () => {
    const call = vi.fn(async (_method: string, path: string) => {
      if (path.startsWith("/kb-docs?")) {
        return {
          data: [{ id: VALID_UUID_3, title: "Only Accessible Doc" }],
        };
      }
      throw new Error("API error (403): Forbidden");
    });
    const { client } = await createConnectedClient(call as unknown as ApiCall);

    const partial = await client.listResources();
    expect(partial.resources.map((r) => r.uri)).toEqual([
      `acf://kb/${VALID_UUID_3}`,
    ]);

    const totalFailCall = vi.fn().mockRejectedValue(new Error("ECONNREFUSED"));
    const { client: failingClient } = await createConnectedClient(
      totalFailCall as unknown as ApiCall,
    );
    const empty = await failingClient.listResources();
    expect(empty.resources).toEqual([]);
  });

  it("complete callbacks suggest bounded matching identifiers and fail open on API errors", async () => {
    const call = vi.fn(async (_method: string, path: string) => {
      if (path.startsWith("/sop?")) {
        return {
          items: [
            { slug: "prod-db-failover", title: "Production DB Failover" },
            { slug: "staging-deploy", title: "Staging Deploy" },
            { slug: "prod-cache-flush", title: "Cache Flush" },
            { slug: "../bad-slug", title: "Invalid" },
          ],
        };
      }
      if (path.startsWith("/employees?")) {
        return {
          data: [
            { id: VALID_UUID_1, name: "SRE On-Call", title: "Incident Bot" },
            { id: VALID_UUID_2, name: "Finance Analyst", title: "Reports" },
          ],
        };
      }
      throw new Error("API error (500): Internal error");
    });
    const { client } = await createConnectedClient(call as unknown as ApiCall);

    const sopCompletions = await client.complete({
      ref: { type: "ref/resource", uri: "acf://sops/{slug}" },
      argument: { name: "slug", value: "prod" },
    });
    expect(sopCompletions.completion.values).toEqual([
      "prod-db-failover",
      "prod-cache-flush",
    ]);

    // Label matching works for UUID-keyed templates too
    const empCompletions = await client.complete({
      ref: {
        type: "ref/resource",
        uri: "acf://employees/{employeeId}/profile",
      },
      argument: { name: "employeeId", value: "sre" },
    });
    expect(empCompletions.completion.values).toEqual([VALID_UUID_1]);

    // Fail-open when backend returns an error
    const failedCompletions = await client.complete({
      ref: { type: "ref/resource", uri: "acf://kb/{docId}" },
      argument: { name: "docId", value: "111" },
    });
    expect(failedCompletions.completion.values).toEqual([]);
  });
});
