// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1310 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { type FindOptionsWhere, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import { AgentKillSwitchService } from "../agent/kill-switch/agent-kill-switch.service";
import { type AuditLogPayload, AuditService } from "../audit/audit.service";
import { McpClientServer } from "../mcp-client/entities/mcp-client-server.entity";
import {
  type McpCallSubject,
  McpClientService,
} from "../mcp-client/mcp-client.service";
import { UserRole } from "../users/entities/user.entity";
import {
  type CreateMcpHubProfileDto,
  type DeleteMcpHubProfileResponseDto,
  type ListMcpHubProfilesQueryDto,
  type McpHubProfileListResponseDto,
  type McpHubProfileViewDto,
  type McpHubToolsPreviewQueryDto,
  type McpHubToolsPreviewResponseDto,
  type UpdateMcpHubProfileDto,
} from "./dto/mcp-hub.dto";
import {
  MCP_HUB_DEFAULT_PROGRESSIVE_THRESHOLD,
  MCP_HUB_DEFAULT_RPM_LIMIT,
  MCP_HUB_MAX_ALLOWED_SERVERS,
  MCP_HUB_MAX_DESCRIPTION_LENGTH,
  MCP_HUB_MAX_GLOBS,
  MCP_HUB_MAX_GLOB_LENGTH,
  MCP_HUB_MAX_NAME_LENGTH,
  MCP_HUB_MAX_PROGRESSIVE_THRESHOLD,
  MCP_HUB_MAX_RPM_LIMIT,
  MCP_HUB_MAX_SLUG_LENGTH,
  MCP_HUB_MIN_PROGRESSIVE_THRESHOLD,
  MCP_HUB_MIN_RPM_LIMIT,
  MCP_HUB_SLUG_RE,
  McpHubProfile,
} from "./entities/mcp-hub-profile.entity";
import {
  buildHubClientConfigSnippet,
  buildHubEndpointUrl,
  buildJsonRpcError,
  buildJsonRpcSuccess,
  deepScrubHubValue,
  JSONRPC_ERROR_CODES,
  type HubServerProjectionInput,
  type HubToolProjectionResult,
  type JsonRpcId,
  type JsonRpcResponse,
  MCP_HUB_META_TOOL_CALL,
  MCP_HUB_META_TOOL_SEARCH,
  MCP_HUB_PROTOCOL_VERSION,
  MCP_HUB_SUPPORTED_PROTOCOL_VERSIONS,
  parseJsonRpcRequest,
  projectHubTools,
  scrubHubText,
  searchProjectedHubToolsBm25,
} from "./mcp-hub.util";

export const MCP_HUB_AUDIT_RESOURCE = "mcp_hub_profile";

export const MCP_HUB_AUDIT_ACTIONS = {
  profileCreate: "mcp_hub.profile_create",
  profileUpdate: "mcp_hub.profile_update",
  profileDelete: "mcp_hub.profile_delete",
  toolCall: "mcp_hub.tool_call",
} as const;

const RPM_WINDOW_MS = 60_000;
const MAX_RPM_TRACKED_PROFILES = 5_000;

/** `readonly` API Key 允许调用的 JSON-RPC 方法白名单（`tools/call` 进一步校验目标工具为只读）。 */
const READONLY_API_KEY_ALLOWED_RPC_METHODS: ReadonlySet<string> = new Set([
  "initialize",
  "ping",
  "notifications/initialized",
  "tools/list",
  "tools/call",
]);

const SQL_CHECK_PROJECT_MEMBERSHIP = `
SELECT 1
FROM "project_members"
WHERE "projectId" = $1
  AND "userId" = $2
LIMIT 1
`.trim();

const SQL_LIST_USER_MEMBER_PROJECTS = `
SELECT "projectId"
FROM "project_members"
WHERE "userId" = $1
  AND "projectId" = ANY($2::uuid[])
`.trim();

function resolveCaller(user?: RequestUser | null): {
  isAdmin: boolean;
  userId: number | null;
} {
  if (!user) return { isAdmin: false, userId: null };
  if (isApiKeyUser(user)) {
    const id = Number(user.userId);
    return {
      isAdmin: false,
      userId: Number.isInteger(id) && id > 0 ? id : null,
    };
  }
  const id = Number(user.id);
  return {
    isAdmin: user.role === UserRole.ADMIN,
    userId: Number.isInteger(id) && id > 0 ? id : null,
  };
}

export interface McpHubRpcOptions {
  ip?: string;
  nowMs?: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function resolveActorUserId(user?: RequestUser | null): number | null {
  if (!user) return null;
  if (isApiKeyUser(user)) {
    return Number.isInteger(user.userId) && user.userId > 0
      ? user.userId
      : null;
  }
  return Number.isInteger(user.id) && user.id > 0 ? user.id : null;
}

function resolveAuditActor(
  user?: RequestUser | null,
  ip?: string,
): Pick<AuditLogPayload, "userId" | "username" | "ip"> {
  const base: Pick<AuditLogPayload, "userId" | "username" | "ip"> = {};
  if (ip) base.ip = ip;
  if (!user) return base;
  if (isApiKeyUser(user)) {
    base.userId = user.userId;
    base.username = `apiKey:${user.keyPrefix}`;
    return base;
  }
  base.userId = user.id;
  base.username = user.username;
  return base;
}

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as Record<string, unknown>;
  const code =
    typeof rec.code === "string"
      ? rec.code
      : typeof (rec.driverError as Record<string, unknown> | undefined)
            ?.code === "string"
        ? String((rec.driverError as Record<string, unknown>).code)
        : "";
  return code === "23505";
}

function normalizeAndValidateSlug(raw: unknown): string {
  const cleaned = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (
    !cleaned ||
    cleaned.length > MCP_HUB_MAX_SLUG_LENGTH ||
    !MCP_HUB_SLUG_RE.test(cleaned)
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail:
        "slug must be lowercase alphanumeric with optional inner hyphens (1..80 chars).",
    });
  }
  return cleaned;
}

function normalizeAndValidateName(raw: unknown): string {
  const cleaned = typeof raw === "string" ? raw.trim() : "";
  if (!cleaned || cleaned.length > MCP_HUB_MAX_NAME_LENGTH) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `name must be a non-empty string (max ${MCP_HUB_MAX_NAME_LENGTH} chars).`,
    });
  }
  return cleaned;
}

function normalizeOptionalDescription(
  raw: string | null | undefined,
): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "description must be a string or null.",
    });
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > MCP_HUB_MAX_DESCRIPTION_LENGTH) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `description must be at most ${MCP_HUB_MAX_DESCRIPTION_LENGTH} characters.`,
    });
  }
  return trimmed;
}

function normalizeServerIdList(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "allowedServerIds must be an array of UUIDs.",
    });
  }
  if (raw.length > MCP_HUB_MAX_ALLOWED_SERVERS) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `allowedServerIds may contain at most ${MCP_HUB_MAX_ALLOWED_SERVERS} entries.`,
    });
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !isUuidShape(item.trim())) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "Each allowedServerIds entry must be a valid UUID.",
      });
    }
    const normalized = item.trim();
    const key = normalized.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(normalized);
    }
  }
  return out;
}

function normalizeGlobList(
  raw: unknown,
  fieldName: string,
  defaultValue: readonly string[],
): string[] {
  if (raw === undefined) return [...defaultValue];
  if (!Array.isArray(raw)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldName} must be an array of strings.`,
    });
  }
  if (raw.length > MCP_HUB_MAX_GLOBS) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldName} may contain at most ${MCP_HUB_MAX_GLOBS} entries.`,
    });
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Each ${fieldName} entry must be a non-empty string.`,
      });
    }
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > MCP_HUB_MAX_GLOB_LENGTH) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Each ${fieldName} entry must be 1..${MCP_HUB_MAX_GLOB_LENGTH} characters.`,
      });
    }
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

function validateBoundedInt(
  raw: unknown,
  fieldName: string,
  min: number,
  max: number,
  fallback: number,
): number {
  if (raw === undefined) return fallback;
  if (
    typeof raw !== "number" ||
    !Number.isInteger(raw) ||
    raw < min ||
    raw > max
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldName} must be an integer between ${min} and ${max}.`,
    });
  }
  return raw;
}

function normalizeOptionalProjectId(
  raw: string | null | undefined,
): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string" || !isUuidShape(raw.trim())) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "projectId must be a valid UUID or null.",
    });
  }
  return raw.trim();
}

/**
 * 受控虚拟 MCP Hub 网关服务（Streamable-HTTP JSON-RPC 2.0 代理与凭据隔离，受 R3 启发）。
 *
 * 安全不变量：
 *  - 下游 `mcp_client_servers` 的静态 Token / 静态 Headers / 用户凭据 / OAuth 令牌
 *    恒留存于 `admin-api` 内部（由 `McpClientService.callAgentTool` 代取），本服务不读取、
 *    不回显任何下游密钥或服务器 URL；
 *  - 所有返回内容、错误文案与审计明细均经全仓唯一 `sanitizeSecrets()` / `deepScrubHubValue()` 擦除；
 *  - `tools/call` 严格校验 Kill-Switch、allow/deny glob（deny-first）、`readOnlyOnly`
 *    与单 Profile RPM 滑动窗口。
 */
@Injectable()
export class McpHubService {
  private readonly logger = new Logger(McpHubService.name);
  private readonly rpmBuckets = new Map<string, number[]>();

  constructor(
    @InjectRepository(McpHubProfile)
    private readonly profileRepo: Repository<McpHubProfile>,
    @InjectRepository(McpClientServer)
    private readonly serverRepo: Repository<McpClientServer>,
    @Optional()
    private readonly mcpClientService: McpClientService | null = null,
    @Optional()
    private readonly killSwitchService: AgentKillSwitchService | null = null,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    private readonly configService: ConfigService | null = null,
  ) {}

  // ─── Management CRUD ────────────────────────────────────────────────────────

  async listProfiles(
    query: ListMcpHubProfilesQueryDto = {},
    baseUrl?: string,
    user?: RequestUser | null,
  ): Promise<McpHubProfileListResponseDto> {
    const where: FindOptionsWhere<McpHubProfile> = {};
    if (typeof query.enabled === "boolean") {
      where.enabled = query.enabled;
    }
    if (typeof query.projectId === "string" && query.projectId.trim()) {
      if (!isUuidShape(query.projectId.trim())) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "projectId must be a valid UUID.",
        });
      }
      where.projectId = query.projectId.trim();
    }

    const [profiles, servers] = await Promise.all([
      this.profileRepo.find({
        where,
        order: { createdAt: "DESC" },
      }),
      this.loadEnabledProjectionServers(),
    ]);

    const visibleProfiles = await this.filterProfilesByProjectAccess(
      profiles,
      user,
    );

    const resolvedBase = this.resolveBaseUrl(baseUrl);
    const items = visibleProfiles.map((profile) => {
      const projection = projectHubTools(servers, profile);
      return this.toProfileView(profile, projection, resolvedBase);
    });

    return {
      items,
      total: items.length,
    };
  }

  async createProfile(
    dto: CreateMcpHubProfileDto,
    user?: RequestUser | null,
    baseUrl?: string,
    ip?: string,
  ): Promise<McpHubProfileViewDto> {
    const slug = normalizeAndValidateSlug(dto.slug);
    const name = normalizeAndValidateName(dto.name);
    const description = normalizeOptionalDescription(dto.description);
    const enabled = dto.enabled ?? true;
    const allowedServerIds = normalizeServerIdList(dto.allowedServerIds);
    const toolAllowGlobs = normalizeGlobList(
      dto.toolAllowGlobs,
      "toolAllowGlobs",
      ["*"],
    );
    const toolDenyGlobs = normalizeGlobList(
      dto.toolDenyGlobs,
      "toolDenyGlobs",
      [],
    );
    const readOnlyOnly = dto.readOnlyOnly ?? true;
    const progressiveDiscoveryThreshold = validateBoundedInt(
      dto.progressiveDiscoveryThreshold,
      "progressiveDiscoveryThreshold",
      MCP_HUB_MIN_PROGRESSIVE_THRESHOLD,
      MCP_HUB_MAX_PROGRESSIVE_THRESHOLD,
      MCP_HUB_DEFAULT_PROGRESSIVE_THRESHOLD,
    );
    const rpmLimit = validateBoundedInt(
      dto.rpmLimit,
      "rpmLimit",
      MCP_HUB_MIN_RPM_LIMIT,
      MCP_HUB_MAX_RPM_LIMIT,
      MCP_HUB_DEFAULT_RPM_LIMIT,
    );
    const projectId = normalizeOptionalProjectId(dto.projectId);
    const createdBy = resolveActorUserId(user);

    const existing = await this.profileRepo.findOne({ where: { slug } });
    if (existing) {
      throw new AppError("STATUS_CONFLICT", {
        detail: `MCP Hub profile with slug "${slug}" already exists.`,
      });
    }

    const entity = this.profileRepo.create({
      slug,
      name,
      description,
      enabled,
      allowedServerIds,
      toolAllowGlobs,
      toolDenyGlobs,
      readOnlyOnly,
      progressiveDiscoveryThreshold,
      rpmLimit,
      projectId,
      createdBy,
    });

    let saved: McpHubProfile;
    try {
      // adr-026-exempt: 新建实体首次插入落库，不覆盖并发既有行。
      saved = await this.profileRepo.save(entity);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new AppError("STATUS_CONFLICT", {
          detail: `MCP Hub profile with slug "${slug}" already exists.`,
        });
      }
      throw err;
    }

    await this.writeAudit({
      ...resolveAuditActor(user, ip),
      action: MCP_HUB_AUDIT_ACTIONS.profileCreate,
      resource: MCP_HUB_AUDIT_RESOURCE,
      resourceId: saved.id,
      detail: {
        slug: saved.slug,
        name: saved.name,
        enabled: saved.enabled,
        allowedServerCount: saved.allowedServerIds.length,
        toolAllowGlobs: saved.toolAllowGlobs,
        toolDenyGlobs: saved.toolDenyGlobs,
        readOnlyOnly: saved.readOnlyOnly,
        progressiveDiscoveryThreshold: saved.progressiveDiscoveryThreshold,
        rpmLimit: saved.rpmLimit,
        projectId: saved.projectId,
      },
      result: "success",
    });

    const servers = await this.loadEnabledProjectionServers();
    const projection = projectHubTools(servers, saved);
    return this.toProfileView(saved, projection, this.resolveBaseUrl(baseUrl));
  }

  async updateProfile(
    id: string,
    dto: UpdateMcpHubProfileDto,
    user?: RequestUser | null,
    baseUrl?: string,
    ip?: string,
  ): Promise<McpHubProfileViewDto> {
    const existing = await this.requireProfileById(id);

    const nextSlug =
      dto.slug !== undefined
        ? normalizeAndValidateSlug(dto.slug)
        : existing.slug;
    if (nextSlug !== existing.slug) {
      const conflict = await this.profileRepo.findOne({
        where: { slug: nextSlug },
      });
      if (conflict && conflict.id !== existing.id) {
        throw new AppError("STATUS_CONFLICT", {
          detail: `MCP Hub profile with slug "${nextSlug}" already exists.`,
        });
      }
    }

    const nextName =
      dto.name !== undefined
        ? normalizeAndValidateName(dto.name)
        : existing.name;
    const nextDescription =
      dto.description !== undefined
        ? normalizeOptionalDescription(dto.description)
        : existing.description;
    const nextEnabled =
      dto.enabled !== undefined ? Boolean(dto.enabled) : existing.enabled;
    const nextAllowedServerIds =
      dto.allowedServerIds !== undefined
        ? normalizeServerIdList(dto.allowedServerIds)
        : existing.allowedServerIds;
    const nextAllowGlobs =
      dto.toolAllowGlobs !== undefined
        ? normalizeGlobList(dto.toolAllowGlobs, "toolAllowGlobs", ["*"])
        : existing.toolAllowGlobs;
    const nextDenyGlobs =
      dto.toolDenyGlobs !== undefined
        ? normalizeGlobList(dto.toolDenyGlobs, "toolDenyGlobs", [])
        : existing.toolDenyGlobs;
    const nextReadOnlyOnly =
      dto.readOnlyOnly !== undefined
        ? Boolean(dto.readOnlyOnly)
        : existing.readOnlyOnly;
    const nextThreshold =
      dto.progressiveDiscoveryThreshold !== undefined
        ? validateBoundedInt(
            dto.progressiveDiscoveryThreshold,
            "progressiveDiscoveryThreshold",
            MCP_HUB_MIN_PROGRESSIVE_THRESHOLD,
            MCP_HUB_MAX_PROGRESSIVE_THRESHOLD,
            existing.progressiveDiscoveryThreshold,
          )
        : existing.progressiveDiscoveryThreshold;
    const nextRpmLimit =
      dto.rpmLimit !== undefined
        ? validateBoundedInt(
            dto.rpmLimit,
            "rpmLimit",
            MCP_HUB_MIN_RPM_LIMIT,
            MCP_HUB_MAX_RPM_LIMIT,
            existing.rpmLimit,
          )
        : existing.rpmLimit;
    const nextProjectId =
      dto.projectId !== undefined
        ? normalizeOptionalProjectId(dto.projectId)
        : existing.projectId;

    existing.slug = nextSlug;
    existing.name = nextName;
    existing.description = nextDescription;
    existing.enabled = nextEnabled;
    existing.allowedServerIds = nextAllowedServerIds;
    existing.toolAllowGlobs = nextAllowGlobs;
    existing.toolDenyGlobs = nextDenyGlobs;
    existing.readOnlyOnly = nextReadOnlyOnly;
    existing.progressiveDiscoveryThreshold = nextThreshold;
    existing.rpmLimit = nextRpmLimit;
    existing.projectId = nextProjectId;

    let saved: McpHubProfile;
    try {
      saved = await this.profileRepo.save(existing);
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new AppError("STATUS_CONFLICT", {
          detail: `MCP Hub profile with slug "${nextSlug}" already exists.`,
        });
      }
      throw err;
    }

    await this.writeAudit({
      ...resolveAuditActor(user, ip),
      action: MCP_HUB_AUDIT_ACTIONS.profileUpdate,
      resource: MCP_HUB_AUDIT_RESOURCE,
      resourceId: saved.id,
      detail: {
        slug: saved.slug,
        name: saved.name,
        enabled: saved.enabled,
        allowedServerCount: saved.allowedServerIds.length,
        toolAllowGlobs: saved.toolAllowGlobs,
        toolDenyGlobs: saved.toolDenyGlobs,
        readOnlyOnly: saved.readOnlyOnly,
        progressiveDiscoveryThreshold: saved.progressiveDiscoveryThreshold,
        rpmLimit: saved.rpmLimit,
        projectId: saved.projectId,
      },
      result: "success",
    });

    const servers = await this.loadEnabledProjectionServers();
    const projection = projectHubTools(servers, saved);
    return this.toProfileView(saved, projection, this.resolveBaseUrl(baseUrl));
  }

  async deleteProfile(
    id: string,
    user?: RequestUser | null,
    ip?: string,
  ): Promise<DeleteMcpHubProfileResponseDto> {
    const existing = await this.requireProfileById(id);
    await this.profileRepo.delete({ id: existing.id });
    this.rpmBuckets.delete(existing.id);

    await this.writeAudit({
      ...resolveAuditActor(user, ip),
      action: MCP_HUB_AUDIT_ACTIONS.profileDelete,
      resource: MCP_HUB_AUDIT_RESOURCE,
      resourceId: existing.id,
      detail: {
        slug: existing.slug,
        name: existing.name,
      },
      result: "success",
    });

    return {
      deleted: true,
      id: existing.id,
      slug: existing.slug,
    };
  }

  // ─── Dry-Run Tools Preview ──────────────────────────────────────────────────

  async previewProfileTools(
    slug: string,
    query: McpHubToolsPreviewQueryDto = {},
    baseUrl?: string,
    user?: RequestUser | null,
  ): Promise<McpHubToolsPreviewResponseDto> {
    const normalizedSlug = normalizeAndValidateSlug(slug);
    const profile = await this.profileRepo.findOne({
      where: { slug: normalizedSlug },
    });
    if (!profile) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `MCP Hub profile "${normalizedSlug}" not found.`,
      });
    }

    const allowed = await this.canAccessProject(profile.projectId, user);
    if (!allowed) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `MCP Hub profile "${normalizedSlug}" not found.`,
      });
    }

    const servers = await this.loadEnabledProjectionServers();
    const projection = projectHubTools(servers, profile);
    const resolvedBase = this.resolveBaseUrl(baseUrl);
    const snippet = buildHubClientConfigSnippet(resolvedBase, profile.slug);

    const searchQuery = typeof query.q === "string" ? query.q.trim() : "";
    const searchPreview = searchQuery
      ? (() => {
          const bm25 = searchProjectedHubToolsBm25(
            projection.tools,
            searchQuery,
          );
          return {
            query: bm25.query,
            totalIndexed: bm25.totalIndexed,
            matches: bm25.matches.map((m) => ({
              name: m.name,
              serverId: m.serverId,
              score: m.score,
              matchedTokens: m.matchedTokens,
              description: m.description,
            })),
            nearestSuggestion: bm25.nearestSuggestion,
          };
        })()
      : undefined;

    return {
      profile: this.toProfileView(profile, projection, resolvedBase),
      progressiveMode: projection.progressiveMode,
      progressiveDiscoveryThreshold: projection.progressiveDiscoveryThreshold,
      totalCandidateServers: projection.stats.totalCandidateServers,
      matchedEnabledServers: projection.stats.matchedEnabledServers,
      totalUpstreamTools: projection.stats.totalUpstreamTools,
      filteredByDenyGlob: projection.stats.filteredByDenyGlob,
      filteredByAllowGlob: projection.stats.filteredByAllowGlob,
      filteredByReadOnly: projection.stats.filteredByReadOnly,
      projectedToolCount: projection.stats.visibleToolCount,
      exposedToolCount: projection.stats.exposedToolCount,
      metaToolNames: projection.metaToolNames,
      tools: projection.tools,
      exposedTools: projection.exposedTools,
      endpointUrl: snippet.endpointUrl,
      clientConfigSnippet: snippet.json,
      clientConfig: snippet.config,
      ...(searchPreview ? { searchPreview } : {}),
    };
  }

  // ─── Streamable-HTTP JSON-RPC 2.0 Handler ───────────────────────────────────

  async handleRpc(
    rawProfileSlug: string,
    rawBody: unknown,
    user?: RequestUser | null,
    opts: McpHubRpcOptions = {},
  ): Promise<JsonRpcResponse> {
    const parsed = parseJsonRpcRequest(rawBody);
    if (!parsed.ok) {
      return parsed.error!;
    }

    const request = parsed.request!;
    const normalizedSlug =
      typeof rawProfileSlug === "string"
        ? rawProfileSlug.trim().toLowerCase()
        : "";
    if (!normalizedSlug || !MCP_HUB_SLUG_RE.test(normalizedSlug)) {
      return buildJsonRpcError(
        request.id,
        JSONRPC_ERROR_CODES.PROFILE_NOT_FOUND,
        "Invalid or unknown MCP Hub profile slug.",
      );
    }

    const profile = await this.profileRepo.findOne({
      where: { slug: normalizedSlug },
    });
    if (!profile) {
      return buildJsonRpcError(
        request.id,
        JSONRPC_ERROR_CODES.PROFILE_NOT_FOUND,
        `MCP Hub profile "${normalizedSlug}" not found.`,
      );
    }

    // 非 ADMIN 调用项目级 Profile 时先验 project_members（先于启用态与 RPM 计数，防存在性探测与跨租户刷限）
    const projectAllowed = await this.canAccessProject(profile.projectId, user);
    if (!projectAllowed) {
      return buildJsonRpcError(
        request.id,
        JSONRPC_ERROR_CODES.PROFILE_NOT_FOUND,
        `Access denied or MCP Hub profile "${normalizedSlug}" not found.`,
      );
    }

    if (!profile.enabled) {
      return buildJsonRpcError(
        request.id,
        JSONRPC_ERROR_CODES.PROFILE_DISABLED,
        `MCP Hub profile "${profile.slug}" is disabled.`,
      );
    }

    // readonly API Key 仅允许执行非变更 JSON-RPC 方法或只读 tools/call
    if (
      isApiKeyUser(user) &&
      user.scope === "readonly" &&
      !READONLY_API_KEY_ALLOWED_RPC_METHODS.has(request.method)
    ) {
      return buildJsonRpcError(
        request.id,
        JSONRPC_ERROR_CODES.SCOPE_FORBIDDEN,
        `API key with scope "readonly" is not permitted to invoke JSON-RPC method "${request.method}".`,
      );
    }

    const nowMs =
      typeof opts.nowMs === "number" && Number.isFinite(opts.nowMs)
        ? opts.nowMs
        : Date.now();
    const rpmCheck = this.consumeRpmSlot(profile.id, profile.rpmLimit, nowMs);
    if (!rpmCheck.allowed) {
      if (request.method === "tools/call") {
        await this.writeAudit({
          ...resolveAuditActor(user, opts.ip),
          action: MCP_HUB_AUDIT_ACTIONS.toolCall,
          resource: MCP_HUB_AUDIT_RESOURCE,
          resourceId: profile.id,
          detail: {
            profileSlug: profile.slug,
            toolName:
              typeof request.params.name === "string"
                ? request.params.name
                : null,
            reason: "rate_limited",
            rpmLimit: profile.rpmLimit,
            retryAfterMs: rpmCheck.retryAfterMs,
          },
          result: "failure",
        });
      }
      return buildJsonRpcError(
        request.id,
        JSONRPC_ERROR_CODES.RATE_LIMITED,
        `Rate limit exceeded for MCP Hub profile "${profile.slug}".`,
        {
          rpmLimit: profile.rpmLimit,
          windowMs: RPM_WINDOW_MS,
          retryAfterMs: rpmCheck.retryAfterMs,
        },
      );
    }

    switch (request.method) {
      case "initialize": {
        const clientVersion =
          typeof request.params.protocolVersion === "string"
            ? request.params.protocolVersion.trim()
            : "";
        const negotiatedVersion = MCP_HUB_SUPPORTED_PROTOCOL_VERSIONS.includes(
          clientVersion,
        )
          ? clientVersion
          : MCP_HUB_PROTOCOL_VERSION;

        return buildJsonRpcSuccess(request.id, {
          protocolVersion: negotiatedVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: "acf-mcp-hub",
            version: "1.0.0",
          },
          _meta: {
            profileSlug: profile.slug,
            profileName: profile.name,
            readOnlyOnly: profile.readOnlyOnly,
            progressiveDiscoveryThreshold:
              profile.progressiveDiscoveryThreshold,
          },
        });
      }

      case "notifications/initialized":
      case "ping": {
        return buildJsonRpcSuccess(request.id, {});
      }

      case "tools/list": {
        const servers = await this.loadEnabledProjectionServers();
        const projection = projectHubTools(servers, profile);
        return buildJsonRpcSuccess(request.id, {
          tools: projection.exposedTools,
          _meta: {
            profileSlug: profile.slug,
            progressiveMode: projection.progressiveMode,
            visibleToolCount: projection.stats.visibleToolCount,
            exposedToolCount: projection.stats.exposedToolCount,
          },
        });
      }

      case "tools/call": {
        return this.handleToolsCall(
          profile,
          request.id,
          request.params,
          user,
          opts.ip,
        );
      }

      default: {
        return buildJsonRpcError(
          request.id,
          JSONRPC_ERROR_CODES.METHOD_NOT_FOUND,
          `Unsupported JSON-RPC method "${request.method}".`,
        );
      }
    }
  }

  private async handleToolsCall(
    profile: McpHubProfile,
    requestId: JsonRpcId,
    params: Record<string, unknown>,
    user?: RequestUser | null,
    ip?: string,
  ): Promise<JsonRpcResponse> {
    const rawToolName =
      typeof params.name === "string" ? params.name.trim() : "";
    if (!rawToolName) {
      return buildJsonRpcError(
        requestId,
        JSONRPC_ERROR_CODES.INVALID_PARAMS,
        'tools/call requires a non-empty string "params.name".',
      );
    }

    let rawArgs: Record<string, unknown> = {};
    if (params.arguments !== undefined && params.arguments !== null) {
      if (!isPlainObject(params.arguments)) {
        return buildJsonRpcError(
          requestId,
          JSONRPC_ERROR_CODES.INVALID_PARAMS,
          'tools/call "params.arguments" must be a JSON object when provided.',
        );
      }
      rawArgs = params.arguments;
    }

    // 1. 紧急停机闸检查（全局 + 可选项目作用域）
    if (this.killSwitchService) {
      const verdict = await this.killSwitchService.checkRuntimeAllowed(
        profile.projectId,
      );
      if (!verdict.allowed) {
        await this.writeAudit({
          ...resolveAuditActor(user, ip),
          action: MCP_HUB_AUDIT_ACTIONS.toolCall,
          resource: MCP_HUB_AUDIT_RESOURCE,
          resourceId: profile.id,
          detail: {
            profileSlug: profile.slug,
            toolName: rawToolName,
            reason: "kill_switch_active",
            scope: verdict.scope ?? "global",
          },
          result: "failure",
        });
        return buildJsonRpcError(
          requestId,
          JSONRPC_ERROR_CODES.KILL_SWITCH_ACTIVE,
          "Tool invocation blocked by emergency kill switch.",
          {
            scope: verdict.scope ?? "global",
            reason: scrubHubText(
              verdict.reason ?? "Emergency kill switch active",
              300,
            ),
            pausedAt: verdict.pausedAt ?? null,
          },
        );
      }
    }

    const servers = await this.loadEnabledProjectionServers();
    const projection = projectHubTools(servers, profile);

    // 2. 渐进发现元工具：BM25 检索 `search_hub_tools`
    if (rawToolName === MCP_HUB_META_TOOL_SEARCH) {
      const query =
        typeof rawArgs.query === "string" ? rawArgs.query.trim() : "";
      if (!query) {
        return buildJsonRpcError(
          requestId,
          JSONRPC_ERROR_CODES.INVALID_PARAMS,
          'search_hub_tools requires a non-empty string "query" argument.',
        );
      }
      const limit =
        typeof rawArgs.limit === "number" && Number.isFinite(rawArgs.limit)
          ? rawArgs.limit
          : undefined;
      const bm25 = searchProjectedHubToolsBm25(projection.tools, query, limit);
      const payload = deepScrubHubValue({
        query: bm25.query,
        totalIndexed: bm25.totalIndexed,
        nearestSuggestion: bm25.nearestSuggestion,
        matches: bm25.matches.map((m) => ({
          name: m.name,
          serverId: m.serverId,
          score: m.score,
          matchedTokens: m.matchedTokens,
          description: m.description,
          inputSchema: m.inputSchema,
        })),
      });

      await this.writeAudit({
        ...resolveAuditActor(user, ip),
        action: MCP_HUB_AUDIT_ACTIONS.toolCall,
        resource: MCP_HUB_AUDIT_RESOURCE,
        resourceId: profile.id,
        detail: {
          profileSlug: profile.slug,
          toolName: MCP_HUB_META_TOOL_SEARCH,
          queryPreview: scrubHubText(query, 120),
          matchCount: bm25.matches.length,
          totalIndexed: bm25.totalIndexed,
        },
        result: "success",
      });

      return buildJsonRpcSuccess(requestId, {
        content: [{ type: "text", text: JSON.stringify(payload) }],
        isError: false,
      });
    }

    // 3. 渐进发现元工具：受控代调 `call_hub_tool`
    if (rawToolName === MCP_HUB_META_TOOL_CALL) {
      const targetName =
        typeof rawArgs.name === "string" ? rawArgs.name.trim() : "";
      if (!targetName) {
        return buildJsonRpcError(
          requestId,
          JSONRPC_ERROR_CODES.INVALID_PARAMS,
          'call_hub_tool requires a non-empty string "name" argument.',
        );
      }
      if (
        targetName === MCP_HUB_META_TOOL_CALL ||
        targetName === MCP_HUB_META_TOOL_SEARCH
      ) {
        return buildJsonRpcError(
          requestId,
          JSONRPC_ERROR_CODES.INVALID_PARAMS,
          `call_hub_tool cannot recursively invoke meta-tool "${targetName}".`,
        );
      }
      let targetArgs: Record<string, unknown> = {};
      if (rawArgs.arguments !== undefined && rawArgs.arguments !== null) {
        if (!isPlainObject(rawArgs.arguments)) {
          return buildJsonRpcError(
            requestId,
            JSONRPC_ERROR_CODES.INVALID_PARAMS,
            'call_hub_tool "arguments" must be a JSON object when provided.',
          );
        }
        targetArgs = rawArgs.arguments;
      }

      return this.executeGovernedUpstreamTool({
        profile,
        projection,
        namespacedName: targetName,
        args: targetArgs,
        requestId,
        viaMetaTool: true,
        user,
        ip,
      });
    }

    // 4. 直接按 `<serverSlug>__<toolName>` 调用受控上游工具
    return this.executeGovernedUpstreamTool({
      profile,
      projection,
      namespacedName: rawToolName,
      args: rawArgs,
      requestId,
      viaMetaTool: false,
      user,
      ip,
    });
  }

  private async executeGovernedUpstreamTool(input: {
    profile: McpHubProfile;
    projection: HubToolProjectionResult;
    namespacedName: string;
    args: Record<string, unknown>;
    requestId: JsonRpcId;
    viaMetaTool: boolean;
    user?: RequestUser | null;
    ip?: string;
  }): Promise<JsonRpcResponse> {
    const {
      profile,
      projection,
      namespacedName,
      args,
      requestId,
      viaMetaTool,
      user,
      ip,
    } = input;

    const target = projection.byNamespacedName.get(namespacedName);
    if (!target || (profile.readOnlyOnly && !target.readOnly)) {
      await this.writeAudit({
        ...resolveAuditActor(user, ip),
        action: MCP_HUB_AUDIT_ACTIONS.toolCall,
        resource: MCP_HUB_AUDIT_RESOURCE,
        resourceId: profile.id,
        detail: {
          profileSlug: profile.slug,
          namespacedTool: scrubHubText(namespacedName, 160),
          viaMetaTool,
          reason: "tool_forbidden_by_profile",
        },
        result: "failure",
      });
      return buildJsonRpcError(
        requestId,
        JSONRPC_ERROR_CODES.TOOL_FORBIDDEN,
        `Tool "${scrubHubText(namespacedName, 120)}" is not permitted by profile "${profile.slug}".`,
      );
    }

    if (isApiKeyUser(user) && user.scope === "readonly" && !target.readOnly) {
      await this.writeAudit({
        ...resolveAuditActor(user, ip),
        action: MCP_HUB_AUDIT_ACTIONS.toolCall,
        resource: MCP_HUB_AUDIT_RESOURCE,
        resourceId: profile.id,
        detail: {
          profileSlug: profile.slug,
          namespacedTool: target.namespacedName,
          viaMetaTool,
          reason: "api_key_readonly_scope_denied",
        },
        result: "failure",
      });
      return buildJsonRpcError(
        requestId,
        JSONRPC_ERROR_CODES.SCOPE_FORBIDDEN,
        `API key with scope "readonly" cannot invoke mutating tool "${scrubHubText(target.namespacedName, 120)}".`,
      );
    }

    if (!this.mcpClientService) {
      return buildJsonRpcError(
        requestId,
        JSONRPC_ERROR_CODES.UPSTREAM_FAILED,
        "Downstream MCP client gateway service is unavailable.",
      );
    }

    const actorUserId = resolveActorUserId(user);
    const subject: McpCallSubject | undefined = actorUserId
      ? { subjectKind: "user", subjectId: String(actorUserId) }
      : undefined;

    const startedAt = Date.now();
    try {
      const upstream = await this.mcpClientService.callAgentTool(
        target.serverId,
        target.toolName,
        args,
        subject,
      );
      const scrubbedContent = sanitizeSecrets(upstream.content ?? "");
      const durationMs = Math.max(0, Date.now() - startedAt);

      await this.writeAudit({
        ...resolveAuditActor(user, ip),
        action: MCP_HUB_AUDIT_ACTIONS.toolCall,
        resource: MCP_HUB_AUDIT_RESOURCE,
        resourceId: profile.id,
        detail: {
          profileSlug: profile.slug,
          namespacedTool: target.namespacedName,
          serverId: target.serverId,
          serverSlug: target.serverSlug,
          toolName: target.toolName,
          viaMetaTool,
          isError: upstream.isError,
          truncated: upstream.truncated,
          durationMs,
        },
        result: upstream.isError ? "failure" : "success",
      });

      return buildJsonRpcSuccess(requestId, {
        content: [{ type: "text", text: scrubbedContent }],
        isError: upstream.isError === true,
        _meta: {
          truncated: upstream.truncated === true,
          serverSlug: target.serverSlug,
          toolName: target.toolName,
        },
      });
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : String(err);
      const safeMessage =
        sanitizeSecrets(rawMessage, { maxLength: 500 }) ||
        "Upstream MCP tool invocation failed.";
      const durationMs = Math.max(0, Date.now() - startedAt);

      await this.writeAudit({
        ...resolveAuditActor(user, ip),
        action: MCP_HUB_AUDIT_ACTIONS.toolCall,
        resource: MCP_HUB_AUDIT_RESOURCE,
        resourceId: profile.id,
        detail: {
          profileSlug: profile.slug,
          namespacedTool: target.namespacedName,
          serverId: target.serverId,
          serverSlug: target.serverSlug,
          toolName: target.toolName,
          viaMetaTool,
          durationMs,
          error: safeMessage,
        },
        result: "failure",
      });

      return buildJsonRpcError(
        requestId,
        JSONRPC_ERROR_CODES.UPSTREAM_FAILED,
        `Upstream tool execution failed: ${safeMessage}`,
      );
    }
  }

  // ─── Internal Helpers ───────────────────────────────────────────────────────

  private consumeRpmSlot(
    profileId: string,
    rpmLimit: number,
    nowMs: number,
  ): { allowed: boolean; retryAfterMs: number; currentCount: number } {
    const safeLimit = Math.max(1, Math.trunc(rpmLimit));
    const cutoff = nowMs - RPM_WINDOW_MS;
    const existing = this.rpmBuckets.get(profileId) ?? [];
    const active = existing.filter((ts) => ts > cutoff);

    if (active.length >= safeLimit) {
      this.rpmBuckets.set(profileId, active);
      const oldest = active[0] ?? nowMs;
      const retryAfterMs = Math.max(1, oldest + RPM_WINDOW_MS - nowMs);
      return {
        allowed: false,
        retryAfterMs,
        currentCount: active.length,
      };
    }

    active.push(nowMs);
    this.rpmBuckets.set(profileId, active);

    if (this.rpmBuckets.size > MAX_RPM_TRACKED_PROFILES) {
      for (const [key, list] of this.rpmBuckets.entries()) {
        const fresh = list.filter((ts) => ts > cutoff);
        if (fresh.length === 0) {
          this.rpmBuckets.delete(key);
        } else {
          this.rpmBuckets.set(key, fresh);
        }
        if (this.rpmBuckets.size <= MAX_RPM_TRACKED_PROFILES) break;
      }
    }

    return {
      allowed: true,
      retryAfterMs: 0,
      currentCount: active.length,
    };
  }

  private async requireProfileById(id: string): Promise<McpHubProfile> {
    if (!isUuidShape(id)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "Profile id must be a valid UUID.",
      });
    }
    const row = await this.profileRepo.findOne({ where: { id } });
    if (!row) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `MCP Hub profile "${id}" not found.`,
      });
    }
    return row;
  }

  private async canAccessProject(
    projectId: string | null | undefined,
    user?: RequestUser | null,
  ): Promise<boolean> {
    if (!projectId) return true;
    const caller = resolveCaller(user);
    if (caller.isAdmin) return true;
    if (caller.userId === null) return false;

    const queryFn = this.profileRepo?.manager?.query;
    if (typeof queryFn !== "function") {
      this.logger.warn(
        `[mcp-hub] project_members lookup unavailable (fail-closed) for project=${projectId}`,
      );
      return false;
    }

    try {
      const rows = (await this.profileRepo.manager.query(
        SQL_CHECK_PROJECT_MEMBERSHIP,
        [projectId, caller.userId],
      )) as unknown[];
      return Array.isArray(rows) && rows.length > 0;
    } catch (err) {
      this.logger.warn(
        `[mcp-hub] project_members membership check failed (fail-closed) for project=${projectId}: ${scrubHubText(
          err instanceof Error ? err.message : String(err),
          200,
        )}`,
      );
      return false;
    }
  }

  private async filterProfilesByProjectAccess(
    profiles: McpHubProfile[],
    user?: RequestUser | null,
  ): Promise<McpHubProfile[]> {
    const caller = resolveCaller(user);
    if (caller.isAdmin) return profiles;

    const scopedIds = Array.from(
      new Set(
        profiles
          .map((p) => p.projectId?.trim().toLowerCase() ?? "")
          .filter((id) => id.length > 0),
      ),
    );
    if (scopedIds.length === 0) return profiles;
    if (caller.userId === null) {
      return profiles.filter((p) => !p.projectId);
    }

    const queryFn = this.profileRepo?.manager?.query;
    if (typeof queryFn !== "function") {
      this.logger.warn(
        "[mcp-hub] project_members batch lookup unavailable (fail-closed)",
      );
      return profiles.filter((p) => !p.projectId);
    }

    try {
      const rows = (await this.profileRepo.manager.query(
        SQL_LIST_USER_MEMBER_PROJECTS,
        [caller.userId, scopedIds],
      )) as Array<{ projectId?: unknown; project_id?: unknown }>;
      const allowedProjects = new Set<string>();
      if (Array.isArray(rows)) {
        for (const row of rows) {
          const pid =
            typeof row?.projectId === "string"
              ? row.projectId
              : typeof row?.project_id === "string"
                ? row.project_id
                : "";
          if (pid) allowedProjects.add(pid.trim().toLowerCase());
        }
      }
      return profiles.filter(
        (p) =>
          !p.projectId || allowedProjects.has(p.projectId.trim().toLowerCase()),
      );
    } catch (err) {
      this.logger.warn(
        `[mcp-hub] project_members batch lookup failed (fail-closed): ${scrubHubText(
          err instanceof Error ? err.message : String(err),
          200,
        )}`,
      );
      return profiles.filter((p) => !p.projectId);
    }
  }

  private async loadEnabledProjectionServers(): Promise<
    HubServerProjectionInput[]
  > {
    const rows = await this.serverRepo.find({
      where: { enabled: true },
      order: { name: "ASC" },
    });
    // 严格只投影非密元数据，不读取/透传下游 URL、credentialId 或 oauthConfigJson。
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      enabled: row.enabled,
      status: row.status,
      trustReadOnlyAnnotations: row.trustReadOnlyAnnotations === true,
      toolsCache: row.toolsCache ?? [],
    }));
  }

  private resolveBaseUrl(overrideBaseUrl?: string): string {
    if (typeof overrideBaseUrl === "string" && overrideBaseUrl.trim()) {
      return overrideBaseUrl.trim();
    }
    const configured =
      this.configService?.get<string>("app.publicUrl") ??
      this.configService?.get<string>("PUBLIC_URL") ??
      "";
    return configured.trim() || "http://localhost:3000";
  }

  private toProfileView(
    profile: McpHubProfile,
    projection: HubToolProjectionResult,
    baseUrl: string,
  ): McpHubProfileViewDto {
    return {
      id: profile.id,
      slug: profile.slug,
      name: profile.name,
      description: profile.description ?? null,
      enabled: profile.enabled,
      allowedServerIds: Array.isArray(profile.allowedServerIds)
        ? [...profile.allowedServerIds]
        : [],
      toolAllowGlobs: Array.isArray(profile.toolAllowGlobs)
        ? [...profile.toolAllowGlobs]
        : [],
      toolDenyGlobs: Array.isArray(profile.toolDenyGlobs)
        ? [...profile.toolDenyGlobs]
        : [],
      readOnlyOnly: profile.readOnlyOnly,
      progressiveDiscoveryThreshold: profile.progressiveDiscoveryThreshold,
      rpmLimit: profile.rpmLimit,
      projectId: profile.projectId ?? null,
      createdBy: profile.createdBy ?? null,
      createdAt:
        profile.createdAt instanceof Date
          ? profile.createdAt.toISOString()
          : String(profile.createdAt),
      updatedAt:
        profile.updatedAt instanceof Date
          ? profile.updatedAt.toISOString()
          : String(profile.updatedAt),
      projectedToolCount: projection.stats.visibleToolCount,
      exposedToolCount: projection.stats.exposedToolCount,
      matchedServerCount: projection.stats.matchedEnabledServers,
      progressiveMode: projection.progressiveMode,
      endpointUrl: buildHubEndpointUrl(baseUrl, profile.slug),
    };
  }

  private async writeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        ...payload,
        detail: payload.detail ? deepScrubHubValue(payload.detail) : undefined,
      });
    } catch (err) {
      this.logger.warn(
        `[mcp-hub] audit log write failed for ${payload.action}: ${scrubHubText(
          err instanceof Error ? err.message : String(err),
          200,
        )}`,
      );
    }
  }
}
