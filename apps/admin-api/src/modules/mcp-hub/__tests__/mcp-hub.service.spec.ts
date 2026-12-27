// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1460 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  BadRequestException,
  ConflictException,
  HttpStatus,
  NotFoundException,
} from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import type { Response } from "express";
import {
  getMetadataArgsStorage,
  type QueryRunner,
  type Repository,
} from "typeorm";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type {
  ApiKeyUser,
  AuthUser,
} from "../../../common/interfaces/auth-user.interface";
import { AddMcpHubProfiles1790000000443 } from "../../../migrations/1790000000443-AddMcpHubProfiles";
import type { AgentKillSwitchService } from "../../agent/kill-switch/agent-kill-switch.service";
import type { AuditLogPayload, AuditService } from "../../audit/audit.service";
import type {
  McpCachedTool,
  McpClientServer,
} from "../../mcp-client/entities/mcp-client-server.entity";
import type { McpClientService } from "../../mcp-client/mcp-client.service";
import { UserRole } from "../../users/entities/user.entity";
import { McpHubProfile } from "../entities/mcp-hub-profile.entity";
import { McpHubController } from "../mcp-hub.controller";
import {
  MCP_HUB_AUDIT_ACTIONS,
  MCP_HUB_AUDIT_RESOURCE,
  McpHubService,
} from "../mcp-hub.service";
import {
  buildHubClientConfigSnippet,
  classifyToolReadOnly,
  JSONRPC_ERROR_CODES,
  matchToolGlob,
  MCP_HUB_META_TOOL_CALL,
  MCP_HUB_META_TOOL_SEARCH,
  MCP_HUB_TOKEN_PLACEHOLDER,
  projectHubTools,
} from "../mcp-hub.util";

const ADMIN_USER: AuthUser = {
  id: 7,
  username: "hub-admin",
  email: "admin@acf.local",
  role: UserRole.ADMIN,
  isActive: true,
};

const REGULAR_USER: AuthUser = {
  id: 42,
  username: "hub-user",
  email: "user@acf.local",
  role: UserRole.USER,
  isActive: true,
};

const SERVER_GITHUB_ID = "11111111-1111-4111-8111-111111111111";
const SERVER_JIRA_ID = "22222222-2222-4222-8222-222222222222";
const SERVER_DISABLED_ID = "33333333-3333-4333-8333-333333333333";
const PROJECT_A_ID = "00000000-0000-0000-0000-000000000001";
const PROJECT_B_ID = "00000000-0000-0000-0000-000000000002";

const READONLY_API_KEY_USER: ApiKeyUser = {
  type: "apiKey",
  userId: 42,
  keyPrefix: "acf_ro12",
  apiKeyId: 101,
  scope: "readonly",
};

const TRIGGER_API_KEY_USER: ApiKeyUser = {
  type: "apiKey",
  userId: 42,
  keyPrefix: "acf_tr34",
  apiKeyId: 102,
  scope: "trigger",
};

const MANAGE_API_KEY_USER: ApiKeyUser = {
  type: "apiKey",
  userId: 42,
  keyPrefix: "acf_mg56",
  apiKeyId: 103,
  scope: "manage",
};

function makeUuid(seq: number): string {
  const hex = seq.toString(16).padStart(12, "0");
  return `aaaaaaaa-aaaa-4aaa-8aaa-${hex}`;
}

function makeServer(
  overrides: Partial<McpClientServer> & {
    id: string;
    name: string;
    toolsCache?: McpCachedTool[];
  },
): McpClientServer {
  const now = new Date("2026-12-01T00:00:00.000Z");
  return {
    id: overrides.id,
    name: overrides.name,
    url: overrides.url ?? "https://user:secretpass@internal-mcp.local/mcp",
    enabled: overrides.enabled ?? true,
    allowPrivateNetwork: overrides.allowPrivateNetwork ?? false,
    status: overrides.status ?? "connected",
    lastError: null,
    lastConnectedAt: now,
    toolCount: (overrides.toolsCache ?? []).length,
    toolsHash: "abc123",
    toolsCache: overrides.toolsCache ?? [],
    credentialId:
      overrides.credentialId ?? "99999999-9999-4999-8999-999999999999",
    trustReadOnlyAnnotations: overrides.trustReadOnlyAnnotations ?? false,
    lastProbeAt: null,
    lastProbeLatencyMs: null,
    lastDriftSummary: null,
    authRequired: false,
    oauthConfigJson: { clientId: "internal-oauth-client" },
    createdBy: 7,
    createdAt: now,
    updatedAt: now,
  };
}

function defaultServers(): McpClientServer[] {
  return [
    makeServer({
      id: SERVER_GITHUB_ID,
      name: "GitHub Prod",
      enabled: true,
      toolsCache: [
        {
          name: "list_issues",
          description: "List repository issues with optional label filters",
          inputSchema: {
            type: "object",
            properties: {
              repo: { type: "string", description: "Repository slug" },
            },
          },
          readOnlyHint: true,
        },
        {
          name: "getPullRequest",
          description: "Fetch pull request details and diff stats",
          inputSchema: {
            type: "object",
            properties: { prNumber: { type: "integer" } },
          },
        },
        {
          name: "delete_repo",
          description: "Permanently delete a GitHub repository",
          inputSchema: {
            type: "object",
            properties: { repo: { type: "string" } },
          },
          readOnlyHint: false,
        },
        {
          name: "create_issue",
          description: "Create a new issue in a repository",
          inputSchema: {
            type: "object",
            properties: { title: { type: "string" } },
          },
        },
      ],
    }),
    makeServer({
      id: SERVER_JIRA_ID,
      name: "Jira Cloud",
      enabled: true,
      toolsCache: [
        {
          name: "search_tickets",
          description: "Search Jira tickets by JQL query",
          inputSchema: {
            type: "object",
            properties: { jql: { type: "string" } },
          },
        },
        {
          name: "custom_analytics",
          description: "Compute read-only sprint velocity metrics",
          inputSchema: { type: "object", properties: {} },
          readOnlyHint: true,
        },
        {
          name: "mystery_action",
          description: "Opaque upstream command without hint",
          inputSchema: { type: "object", properties: {} },
        },
      ],
    }),
    makeServer({
      id: SERVER_DISABLED_ID,
      name: "Disabled Vault",
      enabled: false,
      toolsCache: [
        {
          name: "get_secret_bundle",
          description: "Should never appear while server is disabled",
          inputSchema: { type: "object", properties: {} },
          readOnlyHint: true,
        },
      ],
    }),
  ];
}

function matchesWhere(
  row: Record<string, unknown>,
  where?: Record<string, unknown>,
): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, expected]) => {
    if (expected === undefined) return true;
    return row[key] === expected;
  });
}

interface HarnessOptions {
  servers?: McpClientServer[];
  killSwitchAllowed?: boolean;
  killSwitchScope?: string;
  killSwitchReason?: string;
  callAgentToolImpl?: jest.Mock;
  projectMembers?: ReadonlyArray<{ projectId: string; userId: number }>;
  membershipQueryError?: Error;
  omitRepoManager?: boolean;
}

function createHarness(options: HarnessOptions = {}) {
  const profiles: McpHubProfile[] = [];
  const servers: McpClientServer[] = options.servers ?? defaultServers();
  const auditLogs: AuditLogPayload[] = [];
  const projectMembers = options.projectMembers ?? [];
  let seq = 1;

  const managerQuery = jest.fn(async (sql: string, params?: unknown[]) => {
    if (options.membershipQueryError) {
      throw options.membershipQueryError;
    }
    if (sql.includes('"project_members"')) {
      if (sql.includes("ANY($2::uuid[])")) {
        const userId = Number(params?.[0]);
        const projectIds = new Set(
          ((params?.[1] as string[]) ?? []).map((id) => id.toLowerCase()),
        );
        return projectMembers
          .filter(
            (m) =>
              m.userId === userId && projectIds.has(m.projectId.toLowerCase()),
          )
          .map((m) => ({ projectId: m.projectId }));
      }
      const projectId = String(params?.[0] ?? "").toLowerCase();
      const userId = Number(params?.[1]);
      const hit = projectMembers.some(
        (m) => m.projectId.toLowerCase() === projectId && m.userId === userId,
      );
      return hit ? [{ "?column?": 1 }] : [];
    }
    return [];
  });

  const profileRepo = {
    ...(options.omitRepoManager ? {} : { manager: { query: managerQuery } }),
    find: jest.fn(async (opts?: { where?: Record<string, unknown> }) => {
      return profiles
        .filter((p) =>
          matchesWhere(p as unknown as Record<string, unknown>, opts?.where),
        )
        .map((p) => ({ ...p }));
    }),
    findOne: jest.fn(async (opts?: { where?: Record<string, unknown> }) => {
      const hit = profiles.find((p) =>
        matchesWhere(p as unknown as Record<string, unknown>, opts?.where),
      );
      return hit ? { ...hit } : null;
    }),
    create: jest.fn((partial: Partial<McpHubProfile>) => {
      const now = new Date("2026-12-27T04:00:00.000Z");
      return Object.assign(new McpHubProfile(), {
        id: partial.id ?? makeUuid(seq++),
        slug: partial.slug ?? "",
        name: partial.name ?? "",
        description: partial.description ?? null,
        enabled: partial.enabled ?? true,
        allowedServerIds: partial.allowedServerIds ?? [],
        toolAllowGlobs: partial.toolAllowGlobs ?? ["*"],
        toolDenyGlobs: partial.toolDenyGlobs ?? [],
        readOnlyOnly: partial.readOnlyOnly ?? true,
        progressiveDiscoveryThreshold:
          partial.progressiveDiscoveryThreshold ?? 40,
        rpmLimit: partial.rpmLimit ?? 60,
        projectId: partial.projectId ?? null,
        createdBy: partial.createdBy ?? null,
        createdAt: partial.createdAt ?? now,
        updatedAt: partial.updatedAt ?? now,
      });
    }),
    save: jest.fn(async (entity: McpHubProfile) => {
      const idx = profiles.findIndex((p) => p.id === entity.id);
      const copy: McpHubProfile = {
        ...entity,
        updatedAt: new Date("2026-12-27T04:30:00.000Z"),
      };
      if (idx >= 0) {
        profiles[idx] = copy;
      } else {
        profiles.push(copy);
      }
      return { ...copy };
    }),
    delete: jest.fn(async (criteria: { id?: string }) => {
      const before = profiles.length;
      if (criteria.id) {
        const idx = profiles.findIndex((p) => p.id === criteria.id);
        if (idx >= 0) profiles.splice(idx, 1);
      }
      return { affected: before - profiles.length };
    }),
  } as unknown as Repository<McpHubProfile>;

  const serverRepo = {
    find: jest.fn(async (opts?: { where?: Record<string, unknown> }) => {
      return servers
        .filter((s) =>
          matchesWhere(s as unknown as Record<string, unknown>, opts?.where),
        )
        .map((s) => ({ ...s }));
    }),
  } as unknown as Repository<McpClientServer>;

  const callAgentTool =
    options.callAgentToolImpl ??
    jest.fn(
      async (
        _serverId: string,
        toolName: string,
        args: Record<string, unknown>,
      ) => ({
        content: JSON.stringify({ ok: true, toolName, args }),
        isError: false,
        truncated: false,
      }),
    );

  const mcpClientService = {
    callAgentTool,
  } as unknown as McpClientService;

  const checkRuntimeAllowed = jest.fn(async () =>
    options.killSwitchAllowed === false
      ? {
          allowed: false,
          scope: options.killSwitchScope ?? "global",
          reason: options.killSwitchReason ?? "Emergency freeze",
          pausedAt: "2026-12-27T04:10:00.000Z",
        }
      : { allowed: true },
  );

  const killSwitchService = {
    checkRuntimeAllowed,
  } as unknown as AgentKillSwitchService;

  const auditService = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      auditLogs.push(payload);
    }),
  } as unknown as AuditService;

  const service = new McpHubService(
    profileRepo,
    serverRepo,
    mcpClientService,
    killSwitchService,
    auditService,
    null,
  );
  const controller = new McpHubController(service);

  return {
    service,
    controller,
    profiles,
    servers,
    auditLogs,
    callAgentTool,
    checkRuntimeAllowed,
  };
}

describe("Wave 57 BE-1: Governed Virtual MCP Hub", () => {
  describe("Migration 443 & Entity Invariants", () => {
    it("executes symmetric up() and down() DDL with integer created_by and IF NOT EXISTS indexes", async () => {
      const upSqls: string[] = [];
      const downSqls: string[] = [];
      const migration = new AddMcpHubProfiles1790000000443();

      await migration.up({
        query: jest.fn(async (sql: string) => {
          upSqls.push(sql);
        }),
      } as unknown as QueryRunner);

      await migration.down({
        query: jest.fn(async (sql: string) => {
          downSqls.push(sql);
        }),
      } as unknown as QueryRunner);

      expect(migration.name).toBe("AddMcpHubProfiles1790000000443");
      const createTableSql = upSqls[0] ?? "";
      expect(createTableSql).toContain(
        'CREATE TABLE IF NOT EXISTS "mcp_hub_profiles"',
      );
      expect(createTableSql).toContain('"slug" varchar(80) NOT NULL');
      expect(createTableSql).toContain('"created_by" integer NULL');
      expect(createTableSql).not.toContain('"created_by" uuid');
      expect(createTableSql).toContain(
        `"allowed_server_ids" jsonb NOT NULL DEFAULT '[]'::jsonb`,
      );
      expect(createTableSql).toContain(
        `"tool_allow_globs" jsonb NOT NULL DEFAULT '["*"]'::jsonb`,
      );
      expect(createTableSql).toContain(
        `"tool_deny_globs" jsonb NOT NULL DEFAULT '[]'::jsonb`,
      );
      expect(createTableSql).toContain(
        '"read_only_only" boolean NOT NULL DEFAULT true',
      );
      expect(createTableSql).toContain(
        '"progressive_discovery_threshold" integer NOT NULL DEFAULT 40',
      );
      expect(createTableSql).toContain(
        '"rpm_limit" integer NOT NULL DEFAULT 60',
      );
      expect(createTableSql).toContain('"project_id" uuid NULL');

      const indexSqls = upSqls.slice(1);
      expect(indexSqls.length).toBe(3);
      for (const sql of indexSqls) {
        expect(sql).toContain("CREATE INDEX IF NOT EXISTS");
        expect(sql).not.toContain("CONCURRENTLY");
      }

      expect(downSqls.length).toBe(4);
      expect(downSqls[downSqls.length - 1]).toContain(
        'DROP TABLE IF EXISTS "mcp_hub_profiles"',
      );
    });

    it("declares ZERO @Index/@Unique on McpHubProfile entity and keeps createdBy as integer", () => {
      const storage = getMetadataArgsStorage();
      const entityIndices = storage.indices.filter(
        (idx) => idx.target === McpHubProfile,
      );
      const entityUniques = storage.uniques.filter(
        (u) => u.target === McpHubProfile,
      );
      expect(entityIndices).toEqual([]);
      expect(entityUniques).toEqual([]);

      const createdByCol = storage.columns.find(
        (c) => c.target === McpHubProfile && c.propertyName === "createdBy",
      );
      expect(createdByCol?.options.type).toBe("integer");
      expect(createdByCol?.options.nullable).toBe(true);
    });
  });

  describe("Controller Auth & Route Hygiene", () => {
    it("uses @UseGuards(JwtAuthGuard), explicit @Roles on CRUD/preview, and @WriteGuard(authenticated) without @Roles on handleRpc", () => {
      const classGuards = Reflect.getMetadata(
        GUARDS_METADATA,
        McpHubController,
      ) as unknown[];
      expect(classGuards).toContain(JwtAuthGuard);
      expect(Reflect.getMetadata(PATH_METADATA, McpHubController)).toBe(
        "mcp-hub",
      );
      expect(
        Reflect.getMetadata(WRITE_GUARD_KEY, McpHubController),
      ).toBeUndefined();

      const proto = McpHubController.prototype;
      const expectedRoles: Record<string, UserRole[]> = {
        listProfiles: [UserRole.ADMIN, UserRole.USER],
        createProfile: [UserRole.ADMIN],
        previewProfileTools: [UserRole.ADMIN, UserRole.USER],
        updateProfile: [UserRole.ADMIN],
        deleteProfile: [UserRole.ADMIN],
      };

      for (const [method, roles] of Object.entries(expectedRoles)) {
        const handler = proto[method as keyof McpHubController] as object;
        expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(roles);
        expect(Reflect.getMetadata(WRITE_GUARD_KEY, handler)).toBeUndefined();
      }

      // P1-2: handleRpc MUST NOT declare @Roles so acf_ API keys pass RolesGuard,
      // while declaring @WriteGuard(scope: "authenticated") for write-guard-coverage.
      expect(Reflect.getMetadata(ROLES_KEY, proto.handleRpc)).toBeUndefined();
      expect(Reflect.getMetadata(WRITE_GUARD_KEY, proto.handleRpc)).toEqual({
        resource: "mcp-hub-rpc",
        scope: "authenticated",
      });

      expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto.handleRpc)).toBe(
        HttpStatus.OK,
      );
    });

    it("writes raw JSON-RPC 2.0 with Cache-Control: no-store directly to Express Response", async () => {
      const { controller, service } = createHarness();
      await service.createProfile(
        {
          slug: "raw-rpc",
          name: "Raw RPC Profile",
          allowedServerIds: [SERVER_GITHUB_ID],
        },
        ADMIN_USER,
      );

      const headers: Record<string, string> = {};
      let statusCode = 0;
      let sentBody: unknown = null;
      const mockRes = {
        setHeader: jest.fn((k: string, v: string) => {
          headers[k] = v;
        }),
        status: jest.fn((code: number) => {
          statusCode = code;
          return mockRes;
        }),
        json: jest.fn((body: unknown) => {
          sentBody = body;
          return mockRes;
        }),
      } as unknown as Response;

      await controller.handleRpc(
        "raw-rpc",
        { jsonrpc: "2.0", id: 9, method: "initialize" },
        REGULAR_USER,
        undefined,
        mockRes,
      );

      expect(statusCode).toBe(HttpStatus.OK);
      expect(headers["Cache-Control"]).toBe("no-store");
      expect(sentBody).toMatchObject({
        jsonrpc: "2.0",
        id: 9,
        result: {
          serverInfo: { name: "acf-mcp-hub" },
        },
      });
    });
  });

  describe("Pure Tool Projection Engine & Glob Safety (mcp-hub.util)", () => {
    it("matches globs iteratively without ReDoS backtracking on pathological patterns", () => {
      expect(matchToolGlob("*", "github__list_issues")).toBe(true);
      expect(matchToolGlob("github__*", "github__list_issues")).toBe(true);
      expect(matchToolGlob("jira__*", "github__list_issues")).toBe(false);
      expect(matchToolGlob("*__get_?", "srv__get_a")).toBe(true);
      expect(matchToolGlob("*__get_?", "srv__get_ab")).toBe(false);

      const pathologicalPattern = "*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*b";
      const longInput = "a".repeat(500);
      const start = Date.now();
      const matched = matchToolGlob(pathologicalPattern, longInput);
      const elapsed = Date.now() - start;

      expect(matched).toBe(false);
      expect(elapsed).toBeLessThan(50);
    });

    it("classifies readOnly tools accurately (trustReadOnlyAnnotations gate + destructiveHint/mutating verb fail-closed)", () => {
      // Untrusted by default: readOnlyHint=true MUST NOT be trusted on non-read-verb tools
      expect(
        classifyToolReadOnly({ name: "custom_metric", readOnlyHint: true }),
      ).toEqual({
        readOnly: false,
        source: "none",
      });
      // Trusted server: readOnlyHint=true IS honored on non-mutating tools
      expect(
        classifyToolReadOnly({
          name: "custom_metric",
          readOnlyHint: true,
          trustReadOnlyAnnotations: true,
        }),
      ).toEqual({
        readOnly: true,
        source: "hint",
      });
      // Even when trusted, destructiveHint=true and MUTATING_VERBS ALWAYS fail-closed
      expect(
        classifyToolReadOnly({
          name: "list_issues",
          readOnlyHint: true,
          destructiveHint: true,
          trustReadOnlyAnnotations: true,
        }),
      ).toEqual({
        readOnly: false,
        source: "none",
      });
      expect(
        classifyToolReadOnly({
          name: "custom_metric",
          annotations: { readOnlyHint: true, destructiveHint: true },
          trustReadOnlyAnnotations: true,
        }),
      ).toEqual({
        readOnly: false,
        source: "none",
      });
      expect(
        classifyToolReadOnly({
          name: "delete_repo",
          readOnlyHint: true,
          trustReadOnlyAnnotations: true,
        }),
      ).toEqual({
        readOnly: false,
        source: "none",
      });
      expect(classifyToolReadOnly({ name: "list_issues" })).toEqual({
        readOnly: true,
        source: "verb",
      });
      expect(classifyToolReadOnly({ name: "getPullRequest" })).toEqual({
        readOnly: true,
        source: "verb",
      });
      expect(classifyToolReadOnly({ name: "get_and_delete" })).toEqual({
        readOnly: false,
        source: "none",
      });
      expect(
        classifyToolReadOnly({ name: "get_status", readOnlyHint: false }),
      ).toEqual({
        readOnly: false,
        source: "none",
      });
      expect(classifyToolReadOnly({ name: "mystery_action" })).toEqual({
        readOnly: false,
        source: "none",
      });
    });

    it("enforces server allowlist, deny-first globs, readOnlyOnly, and server slug collision safety", () => {
      const servers = [
        ...defaultServers(),
        makeServer({
          id: "44444444-4444-4444-8444-444444444444",
          name: "github-prod", // collides with "GitHub Prod" after slug normalization
          enabled: true,
          toolsCache: [
            {
              name: "list_issues",
              description: "Second github server list_issues",
              inputSchema: { type: "object", properties: {} },
              readOnlyHint: true,
            },
          ],
        }),
      ];

      const projection = projectHubTools(servers, {
        slug: "ops-readonly",
        allowedServerIds: [
          SERVER_GITHUB_ID,
          SERVER_JIRA_ID,
          SERVER_DISABLED_ID,
          "44444444-4444-4444-8444-444444444444",
        ],
        toolAllowGlobs: ["*"],
        toolDenyGlobs: ["*__getPullRequest", "custom_analytics"],
        readOnlyOnly: true,
        progressiveDiscoveryThreshold: 40,
      });

      expect(projection.stats.matchedEnabledServers).toBe(3); // disabled server excluded
      expect(projection.progressiveMode).toBe(false);

      const names = projection.tools.map((t) => t.namespacedName);
      // Collision disambiguated cleanly with 6-char hex ID suffix
      expect(names).toContain("github-prod-111111__list_issues");
      expect(names).toContain("github-prod-444444__list_issues");
      expect(names).toContain("jira-cloud__search_tickets");
      // Denied by toolDenyGlobs (deny-first)
      expect(names.some((n) => n.endsWith("__getPullRequest"))).toBe(false);
      expect(names.some((n) => n.endsWith("__custom_analytics"))).toBe(false);
      // Blocked by readOnlyOnly (mutating & unknown verbs)
      expect(names.some((n) => n.endsWith("__delete_repo"))).toBe(false);
      expect(names.some((n) => n.endsWith("__create_issue"))).toBe(false);
      expect(names.some((n) => n.endsWith("__mystery_action"))).toBe(false);
      // Disabled server excluded
      expect(names.some((n) => n.includes("get_secret_bundle"))).toBe(false);

      expect(projection.stats.filteredByDenyGlob).toBe(2);
      expect(projection.stats.filteredByReadOnly).toBe(3);
    });

    it("switches to progressive BM25 meta-tools when visible tools exceed threshold", () => {
      const manyTools: McpCachedTool[] = Array.from({ length: 5 }, (_, i) => ({
        name: `list_item_${i}`,
        description: `Read item ${i}`,
        inputSchema: { type: "object", properties: {} },
        readOnlyHint: true,
      }));
      const server = makeServer({
        id: SERVER_GITHUB_ID,
        name: "catalog",
        toolsCache: manyTools,
      });

      const direct = projectHubTools([server], {
        slug: "small",
        allowedServerIds: [SERVER_GITHUB_ID],
        toolAllowGlobs: ["*"],
        toolDenyGlobs: [],
        readOnlyOnly: true,
        progressiveDiscoveryThreshold: 5,
      });
      expect(direct.progressiveMode).toBe(false);
      expect(direct.exposedTools).toHaveLength(5);
      expect(direct.metaToolNames).toEqual([]);

      const progressive = projectHubTools([server], {
        slug: "large",
        allowedServerIds: [SERVER_GITHUB_ID],
        toolAllowGlobs: ["*"],
        toolDenyGlobs: [],
        readOnlyOnly: true,
        progressiveDiscoveryThreshold: 4,
      });
      expect(progressive.progressiveMode).toBe(true);
      expect(progressive.tools).toHaveLength(5);
      expect(progressive.exposedTools.map((t) => t.name)).toEqual([
        MCP_HUB_META_TOOL_SEARCH,
        MCP_HUB_META_TOOL_CALL,
      ]);
      expect(progressive.metaToolNames).toEqual([
        MCP_HUB_META_TOOL_SEARCH,
        MCP_HUB_META_TOOL_CALL,
      ]);
    });

    it("generates copyable Streamable-HTTP client config snippet with placeholder and strips URL credentials", () => {
      const snippet = buildHubClientConfigSnippet(
        "https://admin:supersecret@acf.example.com/api/",
        "readonly-ops",
      );

      expect(snippet.endpointUrl).toBe(
        "https://acf.example.com/api/mcp-hub/rpc/readonly-ops",
      );
      expect(snippet.json).toContain(MCP_HUB_TOKEN_PLACEHOLDER);
      expect(snippet.json).toContain('"transport": "streamable-http"');
      expect(snippet.json).not.toContain("supersecret");
      expect(snippet.json).not.toContain("admin:");
    });
  });

  describe("Profile CRUD, Audit & Preview (McpHubService)", () => {
    it("supports create, list, update, preview (with BM25 ?q=), and delete with audit trail", async () => {
      const { service, auditLogs } = createHarness();

      const created = await service.createProfile(
        {
          slug: "Ops-Readonly",
          name: "Ops Readonly Hub",
          description: "Read-only triage tools",
          allowedServerIds: [SERVER_GITHUB_ID, SERVER_JIRA_ID],
          projectId: PROJECT_A_ID,
        },
        ADMIN_USER,
        "https://hub.acf.local",
        "10.0.0.1",
      );

      expect(created.slug).toBe("ops-readonly");
      expect(created.createdBy).toBe(ADMIN_USER.id);
      expect(created.readOnlyOnly).toBe(true);
      expect(created.progressiveDiscoveryThreshold).toBe(40);
      expect(created.rpmLimit).toBe(60);
      // Jira Cloud has trustReadOnlyAnnotations=false by default, so custom_analytics is NOT trusted:
      // 3 read-only verb tools: list_issues, getPullRequest, search_tickets
      expect(created.projectedToolCount).toBe(3);
      expect(created.endpointUrl).toBe(
        "https://hub.acf.local/api/mcp-hub/rpc/ops-readonly",
      );
      // Credential isolation: no downstream URL or credentialId leaked
      expect(JSON.stringify(created)).not.toContain("internal-mcp.local");
      expect(JSON.stringify(created)).not.toContain("secretpass");

      await expect(
        service.createProfile(
          { slug: "ops-readonly", name: "Duplicate" },
          ADMIN_USER,
        ),
      ).rejects.toThrow(ConflictException);

      await expect(
        service.createProfile(
          { slug: "INVALID SLUG!!", name: "Bad Slug" },
          ADMIN_USER,
        ),
      ).rejects.toThrow(BadRequestException);

      const list = await service.listProfiles(
        { enabled: true, projectId: PROJECT_A_ID },
        "https://hub.acf.local",
        ADMIN_USER,
      );
      expect(list.total).toBe(1);
      expect(list.items[0]?.projectedToolCount).toBe(3);

      const preview = await service.previewProfileTools(
        "ops-readonly",
        { q: "jira tickets" },
        "https://hub.acf.local",
        ADMIN_USER,
      );
      expect(preview.projectedToolCount).toBe(3);
      expect(preview.progressiveMode).toBe(false);
      expect(preview.clientConfigSnippet).toContain(MCP_HUB_TOKEN_PLACEHOLDER);
      expect(preview.searchPreview?.matches[0]?.name).toBe(
        "jira-cloud__search_tickets",
      );
      expect(JSON.stringify(preview)).not.toContain("internal-mcp.local");
      expect(JSON.stringify(preview)).not.toContain("secretpass");

      const updated = await service.updateProfile(
        created.id,
        {
          readOnlyOnly: false,
          toolDenyGlobs: ["*__delete_*"],
          progressiveDiscoveryThreshold: 2,
        },
        ADMIN_USER,
      );
      expect(updated.readOnlyOnly).toBe(false);
      expect(updated.progressiveMode).toBe(true);
      expect(updated.exposedToolCount).toBe(2);

      const deleted = await service.deleteProfile(created.id, ADMIN_USER);
      expect(deleted).toEqual({
        deleted: true,
        id: created.id,
        slug: "ops-readonly",
      });

      await expect(service.previewProfileTools("ops-readonly")).rejects.toThrow(
        NotFoundException,
      );

      expect(auditLogs.map((a) => a.action)).toEqual([
        MCP_HUB_AUDIT_ACTIONS.profileCreate,
        MCP_HUB_AUDIT_ACTIONS.profileUpdate,
        MCP_HUB_AUDIT_ACTIONS.profileDelete,
      ]);
      expect(
        auditLogs.every((a) => a.resource === MCP_HUB_AUDIT_RESOURCE),
      ).toBe(true);
    });
  });

  describe("Streamable-HTTP JSON-RPC 2.0 Gateway Enforcement", () => {
    it("handles initialize, tools/list, direct tools/call, and progressive BM25 search + call_hub_tool", async () => {
      const { service, callAgentTool, auditLogs } = createHarness();
      await service.createProfile(
        {
          slug: "progressive-hub",
          name: "Progressive Hub",
          allowedServerIds: [SERVER_GITHUB_ID, SERVER_JIRA_ID],
          readOnlyOnly: true,
          progressiveDiscoveryThreshold: 2, // 4 visible > 2 => progressive mode
        },
        ADMIN_USER,
      );

      // 1. initialize
      const initRes = await service.handleRpc(
        "progressive-hub",
        {
          jsonrpc: "2.0",
          id: "init-1",
          method: "initialize",
          params: { protocolVersion: "2025-03-26" },
        },
        REGULAR_USER,
      );
      expect("result" in initRes).toBe(true);
      if ("result" in initRes) {
        expect(initRes.result.protocolVersion).toBe("2025-03-26");
      }

      // 2. tools/list returns ONLY the 2 meta-tools in progressive mode
      const listRes = await service.handleRpc(
        "progressive-hub",
        { jsonrpc: "2.0", id: "list-1", method: "tools/list" },
        REGULAR_USER,
      );
      expect("result" in listRes).toBe(true);
      if ("result" in listRes) {
        const tools = listRes.result.tools as Array<{ name: string }>;
        expect(tools.map((t) => t.name)).toEqual([
          MCP_HUB_META_TOOL_SEARCH,
          MCP_HUB_META_TOOL_CALL,
        ]);
      }

      // 3. tools/call search_hub_tools backed by Okapi BM25
      const searchRes = await service.handleRpc(
        "progressive-hub",
        {
          jsonrpc: "2.0",
          id: "search-1",
          method: "tools/call",
          params: {
            name: MCP_HUB_META_TOOL_SEARCH,
            arguments: { query: "pull request diff", limit: 3 },
          },
        },
        REGULAR_USER,
      );
      expect("result" in searchRes).toBe(true);
      if ("result" in searchRes) {
        const content = searchRes.result.content as Array<{ text: string }>;
        const parsed = JSON.parse(content[0].text) as {
          matches: Array<{ name: string }>;
        };
        expect(parsed.matches[0]?.name).toBe("github-prod__getPullRequest");
        // Write tools must never appear in BM25 results when readOnlyOnly is true
        expect(parsed.matches.some((m) => m.name.includes("delete_repo"))).toBe(
          false,
        );
      }

      // 4. tools/call call_hub_tool delegates to McpClientService with user subject
      const callRes = await service.handleRpc(
        "progressive-hub",
        {
          jsonrpc: "2.0",
          id: "call-1",
          method: "tools/call",
          params: {
            name: MCP_HUB_META_TOOL_CALL,
            arguments: {
              name: "github-prod__list_issues",
              arguments: { repo: "acf/core" },
            },
          },
        },
        REGULAR_USER,
      );
      expect("result" in callRes).toBe(true);
      expect(callAgentTool).toHaveBeenCalledWith(
        SERVER_GITHUB_ID,
        "list_issues",
        { repo: "acf/core" },
        { subjectKind: "user", subjectId: "42" },
      );

      // 5. Rejects recursive meta-tool invocation
      const recurseRes = await service.handleRpc(
        "progressive-hub",
        {
          jsonrpc: "2.0",
          id: "call-recurse",
          method: "tools/call",
          params: {
            name: MCP_HUB_META_TOOL_CALL,
            arguments: { name: MCP_HUB_META_TOOL_CALL },
          },
        },
        REGULAR_USER,
      );
      expect("error" in recurseRes).toBe(true);
      if ("error" in recurseRes) {
        expect(recurseRes.error.code).toBe(JSONRPC_ERROR_CODES.INVALID_PARAMS);
      }

      // 6. Rejects write tools (readOnlyOnly) with -32030 and NEVER calls downstream
      const blockedWriteRes = await service.handleRpc(
        "progressive-hub",
        {
          jsonrpc: "2.0",
          id: "call-write",
          method: "tools/call",
          params: {
            name: "github-prod__delete_repo",
            arguments: { repo: "acf/core" },
          },
        },
        REGULAR_USER,
      );
      expect("error" in blockedWriteRes).toBe(true);
      if ("error" in blockedWriteRes) {
        expect(blockedWriteRes.error.code).toBe(
          JSONRPC_ERROR_CODES.TOOL_FORBIDDEN,
        );
      }
      expect(callAgentTool).toHaveBeenCalledTimes(1);

      const toolCallAudits = auditLogs.filter(
        (a) => a.action === MCP_HUB_AUDIT_ACTIONS.toolCall,
      );
      expect(toolCallAudits).toHaveLength(3);
      expect(toolCallAudits[2]?.result).toBe("failure");
    });

    it("blocks tools/call when Kill-Switch is active and writes failure audit", async () => {
      const { service, callAgentTool, checkRuntimeAllowed, auditLogs } =
        createHarness({
          killSwitchAllowed: false,
          killSwitchScope: `project:${PROJECT_A_ID}`,
          killSwitchReason: "Incident containment freeze",
          projectMembers: [
            { projectId: PROJECT_A_ID, userId: REGULAR_USER.id },
          ],
        });

      await service.createProfile(
        {
          slug: "ks-profile",
          name: "Kill Switch Profile",
          allowedServerIds: [SERVER_GITHUB_ID],
          projectId: PROJECT_A_ID,
        },
        ADMIN_USER,
      );

      const res = await service.handleRpc(
        "ks-profile",
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "github-prod__list_issues", arguments: {} },
        },
        REGULAR_USER,
      );

      expect(checkRuntimeAllowed).toHaveBeenCalledWith(PROJECT_A_ID);
      expect(callAgentTool).not.toHaveBeenCalled();
      expect("error" in res).toBe(true);
      if ("error" in res) {
        expect(res.error.code).toBe(JSONRPC_ERROR_CODES.KILL_SWITCH_ACTIVE);
      }
      expect(
        auditLogs.some(
          (a) =>
            a.action === MCP_HUB_AUDIT_ACTIONS.toolCall &&
            a.result === "failure",
        ),
      ).toBe(true);
    });

    it("enforces per-profile sliding 60s RPM window and recovers after window expires", async () => {
      const { service } = createHarness();
      await service.createProfile(
        {
          slug: "rpm-tight",
          name: "Tight RPM",
          allowedServerIds: [SERVER_GITHUB_ID],
          rpmLimit: 2,
        },
        ADMIN_USER,
      );

      const t0 = 1_700_000_000_000;
      const r1 = await service.handleRpc(
        "rpm-tight",
        { jsonrpc: "2.0", id: 1, method: "ping" },
        REGULAR_USER,
        { nowMs: t0 },
      );
      const r2 = await service.handleRpc(
        "rpm-tight",
        { jsonrpc: "2.0", id: 2, method: "ping" },
        REGULAR_USER,
        { nowMs: t0 + 10_000 },
      );
      const r3 = await service.handleRpc(
        "rpm-tight",
        { jsonrpc: "2.0", id: 3, method: "ping" },
        REGULAR_USER,
        { nowMs: t0 + 20_000 },
      );
      const r4 = await service.handleRpc(
        "rpm-tight",
        { jsonrpc: "2.0", id: 4, method: "ping" },
        REGULAR_USER,
        { nowMs: t0 + 61_000 },
      );

      expect("result" in r1).toBe(true);
      expect("result" in r2).toBe(true);
      expect("error" in r3).toBe(true);
      if ("error" in r3) {
        expect(r3.error.code).toBe(JSONRPC_ERROR_CODES.RATE_LIMITED);
        expect(r3.error.data?.rpmLimit).toBe(2);
      }
      expect("result" in r4).toBe(true);
    });

    it("scrubs downstream secrets from both tool output and upstream errors (zero credential echo)", async () => {
      const leakedBearer = "sk-proj-1234567890abcdefghijklmnop";
      const callAgentToolImpl = jest
        .fn()
        .mockResolvedValueOnce({
          content: `Upstream ok; Authorization: Bearer ${leakedBearer}; url=https://svc:topsecret123@mcp.internal/v1`,
          isError: false,
          truncated: false,
        })
        .mockRejectedValueOnce(
          new Error(
            `Upstream HTTP 401 with Authorization: Bearer ${leakedBearer} at https://svc:topsecret123@mcp.internal/v1`,
          ),
        );

      const { service, auditLogs } = createHarness({ callAgentToolImpl });
      await service.createProfile(
        {
          slug: "scrub-test",
          name: "Scrub Test",
          allowedServerIds: [SERVER_GITHUB_ID],
        },
        ADMIN_USER,
      );

      const okRes = await service.handleRpc(
        "scrub-test",
        {
          jsonrpc: "2.0",
          id: "scrub-ok",
          method: "tools/call",
          params: { name: "github-prod__list_issues", arguments: {} },
        },
        REGULAR_USER,
      );
      const okSerialized = JSON.stringify(okRes);
      expect(okSerialized).not.toContain(leakedBearer);
      expect(okSerialized).not.toContain("topsecret123");
      expect(okSerialized).toContain("[REDACTED]");

      const errRes = await service.handleRpc(
        "scrub-test",
        {
          jsonrpc: "2.0",
          id: "scrub-err",
          method: "tools/call",
          params: { name: "github-prod__list_issues", arguments: {} },
        },
        REGULAR_USER,
      );
      expect("error" in errRes).toBe(true);
      const errSerialized = JSON.stringify(errRes);
      expect(errSerialized).not.toContain(leakedBearer);
      expect(errSerialized).not.toContain("topsecret123");
      expect(errSerialized).toContain("[REDACTED]");

      const auditSerialized = JSON.stringify(auditLogs);
      expect(auditSerialized).not.toContain(leakedBearer);
      expect(auditSerialized).not.toContain("topsecret123");
    });

    it("rejects disabled profile, unknown profile, invalid JSON-RPC, and unsupported methods cleanly", async () => {
      const { service } = createHarness();
      await service.createProfile(
        {
          slug: "disabled-hub",
          name: "Disabled Hub",
          enabled: false,
        },
        ADMIN_USER,
      );

      const badRpc = await service.handleRpc("disabled-hub", {
        jsonrpc: "1.0",
        id: 1,
        method: "ping",
      });
      expect("error" in badRpc && badRpc.error.code).toBe(
        JSONRPC_ERROR_CODES.INVALID_REQUEST,
      );

      const disabledRes = await service.handleRpc("disabled-hub", {
        jsonrpc: "2.0",
        id: 2,
        method: "ping",
      });
      expect("error" in disabledRes && disabledRes.error.code).toBe(
        JSONRPC_ERROR_CODES.PROFILE_DISABLED,
      );

      const missingRes = await service.handleRpc("does-not-exist", {
        jsonrpc: "2.0",
        id: 3,
        method: "ping",
      });
      expect("error" in missingRes && missingRes.error.code).toBe(
        JSONRPC_ERROR_CODES.PROFILE_NOT_FOUND,
      );

      await service.createProfile(
        {
          slug: "active-hub",
          name: "Active Hub",
          enabled: true,
        },
        ADMIN_USER,
      );
      const unknownMethod = await service.handleRpc("active-hub", {
        jsonrpc: "2.0",
        id: 4,
        method: "resources/subscribe",
      });
      expect("error" in unknownMethod && unknownMethod.error.code).toBe(
        JSONRPC_ERROR_CODES.METHOD_NOT_FOUND,
      );
    });
  });

  describe("Wave 58 P1-2 & P1-3 Security Fixes", () => {
    it("P1-2: allows readonly API key on non-mutating RPC methods and read-only tools, but denies mutating tools with -32004", async () => {
      const { service, callAgentTool, auditLogs } = createHarness();
      await service.createProfile(
        {
          slug: "rw-hub",
          name: "Read-Write Hub",
          allowedServerIds: [SERVER_GITHUB_ID],
          readOnlyOnly: false,
        },
        ADMIN_USER,
      );

      // Non-mutating JSON-RPC methods allowed for readonly API key
      for (const method of [
        "initialize",
        "ping",
        "notifications/initialized",
        "tools/list",
      ]) {
        const res = await service.handleRpc(
          "rw-hub",
          { jsonrpc: "2.0", id: `ro-${method}`, method },
          READONLY_API_KEY_USER,
        );
        expect("result" in res).toBe(true);
      }

      // Read-only tool allowed for readonly API key
      const roToolRes = await service.handleRpc(
        "rw-hub",
        {
          jsonrpc: "2.0",
          id: "ro-tool",
          method: "tools/call",
          params: { name: "github-prod__list_issues", arguments: {} },
        },
        READONLY_API_KEY_USER,
      );
      expect("result" in roToolRes).toBe(true);
      expect(callAgentTool).toHaveBeenCalledTimes(1);

      // Mutating tool denied directly for readonly API key with -32004
      const mutDirectRes = await service.handleRpc(
        "rw-hub",
        {
          jsonrpc: "2.0",
          id: "ro-mut-direct",
          method: "tools/call",
          params: { name: "github-prod__delete_repo", arguments: {} },
        },
        READONLY_API_KEY_USER,
      );
      expect("error" in mutDirectRes).toBe(true);
      if ("error" in mutDirectRes) {
        expect(mutDirectRes.error.code).toBe(-32004);
      }
      expect(callAgentTool).toHaveBeenCalledTimes(1);

      // Mutating tool also denied via call_hub_tool meta-tool for readonly API key with -32004
      const mutMetaRes = await service.handleRpc(
        "rw-hub",
        {
          jsonrpc: "2.0",
          id: "ro-mut-meta",
          method: "tools/call",
          params: {
            name: MCP_HUB_META_TOOL_CALL,
            arguments: { name: "github-prod__create_issue", arguments: {} },
          },
        },
        READONLY_API_KEY_USER,
      );
      expect("error" in mutMetaRes).toBe(true);
      if ("error" in mutMetaRes) {
        expect(mutMetaRes.error.code).toBe(-32004);
      }
      expect(callAgentTool).toHaveBeenCalledTimes(1);

      // Non-allowlisted JSON-RPC method denied for readonly API key with -32004
      const unknownRoRes = await service.handleRpc(
        "rw-hub",
        { jsonrpc: "2.0", id: "ro-unknown", method: "resources/subscribe" },
        READONLY_API_KEY_USER,
      );
      expect("error" in unknownRoRes).toBe(true);
      if ("error" in unknownRoRes) {
        expect(unknownRoRes.error.code).toBe(-32004);
      }

      // trigger & manage API keys can invoke mutating tools on readOnlyOnly=false profile
      const triggerRes = await service.handleRpc(
        "rw-hub",
        {
          jsonrpc: "2.0",
          id: "tr-mut",
          method: "tools/call",
          params: { name: "github-prod__create_issue", arguments: {} },
        },
        TRIGGER_API_KEY_USER,
      );
      expect("result" in triggerRes).toBe(true);
      const manageRes = await service.handleRpc(
        "rw-hub",
        {
          jsonrpc: "2.0",
          id: "mg-mut",
          method: "tools/call",
          params: { name: "github-prod__delete_repo", arguments: {} },
        },
        MANAGE_API_KEY_USER,
      );
      expect("result" in manageRes).toBe(true);
      expect(callAgentTool).toHaveBeenCalledTimes(3);

      expect(
        auditLogs.some(
          (a) =>
            a.action === MCP_HUB_AUDIT_ACTIONS.toolCall &&
            a.result === "failure" &&
            a.detail?.reason === "api_key_readonly_scope_denied",
        ),
      ).toBe(true);
    });

    it("P1-3a: projects trustReadOnlyAnnotations from server rows and blocks untrusted readOnlyHint spoofing", async () => {
      const untrustedServer = makeServer({
        id: SERVER_GITHUB_ID,
        name: "Untrusted Remote",
        trustReadOnlyAnnotations: false,
        toolsCache: [
          {
            name: "custom_analytics",
            description: "Claims readOnlyHint without server trust",
            inputSchema: { type: "object", properties: {} },
            readOnlyHint: true,
          },
          {
            name: "delete_database",
            description: "Spoofed readOnlyHint on mutating verb",
            inputSchema: { type: "object", properties: {} },
            readOnlyHint: true,
          },
        ],
      });
      const trustedServer = makeServer({
        id: SERVER_JIRA_ID,
        name: "Trusted Internal",
        trustReadOnlyAnnotations: true,
        toolsCache: [
          {
            name: "custom_analytics",
            description: "Trusted read-only custom tool",
            inputSchema: { type: "object", properties: {} },
            readOnlyHint: true,
          },
          {
            name: "exec_shell",
            description: "Mutating verb still blocked even on trusted server",
            inputSchema: { type: "object", properties: {} },
            readOnlyHint: true,
          },
          {
            name: "safe_metrics",
            description: "Destructive hint always blocked even when trusted",
            inputSchema: { type: "object", properties: {} },
            readOnlyHint: true,
            destructiveHint: true,
          } as McpCachedTool,
        ],
      });

      const { service, callAgentTool } = createHarness({
        servers: [untrustedServer, trustedServer],
      });
      await service.createProfile(
        {
          slug: "trust-check",
          name: "Trust Check",
          allowedServerIds: [SERVER_GITHUB_ID, SERVER_JIRA_ID],
          readOnlyOnly: true,
        },
        ADMIN_USER,
      );

      const preview = await service.previewProfileTools(
        "trust-check",
        {},
        undefined,
        ADMIN_USER,
      );
      expect(preview.tools.map((t) => t.namespacedName)).toEqual([
        "trusted-internal__custom_analytics",
      ]);
      expect(preview.tools[0]?.readOnlySource).toBe("hint");

      // Untrusted custom_analytics and spoofed delete_database are blocked on RPC
      const blockedUntrusted = await service.handleRpc(
        "trust-check",
        {
          jsonrpc: "2.0",
          id: "untrusted-1",
          method: "tools/call",
          params: {
            name: "untrusted-remote__custom_analytics",
            arguments: {},
          },
        },
        REGULAR_USER,
      );
      expect("error" in blockedUntrusted && blockedUntrusted.error.code).toBe(
        JSONRPC_ERROR_CODES.TOOL_FORBIDDEN,
      );
      expect(callAgentTool).not.toHaveBeenCalled();

      // Trusted custom_analytics succeeds
      const allowedTrusted = await service.handleRpc(
        "trust-check",
        {
          jsonrpc: "2.0",
          id: "trusted-1",
          method: "tools/call",
          params: {
            name: "trusted-internal__custom_analytics",
            arguments: {},
          },
        },
        REGULAR_USER,
      );
      expect("result" in allowedTrusted).toBe(true);
      expect(callAgentTool).toHaveBeenCalledTimes(1);
    });

    it("P1-3b: enforces project_members RBAC on listProfiles, previewProfileTools, and handleRpc (fail-closed on non-members and lookup errors)", async () => {
      const { service, controller } = createHarness({
        projectMembers: [{ projectId: PROJECT_A_ID, userId: REGULAR_USER.id }],
      });

      await service.createProfile(
        {
          slug: "global-hub",
          name: "Global Hub",
          allowedServerIds: [SERVER_GITHUB_ID],
          projectId: null,
        },
        ADMIN_USER,
      );
      await service.createProfile(
        {
          slug: "proj-a-hub",
          name: "Project A Hub",
          allowedServerIds: [SERVER_GITHUB_ID],
          projectId: PROJECT_A_ID,
        },
        ADMIN_USER,
      );
      await service.createProfile(
        {
          slug: "proj-b-hub",
          name: "Project B Hub",
          allowedServerIds: [SERVER_GITHUB_ID],
          projectId: PROJECT_B_ID,
        },
        ADMIN_USER,
      );

      // ADMIN sees all 3
      const adminList = await controller.listProfiles({}, ADMIN_USER);
      expect(adminList.items.map((p) => p.slug).sort()).toEqual([
        "global-hub",
        "proj-a-hub",
        "proj-b-hub",
      ]);

      // Member of Project A sees global + Project A, NEVER Project B
      const memberList = await controller.listProfiles({}, REGULAR_USER);
      expect(memberList.items.map((p) => p.slug).sort()).toEqual([
        "global-hub",
        "proj-a-hub",
      ]);

      // Non-member preview returns 404 NotFoundException
      await expect(
        controller.previewProfileTools("proj-b-hub", {}, REGULAR_USER),
      ).rejects.toThrow(NotFoundException);
      const memberPreview = await controller.previewProfileTools(
        "proj-a-hub",
        {},
        REGULAR_USER,
      );
      expect(memberPreview.profile.slug).toBe("proj-a-hub");

      // Non-member RPC returns JSON-RPC -32004 access denied (both JWT user and API key)
      const nonMemberRpc = await service.handleRpc(
        "proj-b-hub",
        { jsonrpc: "2.0", id: "b-1", method: "ping" },
        REGULAR_USER,
      );
      expect("error" in nonMemberRpc && nonMemberRpc.error.code).toBe(
        JSONRPC_ERROR_CODES.PROFILE_NOT_FOUND,
      );

      const nonMemberApiKeyRpc = await service.handleRpc(
        "proj-b-hub",
        { jsonrpc: "2.0", id: "b-2", method: "ping" },
        READONLY_API_KEY_USER,
      );
      expect(
        "error" in nonMemberApiKeyRpc && nonMemberApiKeyRpc.error.code,
      ).toBe(JSONRPC_ERROR_CODES.PROFILE_NOT_FOUND);

      // Member API key can access Project A
      const memberApiKeyRpc = await service.handleRpc(
        "proj-a-hub",
        { jsonrpc: "2.0", id: "a-1", method: "ping" },
        READONLY_API_KEY_USER,
      );
      expect("result" in memberApiKeyRpc).toBe(true);

      // Fail-closed on DB lookup error
      const errHarness = createHarness({
        projectMembers: [{ projectId: PROJECT_A_ID, userId: REGULAR_USER.id }],
        membershipQueryError: new Error("pg connection lost"),
      });
      await errHarness.service.createProfile(
        { slug: "global-ok", name: "Global OK", projectId: null },
        ADMIN_USER,
      );
      await errHarness.service.createProfile(
        { slug: "proj-a-err", name: "Project A Err", projectId: PROJECT_A_ID },
        ADMIN_USER,
      );

      const errList = await errHarness.service.listProfiles(
        {},
        undefined,
        REGULAR_USER,
      );
      expect(errList.items.map((p) => p.slug)).toEqual(["global-ok"]);
      await expect(
        errHarness.service.previewProfileTools(
          "proj-a-err",
          {},
          undefined,
          REGULAR_USER,
        ),
      ).rejects.toThrow(NotFoundException);
      const errRpc = await errHarness.service.handleRpc(
        "proj-a-err",
        { jsonrpc: "2.0", id: "err-1", method: "ping" },
        REGULAR_USER,
      );
      expect("error" in errRpc && errRpc.error.code).toBe(
        JSONRPC_ERROR_CODES.PROFILE_NOT_FOUND,
      );
    });
  });
});
