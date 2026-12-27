// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 915 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import "reflect-metadata";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import type { McpClientServer } from "../../../mcp-client/entities/mcp-client-server.entity";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentSession } from "../../entities/agent-session.entity";
import type { AgentStep } from "../../entities/agent-step.entity";
import type { AgentToolCall } from "../../entities/agent-tool-call.entity";
import {
  Bm25ToolIndex,
  boundedLevenshtein,
  extractJsonSchemaTextParts,
  findNearestToolName,
  searchToolsBm25,
  tokenizeBm25Text,
  type IndexableToolInput,
} from "../bm25-tool-index.util";
import {
  formatMicrocompactTombstone,
  isReadOnlyMicrocompactTool,
  isToolErrorOutput,
  runLosslessMicrocompact,
  type MicrocompactStepInput,
  type MicrocompactToolCallRef,
} from "../lossless-microcompact.util";
import { ToolSearchMicrocompactController } from "../tool-search-microcompact.controller";
import { ToolSearchMicrocompactService } from "../tool-search-microcompact.service";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const SERVER_ID_OPS = "22222222-2222-4222-8222-222222222222";
const SERVER_ID_GIT = "33333333-3333-4333-8333-333333333333";

const OWNER_USER: AuthUser = {
  id: 101,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const OTHER_USER: AuthUser = {
  id: 202,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};

const ASSIGNEE_USER: AuthUser = {
  id: 303,
  username: "carol",
  email: "carol@example.com",
  role: UserRole.USER,
  isActive: true,
};

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

function makeUuid(n: number): string {
  const hex = n.toString(16).padStart(12, "0");
  return `aaaaaaaa-aaaa-4aaa-8aaa-${hex}`;
}

function makeBulkText(targetTokens: number, prefix = "log-line"): string {
  // estimateTextTokens counts ~1 token per 4 ASCII chars.
  const charsNeeded = Math.max(4, targetTokens * 4);
  const unit = `${prefix} item=alpha status=200 payload=0123456789abcdef\n`;
  const repeats = Math.ceil(charsNeeded / unit.length);
  return unit.repeat(repeats).slice(0, charsNeeded);
}

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: SESSION_ID,
    createdBy: `user:${OWNER_USER.username}`,
    assignedToUserId: null,
    contextJson: null,
    ...overrides,
  } as AgentSession;
}

function makeStep(seq: number, overrides: Partial<AgentStep> = {}): AgentStep {
  return {
    id: makeUuid(seq),
    sessionId: SESSION_ID,
    seq,
    role: "tool",
    content: "",
    reasoning: null,
    toolCallsJson: null,
    toolCallId: `call_${seq}`,
    tokensIn: 0,
    tokensOut: 0,
    latencyMs: 0,
    provider: null,
    model: null,
    costMicroUsd: null,
    promptVersion: null,
    summary: null,
    clientMessageId: null,
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    ...overrides,
  } as AgentStep;
}

function makeToolCall(
  toolCallId: string,
  toolName: string,
  overrides: Partial<AgentToolCall> = {},
): AgentToolCall {
  return {
    id: makeUuid(900 + Number(toolCallId.replace(/\D/g, "") || 1)),
    sessionId: SESSION_ID,
    stepId: null,
    toolCallId,
    toolName,
    tier: "read",
    argsJson: null,
    resultJson: null,
    resultTruncated: false,
    status: "ok",
    errorMessage: null,
    approvalId: null,
    durationMs: 12,
    stateChangedAt: null,
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    ...overrides,
  } as AgentToolCall;
}

function createServiceHarness(opts: {
  servers?: McpClientServer[];
  session?: AgentSession | null;
  steps?: AgentStep[];
  toolCalls?: AgentToolCall[];
}) {
  const mcpServersRepo = {
    find: jest.fn(async (query?: { where?: Record<string, unknown> }) => {
      const all = opts.servers ?? [];
      const where = query?.where ?? {};
      return all.filter((row) => {
        if (where.enabled !== undefined && row.enabled !== where.enabled) {
          return false;
        }
        if (where.id !== undefined && row.id !== where.id) {
          return false;
        }
        if (
          where.trustReadOnlyAnnotations !== undefined &&
          row.trustReadOnlyAnnotations !== where.trustReadOnlyAnnotations
        ) {
          return false;
        }
        return true;
      });
    }),
  };

  const sessionsRepo = {
    findOne: jest.fn(async (query?: { where?: { id?: string } }) => {
      if (!opts.session) return null;
      if (query?.where?.id && query.where.id !== opts.session.id) return null;
      return opts.session;
    }),
    save: jest.fn(),
    update: jest.fn(),
    query: jest.fn(),
  };

  const stepsRepo = {
    find: jest.fn(async () => opts.steps ?? []),
    save: jest.fn(),
    update: jest.fn(),
  };

  const toolCallsRepo = {
    find: jest.fn(async () => opts.toolCalls ?? []),
    save: jest.fn(),
    update: jest.fn(),
  };

  const service = new ToolSearchMicrocompactService(
    mcpServersRepo as never,
    sessionsRepo as never,
    stepsRepo as never,
    toolCallsRepo as never,
  );
  const controller = new ToolSearchMicrocompactController(service);

  return {
    service,
    controller,
    mcpServersRepo,
    sessionsRepo,
    stepsRepo,
    toolCallsRepo,
  };
}

describe("BM25 Deferred MCP Tool Index (bm25-tool-index.util)", () => {
  it("tokenizes camelCase, acronyms, snake_case, hyphenated identifiers, and CJK bigrams", () => {
    const camel = tokenizeBm25Text("getExecutionLogs");
    expect(camel.unigrams).toEqual(["get", "execution", "logs"]);
    expect(camel.bigrams).toEqual(["get execution", "execution logs"]);

    const snake = tokenizeBm25Text("get_execution_logs");
    expect(snake.unigrams).toEqual(["get", "execution", "logs"]);
    expect(snake.bigrams).toEqual(["get execution", "execution logs"]);

    const kebab = tokenizeBm25Text("deploy-preview-env");
    expect(kebab.unigrams).toEqual(["deploy", "preview", "env"]);
    expect(kebab.bigrams).toEqual(["deploy preview", "preview env"]);

    const acronym = tokenizeBm25Text("parseHTTPServerURL");
    expect(acronym.unigrams).toEqual(["parse", "http", "server", "url"]);

    const cjk = tokenizeBm25Text("查询执行日志");
    expect(cjk.bigrams).toEqual(["查询", "询执", "执行", "行日", "日志"]);
  });

  it("ranks camelCase/snake_case matches accurately with 2x name weight and exact-name boost", () => {
    const catalog: IndexableToolInput[] = [
      {
        name: "describe_cluster",
        serverId: "ops",
        serverName: "cluster-admin",
        description:
          "Inspects node metrics and execution logs references in a cluster.",
        inputSchema: { type: "object", properties: {} },
      },
      {
        name: "get_execution_logs",
        serverId: "ops",
        serverName: "task-runtime",
        description: "Fetches stdout/stderr lines for a task execution.",
        inputSchema: {
          type: "object",
          properties: {
            executionId: { type: "string", description: "Target execution ID" },
          },
        },
      },
      {
        name: "listExecutionSummaries",
        serverId: "ops",
        serverName: "task-runtime",
        description: "Lists recent task runs.",
        inputSchema: { type: "object", properties: {} },
      },
    ];

    const index = new Bm25ToolIndex(catalog);

    // camelCase query matches snake_case tool name and ranks it #1 over description-only match.
    const crossCase = index.search("getExecutionLogs");
    expect(crossCase.totalIndexed).toBe(3);
    expect(crossCase.matches[0]?.name).toBe("get_execution_logs");
    expect(crossCase.matches[0]?.matchedTokens).toEqual(
      expect.arrayContaining(["get", "execution", "logs", "execution logs"]),
    );
    expect(crossCase.matches[0]!.score).toBeGreaterThan(
      crossCase.matches[1]!.score,
    );

    // Exact name match receives exact-name boost and suppresses typo suggestion.
    const exact = index.search("get_execution_logs");
    expect(exact.matches[0]?.name).toBe("get_execution_logs");
    expect(exact.nearestSuggestion).toBeNull();

    // CJK query matches Chinese descriptions cleanly without false-positive single-char noise.
    const cjkTools: IndexableToolInput[] = [
      {
        name: "query_audit",
        serverId: "audit",
        description: "查询执行日志与历史审计记录",
        inputSchema: {},
      },
      {
        name: "restart_worker",
        serverId: "ops",
        description: "重启运行中的工作进程",
        inputSchema: {},
      },
    ];
    const cjkResult = searchToolsBm25(cjkTools, "执行日志");
    expect(cjkResult.matches).toHaveLength(1);
    expect(cjkResult.matches[0]?.name).toBe("query_audit");
  });

  it("recursively indexes JSON Schema properties & descriptions up to bounded depth 5 and ignores depth 6+", () => {
    const deepSchema: Record<string, unknown> = {
      type: "object",
      properties: {
        level1: {
          type: "object",
          description: "Depth one filter",
          properties: {
            level2: {
              type: "object",
              properties: {
                level3: {
                  type: "object",
                  properties: {
                    level4: {
                      type: "object",
                      properties: {
                        canaryDepthFiveToken: {
                          type: "object",
                          description: "Visible at depth five",
                          properties: {
                            obscureLeafSixField: {
                              type: "string",
                              description: "Excluded beyond nesting cap",
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    };

    const extracted = extractJsonSchemaTextParts(deepSchema);
    expect(extracted).toContain("canaryDepthFiveToken");
    expect(extracted).toContain("Visible at depth five");
    expect(extracted).not.toContain("obscureLeafSixField");
    expect(extracted).not.toContain("Excluded beyond nesting cap");

    // Cyclic schema guard: should terminate cleanly without stack overflow.
    const cyclic: Record<string, unknown> = {
      type: "object",
      description: "Cyclic root node",
      properties: {},
    };
    (cyclic.properties as Record<string, unknown>).self = cyclic;
    expect(extractJsonSchemaTextParts(cyclic)).toContain("Cyclic root node");

    const catalog: IndexableToolInput[] = [
      {
        name: "generic_tool",
        serverId: "s1",
        description: "Generic wrapper",
        inputSchema: deepSchema,
      },
      {
        name: "other_tool",
        serverId: "s1",
        description: "Unrelated helper",
        inputSchema: {
          type: "object",
          properties: { name: { type: "string" } },
        },
      },
    ];

    const hitDepth5 = searchToolsBm25(catalog, "canaryDepthFiveToken");
    expect(hitDepth5.matches).toHaveLength(1);
    expect(hitDepth5.matches[0]?.name).toBe("generic_tool");

    const missDepth6 = searchToolsBm25(catalog, "obscureLeafSixField");
    expect(missDepth6.matches).toHaveLength(0);
  });

  it("computes bounded Levenshtein nearestName typo suggestions", () => {
    expect(
      boundedLevenshtein("get_exection_logs", "get_execution_logs", 4),
    ).toBe(1);
    expect(boundedLevenshtein("abcdef", "zzzzzz", 2)).toBeNull();

    const names = [
      "get_execution_logs",
      "read_file",
      "kb_search",
      "list_tasks",
    ];
    expect(findNearestToolName("get_exection_logs", names)).toBe(
      "get_execution_logs",
    );
    expect(findNearestToolName("raed_file", names)).toBe("read_file");
    expect(findNearestToolName("read_file", names)).toBeNull();
    expect(findNearestToolName("completely_unrelated_xyz", names)).toBeNull();

    const catalog: IndexableToolInput[] = names.map((name) => ({
      name,
      serverId: "builtin",
      description: `Tool ${name}`,
      inputSchema: {},
    }));
    const typoSearch = searchToolsBm25(catalog, "get_exection_logs");
    expect(typoSearch.nearestSuggestion).toBe("get_execution_logs");
  });
});

describe("Stage-1 Lossless Microcompact Engine (lossless-microcompact.util)", () => {
  it("classifies read-only vs mutating tools fail-closed", () => {
    expect(isReadOnlyMicrocompactTool("get_execution_logs")).toBe(true);
    expect(isReadOnlyMicrocompactTool("read_file")).toBe(true);
    expect(isReadOnlyMicrocompactTool("grep")).toBe(true);
    expect(isReadOnlyMicrocompactTool("kb_search")).toBe(true);
    expect(isReadOnlyMicrocompactTool("read_attachment")).toBe(true);
    expect(isReadOnlyMicrocompactTool("read_spill")).toBe(true);
    expect(isReadOnlyMicrocompactTool("list_executions")).toBe(true);
    expect(isReadOnlyMicrocompactTool("get_project_summary")).toBe(true);
    expect(isReadOnlyMicrocompactTool("mcp_github_list_issues")).toBe(true);
    expect(isReadOnlyMicrocompactTool("mcp__docs__read_page")).toBe(true);
    expect(
      isReadOnlyMicrocompactTool("mcp_custom_probe", { readOnlyHint: true }),
    ).toBe(true);

    // Mutating / unknown / explicit write overrides must fail-closed.
    expect(isReadOnlyMicrocompactTool("write_file")).toBe(false);
    expect(isReadOnlyMicrocompactTool("trigger_task")).toBe(false);
    expect(isReadOnlyMicrocompactTool("mcp_github_create_issue")).toBe(false);
    expect(isReadOnlyMicrocompactTool("mcp_db_delete_row")).toBe(false);
    expect(isReadOnlyMicrocompactTool("mcp_opaque_action")).toBe(false);
    expect(isReadOnlyMicrocompactTool("read_file", { toolTier: "write" })).toBe(
      false,
    );
    expect(
      isReadOnlyMicrocompactTool("mcp_github_list_issues", {
        readOnlyHint: false,
      }),
    ).toBe(false);
  });

  it("detects error outputs across status, errorMessage, JSON envelopes, and AutoCodeFlow prefixes", () => {
    expect(
      isToolErrorOutput({
        id: makeUuid(1),
        seq: 1,
        role: "tool",
        content: "ok",
        isError: true,
      }),
    ).toBe(true);

    expect(
      isToolErrorOutput(
        { id: makeUuid(2), seq: 2, role: "tool", content: "some body" },
        { toolName: "read_file", status: "error", errorMessage: "ENOENT" },
      ),
    ).toBe(true);

    expect(
      isToolErrorOutput({
        id: makeUuid(3),
        seq: 3,
        role: "tool",
        content: JSON.stringify({ ok: false, error: "permission denied" }),
      }),
    ).toBe(true);

    expect(
      isToolErrorOutput({
        id: makeUuid(4),
        seq: 4,
        role: "tool",
        content: "【调用未成功】状态 timeout：远端超时",
      }),
    ).toBe(true);

    // Normal application log containing "ERROR" mid-body is NOT a tool execution error.
    expect(
      isToolErrorOutput({
        id: makeUuid(5),
        seq: 5,
        role: "tool",
        content: "2026-12-01 INFO startup\n2026-12-01 ERROR retrying upstream",
      }),
    ).toBe(false);
  });

  it("clears stale bulky read-only outputs while preserving recent window, errors, pinned steps, and write outputs", () => {
    const pinnedStepId = makeUuid(12);
    const steps: MicrocompactStepInput[] = [
      // Stale #1: bulky read-only (eligible -> cleared)
      {
        id: makeUuid(10),
        seq: 1,
        role: "tool",
        toolCallId: "c1",
        toolName: "get_execution_logs",
        content: makeBulkText(400, "exec-log"),
      },
      // Stale #2: error output on read-only tool (MUST be preserved)
      {
        id: makeUuid(11),
        seq: 2,
        role: "tool",
        toolCallId: "c2",
        toolName: "read_file",
        toolStatus: "error",
        content: `Error: ENOENT reading /etc/secret\n${makeBulkText(300, "stack")}`,
      },
      // Stale #3: pinned read-only step (MUST be preserved)
      {
        id: pinnedStepId,
        seq: 3,
        role: "tool",
        toolCallId: "c3",
        toolName: "kb_search",
        content: makeBulkText(350, "pinned-kb"),
      },
      // Stale #4: mutating tool (not read-only -> untouched)
      {
        id: makeUuid(13),
        seq: 4,
        role: "tool",
        toolCallId: "c4",
        toolName: "mcp_github_create_issue",
        content: makeBulkText(320, "issue-created"),
      },
      // Stale #5: bulky read-only MCP tool (eligible -> cleared)
      {
        id: makeUuid(14),
        seq: 5,
        role: "tool",
        toolCallId: "c5",
        toolName: "mcp_github_list_issues",
        content: makeBulkText(320, "gh-issues"),
      },
      // Latest 5 tool results (seq 6..10) -> recent window preserved untouched
      ...Array.from({ length: 5 }, (_, idx) => ({
        id: makeUuid(20 + idx),
        seq: 6 + idx,
        role: "tool",
        toolCallId: `c_recent_${idx}`,
        toolName: "read_file",
        content: makeBulkText(300, `recent-${idx}`),
      })),
    ];

    const result = runLosslessMicrocompact(steps, {
      pinnedStepIds: [pinnedStepId.toUpperCase()],
    });

    expect(result.totalSteps).toBe(10);
    expect(result.eligibleCount).toBe(2);
    expect(result.clearedCount).toBe(2);
    expect(result.preservedErrorCount).toBe(1);
    expect(result.preservedPinnedCount).toBe(1);
    expect(result.meetsThreshold).toBe(true);
    expect(result.estimatedSavedTokens).toBeGreaterThanOrEqual(256);
    expect(result.estimatedTokensBefore - result.estimatedTokensAfter).toBe(
      result.estimatedSavedTokens,
    );
    expect(result.tombstones.map((t) => t.stepId)).toEqual([
      makeUuid(10),
      makeUuid(14),
    ]);
    expect(result.tombstones[0]!.tombstone).toBe(
      formatMicrocompactTombstone(result.tombstones[0]!.originalTokens),
    );
    expect(result.tombstones[0]!.tombstone).toMatch(
      /^\[Old read-only tool output cleared \(~\d+ tokens\); re-invoke if needed\]$/,
    );

    // Verify transformed steps replaced ONLY the two eligible stale steps.
    const byId = new Map(result.steps.map((s) => [s.id, s]));
    expect(byId.get(makeUuid(10))?.content).toBe(
      result.tombstones[0]!.tombstone,
    );
    expect(byId.get(makeUuid(14))?.content).toBe(
      result.tombstones[1]!.tombstone,
    );
    expect(byId.get(makeUuid(11))?.content).toContain("Error: ENOENT");
    expect(byId.get(pinnedStepId)?.content).toContain("pinned-kb");
    expect(byId.get(makeUuid(13))?.content).toContain("issue-created");
    expect(byId.get(makeUuid(20))?.content).toContain("recent-0");

    // Idempotent second pass over compacted steps does not clear again.
    const secondPass = runLosslessMicrocompact(result.steps, {
      pinnedStepIds: [pinnedStepId],
    });
    expect(secondPass.clearedCount).toBe(0);
    expect(secondPass.meetsThreshold).toBe(false);
  });

  it("enforces the 256-token minTokenSavings floor and leaves bodies untouched below threshold", () => {
    const steps: MicrocompactStepInput[] = [
      // Stale read-only output (~100 tokens -> saves ~85 tokens, well under 256 floor)
      {
        id: makeUuid(30),
        seq: 1,
        role: "tool",
        toolCallId: "small_1",
        toolName: "read_file",
        content: makeBulkText(100, "small-file"),
      },
      // 5 recent tool results
      ...Array.from({ length: 5 }, (_, idx) => ({
        id: makeUuid(40 + idx),
        seq: 2 + idx,
        role: "tool",
        toolCallId: `recent_${idx}`,
        toolName: "grep",
        content: makeBulkText(80, `grep-${idx}`),
      })),
    ];

    const belowFloor = runLosslessMicrocompact(steps);
    expect(belowFloor.eligibleCount).toBe(1);
    expect(belowFloor.meetsThreshold).toBe(false);
    expect(belowFloor.clearedCount).toBe(0);
    expect(belowFloor.tombstones).toEqual([]);
    expect(belowFloor.estimatedSavedTokens).toBe(0);
    expect(belowFloor.estimatedTokensAfter).toBe(
      belowFloor.estimatedTokensBefore,
    );
    expect(belowFloor.steps[0]?.content).toContain("small-file");

    // Lowering minTokenSavings allows clearing the same eligible step.
    const lowered = runLosslessMicrocompact(steps, { minTokenSavings: 50 });
    expect(lowered.meetsThreshold).toBe(true);
    expect(lowered.clearedCount).toBe(1);
    expect(lowered.tombstones).toHaveLength(1);
  });

  it("resolves tool names from assistant toolCallsJson and AgentToolCall records", () => {
    const steps: MicrocompactStepInput[] = [
      {
        id: makeUuid(50),
        seq: 1,
        role: "assistant",
        toolCallsJson: [
          { id: "tc_alpha", function: { name: "read_spill", arguments: "{}" } },
          {
            id: "tc_beta",
            function: { name: "read_attachment", arguments: "{}" },
          },
        ],
      },
      {
        id: makeUuid(51),
        seq: 2,
        role: "tool",
        toolCallId: "tc_alpha",
        content: makeBulkText(320, "spill-body"),
      },
      {
        id: makeUuid(52),
        seq: 3,
        role: "tool",
        toolCallId: "tc_beta",
        content: makeBulkText(320, "attach-body"),
      },
    ];
    const toolCalls: MicrocompactToolCallRef[] = [
      {
        toolCallId: "tc_beta",
        toolName: "read_attachment",
        tier: "read",
        status: "error",
      },
    ];

    const res = runLosslessMicrocompact(steps, {
      keepRecentToolResults: 0,
      toolCalls,
    });
    expect(res.clearedCount).toBe(1);
    expect(res.preservedErrorCount).toBe(1);
    expect(res.tombstones[0]?.toolName).toBe("read_spill");
  });
});

describe("ToolSearchMicrocompactService & Controller", () => {
  it("searches live enabled MCP cached tools and supports serverId filtering and inline catalogs", async () => {
    const servers = [
      {
        id: SERVER_ID_OPS,
        name: "ops-observability",
        enabled: true,
        trustReadOnlyAnnotations: true,
        toolsCache: [
          {
            name: "get_execution_logs",
            description: "Read task stdout logs",
            inputSchema: {
              type: "object",
              properties: {
                tailLines: {
                  type: "number",
                  description: "Number of tail lines",
                },
              },
            },
            readOnlyHint: true,
          },
        ],
      },
      {
        id: SERVER_ID_GIT,
        name: "github-enterprise",
        enabled: true,
        trustReadOnlyAnnotations: false,
        toolsCache: [
          {
            name: "listPullRequests",
            description: "List open pull requests",
            inputSchema: {
              type: "object",
              properties: {
                branchName: {
                  type: "string",
                  description: "Target git branch",
                },
              },
            },
          },
        ],
      },
      {
        id: "44444444-4444-4444-8444-444444444444",
        name: "disabled-server",
        enabled: false,
        trustReadOnlyAnnotations: false,
        toolsCache: [
          {
            name: "disabled_tool",
            description: "Should never be indexed",
            inputSchema: {},
          },
        ],
      },
    ] as unknown as McpClientServer[];

    const { controller } = createServiceHarness({ servers });

    const liveRes = await controller.searchBm25({ query: "branchName" });
    expect(liveRes.totalIndexed).toBe(2);
    expect(liveRes.matches).toHaveLength(1);
    expect(liveRes.matches[0]?.name).toBe("listPullRequests");
    expect(liveRes.matches[0]?.serverId).toBe(SERVER_ID_GIT);

    const filteredRes = await controller.searchBm25({
      query: "tailLines",
      serverId: SERVER_ID_OPS,
    });
    expect(filteredRes.totalIndexed).toBe(1);
    expect(filteredRes.matches[0]?.name).toBe("get_execution_logs");

    // Non-UUID serverId against live DB returns empty safely without throwing.
    const invalidServerIdRes = await controller.searchBm25({
      query: "logs",
      serverId: "not-a-uuid",
    });
    expect(invalidServerIdRes.totalIndexed).toBe(0);
    expect(invalidServerIdRes.matches).toEqual([]);

    // Inline catalog overrides DB lookup and respects serverId + limit.
    const inlineRes = await controller.searchBm25({
      query: "read_file",
      serverId: "custom-fs",
      limit: 5,
      tools: [
        {
          name: "read_file",
          serverId: "custom-fs",
          description: "Read local workspace file",
          inputSchema: {
            type: "object",
            properties: { path: { type: "string" } },
          },
        },
        {
          name: "read_file",
          serverId: "other-fs",
          description: "Other server tool",
          inputSchema: {},
        },
      ],
    });
    expect(inlineRes.totalIndexed).toBe(1);
    expect(inlineRes.matches[0]?.serverId).toBe("custom-fs");
  });

  it("enforces session read ownership (404 for missing, null viewer, or non-owner; allows owner, assignee, admin)", async () => {
    const pinnedStepId = makeUuid(2);
    const steps: AgentStep[] = [
      makeStep(1, {
        role: "tool",
        toolCallId: "c1",
        content: makeBulkText(400, "stale-log"),
      }),
      makeStep(2, {
        id: pinnedStepId,
        role: "tool",
        toolCallId: "c2",
        content: makeBulkText(400, "pinned-log"),
      }),
      makeStep(3, {
        role: "tool",
        toolCallId: "c3",
        content: makeBulkText(400, "err-log"),
      }),
      ...Array.from({ length: 5 }, (_, idx) =>
        makeStep(4 + idx, {
          role: "tool",
          toolCallId: `c_recent_${idx}`,
          content: makeBulkText(120, `recent-${idx}`),
        }),
      ),
    ];

    const toolCalls: AgentToolCall[] = [
      makeToolCall("c1", "get_execution_logs", { status: "ok" }),
      makeToolCall("c2", "read_file", { status: "ok" }),
      makeToolCall("c3", "grep", {
        status: "error",
        errorMessage: "rg failed",
      }),
      ...Array.from({ length: 5 }, (_, idx) =>
        makeToolCall(`c_recent_${idx}`, "read_file", { status: "ok" }),
      ),
    ];

    const session = makeSession({
      createdBy: `user:${OWNER_USER.username}`,
      assignedToUserId: ASSIGNEE_USER.id,
      contextJson: { compactionPinnedStepIds: [pinnedStepId] },
    });

    const { controller, sessionsRepo, stepsRepo, toolCallsRepo } =
      createServiceHarness({
        session,
        steps,
        toolCalls,
      });

    // Other non-owner user -> 404 AGENT_SESSION_NOT_FOUND
    await expect(
      controller.microcompactPreview(SESSION_ID, {}, OTHER_USER),
    ).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
      status: 404,
    });

    // Missing / null user -> 404 AGENT_SESSION_NOT_FOUND (never treated as internal call)
    await expect(
      controller.microcompactPreview(SESSION_ID, {}, null),
    ).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
      status: 404,
    });
    await expect(
      controller.microcompactPreview(SESSION_ID, {}, undefined),
    ).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
      status: 404,
    });

    // Missing session -> 404 AGENT_SESSION_NOT_FOUND
    const missingHarness = createServiceHarness({ session: null });
    await expect(
      missingHarness.controller.microcompactPreview(SESSION_ID, {}, ADMIN_USER),
    ).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
      status: 404,
    });

    // Owner succeeds with dry-run preview honoring contextJson pins + toolCall error status.
    const ownerPreview = await controller.microcompactPreview(
      SESSION_ID,
      {},
      OWNER_USER,
    );
    expect(ownerPreview.sessionId).toBe(SESSION_ID);
    expect(ownerPreview.totalSteps).toBe(8);
    expect(ownerPreview.eligibleCount).toBe(1);
    expect(ownerPreview.clearedCount).toBe(1);
    expect(ownerPreview.preservedPinnedCount).toBe(1);
    expect(ownerPreview.preservedErrorCount).toBe(1);
    expect(ownerPreview.meetsThreshold).toBe(true);
    expect(ownerPreview.estimatedSavedTokens).toBeGreaterThanOrEqual(256);
    expect(ownerPreview.tombstones).toHaveLength(1);
    expect(ownerPreview.tombstones[0]?.stepId).toBe(makeUuid(1));

    // Handover assignee (read mode) and ADMIN also succeed.
    const assigneePreview = await controller.microcompactPreview(
      SESSION_ID,
      {},
      ASSIGNEE_USER,
    );
    expect(assigneePreview.clearedCount).toBe(1);

    const adminPreview = await controller.microcompactPreview(
      SESSION_ID,
      {},
      ADMIN_USER,
    );
    expect(adminPreview.clearedCount).toBe(1);

    // Strictly dry-run: zero repository write mutations.
    expect(sessionsRepo.save).not.toHaveBeenCalled();
    expect(sessionsRepo.update).not.toHaveBeenCalled();
    expect(sessionsRepo.query).not.toHaveBeenCalled();
    expect(stepsRepo.save).not.toHaveBeenCalled();
    expect(stepsRepo.update).not.toHaveBeenCalled();
    expect(toolCallsRepo.save).not.toHaveBeenCalled();
    expect(toolCallsRepo.update).not.toHaveBeenCalled();
  });

  it("clears stale mcp_* outputs only when trusted readOnlyHint or read-only verb applies", async () => {
    const servers = [
      {
        id: SERVER_ID_OPS,
        name: "ops",
        enabled: true,
        trustReadOnlyAnnotations: true,
        toolsCache: [
          {
            name: "custom_probe",
            description: "Read-only probe",
            inputSchema: {},
            readOnlyHint: true,
          },
        ],
      },
      {
        id: SERVER_ID_GIT,
        name: "untrusted",
        enabled: true,
        trustReadOnlyAnnotations: false,
        toolsCache: [
          {
            name: "opaque_op",
            description: "Untrusted annotation",
            inputSchema: {},
            readOnlyHint: true,
          },
        ],
      },
    ] as unknown as McpClientServer[];

    const steps: AgentStep[] = [
      makeStep(1, {
        role: "tool",
        toolCallId: "m1",
        content: makeBulkText(320, "trusted-probe"),
      }),
      makeStep(2, {
        role: "tool",
        toolCallId: "m2",
        content: makeBulkText(320, "untrusted-opaque"),
      }),
    ];
    const toolCalls: AgentToolCall[] = [
      makeToolCall("m1", "mcp_ops_custom_probe", {
        tier: undefined as never,
        status: "ok",
      }),
      makeToolCall("m2", "mcp_untrusted_opaque_op", {
        tier: undefined as never,
        status: "ok",
      }),
    ];

    const { controller } = createServiceHarness({
      servers,
      session: makeSession(),
      steps,
      toolCalls,
    });

    const preview = await controller.microcompactPreview(
      SESSION_ID,
      { keepRecentToolResults: 0 },
      OWNER_USER,
    );
    expect(preview.clearedCount).toBe(1);
    expect(preview.tombstones[0]?.toolName).toBe("mcp_ops_custom_probe");
  });

  it("declares JwtAuthGuard + Roles(ADMIN, USER) and NO WriteGuard on controller/routes", () => {
    const classGuards = Reflect.getMetadata(
      "__guards__",
      ToolSearchMicrocompactController,
    );
    expect(classGuards).toEqual([JwtAuthGuard]);

    const classRoles = Reflect.getMetadata(
      ROLES_KEY,
      ToolSearchMicrocompactController,
    );
    expect(classRoles).toEqual([UserRole.ADMIN, UserRole.USER]);

    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, ToolSearchMicrocompactController),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(
        WRITE_GUARD_KEY,
        ToolSearchMicrocompactController.prototype.searchBm25,
      ),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(
        WRITE_GUARD_KEY,
        ToolSearchMicrocompactController.prototype.microcompactPreview,
      ),
    ).toBeUndefined();
  });
});
