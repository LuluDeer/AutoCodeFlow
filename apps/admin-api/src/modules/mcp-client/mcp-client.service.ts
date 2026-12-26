import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { createHash } from "node:crypto";
import { RuntimeSecretScrubber } from "../../common/utils/runtime-secret-scrubber.util";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { paginate } from "../../common/dto/pagination.dto";
import { SystemConfigService } from "../config/config.service";
import { escapeLikePattern } from "../audit/audit.service";
import { UserCredentialsService } from "../user-credentials/user-credentials.service";
import type { GrantSubjectKind } from "../user-credentials/entities/credential-grant.entity";
import {
  McpClientServer,
  type McpCachedTool,
  type McpClientStatus,
} from "./entities/mcp-client-server.entity";
import {
  validateMcpServerUrl,
  validateStaticHeaders,
} from "./mcp-client.ssrf.util";
import { handshake, postJsonRpc } from "./mcp-client.transport";
import {
  isMcpAuthRequiredError,
  matchesToolQuery,
  sanitizeOAuthConfig,
  tokenizeSearchQuery,
} from "./mcp-health.util";
import {
  MCP_CALL_INPUT_MAX_BYTES,
  MCP_CALL_RESULT_MAX_BYTES,
  MCP_LISTING_MAX_BYTES,
  MCP_LAST_ERROR_MAX_CHARS,
  MCP_MAX_LIST_PAGES,
  MCP_TOKEN_CONFIG_KEY_PREFIX,
} from "./mcp-client.constants";
import { McpOAuthService, mcpOAuthConfigKey } from "./mcp-oauth.service";
import type {
  CreateMcpClientDto,
  McpClientActor,
  McpClientListInput,
  UpdateMcpClientDto,
} from "./dto/mcp-client.dto";

/**
 * R40-W2：入站 MCP 客户端服务。
 *
 * 职责：服务器登记 CRUD、secret（Bearer Token）存取、握手 + 工具清单缓存、
 * Agent 桥接工具的数据面。传输细节在 `mcp-client.transport.ts`，SSRF 判定在
 * `mcp-client.ssrf.util.ts`，本类只做编排与持久化。
 *
 * ## 安全不变量
 *
 * - Token 明文只经 `SystemConfigService` 存 `isSecret:true` 配置项；任何视图只见
 *   `hasToken: boolean`，明文不进错误文案 / 日志 / 响应。
 * - 每次 connect / list / call 前都重跑 SSRF 校验（首跳 URL）。
 * - 远端工具清单、返回文本都有字节上限，防塞爆 Agent 上下文。
 */

/** 配置项键：token 与静态 headers（headers 非 secret，但同样走配置表，避免实体加列）。 */
const tokenKey = (id: string) => `${MCP_TOKEN_CONFIG_KEY_PREFIX}${id}.token`;
const headersKey = (id: string) =>
  `${MCP_TOKEN_CONFIG_KEY_PREFIX}${id}.headers`;

/** 凭据代取的授权主体（桥接工具侧由会话上下文补齐；管理面取当前登录用户）。 */
export interface McpCallSubject {
  subjectKind: GrantSubjectKind;
  subjectId: string;
}

/** 从绝对 URL 提取 `host:port` 供凭据白名单逐字比较（白名单不收路径/查询串）。 */
function hostOfUrl(rawUrl: string): string {
  try {
    return new URL(rawUrl).host;
  } catch {
    return rawUrl;
  }
}

/** 从解密凭据 payload 里取 Bearer 叶子（多命名口径兼容；取不到返回 null）。 */
function bearerFromPayload(payload: Record<string, string>): string | null {
  return (
    payload.accessToken ??
    payload.token ??
    payload.apiKey ??
    payload.key ??
    payload.password ??
    null
  );
}

/** 工具清单缓存的单条截断上限（描述/schema 落库前封顶）。 */
const MAX_DESC_CHARS = 4000;
const MAX_SCHEMA_BYTES = 16_000;

/** `***` / 空串 哨兵：不改动既有 token。 */
const TOKEN_UNCHANGED_SENTINEL = "***";

@Injectable()
export class McpClientService {
  private readonly logger = new Logger("McpClientService");

  constructor(
    @InjectRepository(McpClientServer)
    private readonly repo: Repository<McpClientServer>,
    // 既有 spec 不提供该 provider 时为 null（@Optional 姿态同 config/artifacts），
    // 缺席路径只在管理面 CRUD 上旁路 secret 存取；Agent 调用面在装配完整时才可达。
    @Optional()
    private readonly configService: SystemConfigService | null = null,
    // W3-1 凭据受控代取：@Optional 缺席时，绑定凭据的服务器在调用面 fail-closed。
    @Optional()
    private readonly credentialsService: UserCredentialsService | null = null,
    // 交互式 OAuth 2.1 + PKCE 令牌服务：@Optional 缺席时回落既有静态 token 路径。
    @Optional()
    private readonly oauthService: McpOAuthService | null = null,
  ) {}

  // ───────────────────────── 读面 ─────────────────────────

  /** 分页列出服务器（脱敏读面）。 */
  async list(input: McpClientListInput) {
    const qb = this.repo.createQueryBuilder("m").orderBy("m.createdAt", "DESC");
    if (input.status)
      qb.andWhere("m.status = :status", { status: input.status });
    if (input.name) {
      qb.andWhere("m.name ILIKE :name", {
        name: `%${escapeLikePattern(input.name)}%`,
      });
    }
    const [rows, total] = await qb
      .skip((input.page - 1) * input.pageSize)
      .take(input.pageSize)
      .getManyAndCount();
    const views = await Promise.all(rows.map((row) => this.toView(row)));
    return paginate(views, total, input.page, input.pageSize);
  }

  /** 按 id 取实体；不存在抛 `MCP_CLIENT_NOT_FOUND`。 */
  async getEntity(id: string): Promise<McpClientServer> {
    const row = await this.repo.findOneBy({ id });
    if (!row) throw new AppError(ErrorCode.MCP_CLIENT_NOT_FOUND, { id });
    return row;
  }

  /** 取脱敏视图（含 `hasToken`，不含明文）。 */
  async getView(id: string) {
    return this.toView(await this.getEntity(id));
  }

  // ───────────────────────── 写面 ─────────────────────────

  async create(dto: CreateMcpClientDto, actor: McpClientActor) {
    const trimmedName = dto.name.trim();
    await this.assertNameAvailable(trimmedName);
    // SSRF 校验在落库前跑一次（connect/call 前还会再跑）。
    await validateMcpServerUrl(
      dto.url.trim(),
      dto.allowPrivateNetwork === true,
    );

    const existing = await this.repo.findOneBy({ name: trimmedName });
    if (existing) {
      throw new AppError(ErrorCode.MCP_CLIENT_NAME_CONFLICT, {
        name: trimmedName,
      });
    }

    this.assertNoAuthConflict(dto.bearerToken, dto.credentialId);
    await this.assertCredentialBindable(dto.credentialId);

    const headers = validateStaticHeaders(dto.headers);
    const oauthConfigJson = sanitizeOAuthConfig(dto.oauthConfigJson);
    const entity = this.repo.create({
      name: trimmedName,
      url: dto.url.trim(),
      enabled: dto.enabled !== false,
      allowPrivateNetwork: dto.allowPrivateNetwork === true,
      trustReadOnlyAnnotations: dto.trustReadOnlyAnnotations === true,
      authRequired: false,
      oauthConfigJson,
      status: "disconnected",
      toolCount: 0,
      toolsCache: [],
      credentialId: dto.credentialId ?? null,
      createdBy: actor.userId,
    });
    // adr-026-exempt: 新建实体 INSERT（新主键首次落库），不覆盖任何既有行状态
    const saved = await this.repo.save(entity);

    if (dto.bearerToken && dto.bearerToken !== TOKEN_UNCHANGED_SENTINEL) {
      await this.saveToken(saved.id, dto.bearerToken);
    }
    await this.saveHeaders(saved.id, headers);
    return this.toView(saved);
  }

  async update(id: string, dto: UpdateMcpClientDto, _actor: McpClientActor) {
    const row = await this.getEntity(id);
    const next = { ...row };

    this.assertNoAuthConflict(dto.bearerToken, dto.credentialId);
    if (dto.credentialId !== undefined) {
      await this.assertCredentialBindable(dto.credentialId);
      next.credentialId = dto.credentialId;
    }

    if (dto.name !== undefined) {
      const trimmed = dto.name.trim();
      await this.assertNameAvailable(trimmed, id);
      next.name = trimmed;
    }
    if (dto.url !== undefined) {
      const allowPrivate = dto.allowPrivateNetwork ?? row.allowPrivateNetwork;
      await validateMcpServerUrl(dto.url.trim(), allowPrivate);
      next.url = dto.url.trim();
    }
    if (dto.enabled !== undefined) next.enabled = dto.enabled;
    if (dto.trustReadOnlyAnnotations !== undefined) {
      next.trustReadOnlyAnnotations = dto.trustReadOnlyAnnotations;
    }
    if (dto.oauthConfigJson !== undefined) {
      next.oauthConfigJson = sanitizeOAuthConfig(dto.oauthConfigJson);
    }
    if (dto.allowPrivateNetwork !== undefined) {
      next.allowPrivateNetwork = dto.allowPrivateNetwork;
      // 开关变化后，已缓存的出站姿态需重连确认；状态回落 disconnected。
      next.status = "disconnected";
      next.lastError = null;
    }
    if (dto.headers !== undefined) {
      await this.saveHeaders(id, validateStaticHeaders(dto.headers));
    }
    if (
      dto.bearerToken !== undefined &&
      dto.bearerToken !== "" &&
      dto.bearerToken !== TOKEN_UNCHANGED_SENTINEL
    ) {
      await this.saveToken(id, dto.bearerToken);
    }

    const saved = await this.repo.save({ ...row, ...next });
    return this.toView(saved);
  }

  async remove(id: string): Promise<void> {
    const row = await this.getEntity(id);
    await this.repo.remove(row);
    await this.removeSecret(id);
  }

  // ───────────────────────── 连接 / 诊断 ─────────────────────────

  /**
   * 测试连接并刷新工具清单缓存。失败落 `status=error` 与脱敏 `lastError`，
   * 同时返回结构化结果供 UI 展示；不抛错（成功/失败都以结果体返回）。
   */
  async connect(
    id: string,
    subject?: McpCallSubject,
  ): Promise<{
    ok: boolean;
    status: McpClientStatus;
    tools: McpCachedTool[];
    toolCount: number;
    lastError: string | null;
  }> {
    const row = await this.getEntity(id);
    await validateMcpServerUrl(row.url, row.allowPrivateNetwork);
    const { bearerToken, staticHeaders } = await this.loadCredentials(
      row,
      subject,
    );

    try {
      const { sessionId } = await handshake(row.url, {
        bearerToken,
        staticHeaders,
      });
      const tools = await this.listTools(row.url, sessionId, {
        bearerToken,
        staticHeaders,
      });
      const hash = this.hashTools(tools);
      row.status = "connected";
      row.lastConnectedAt = new Date();
      row.lastError = null;
      row.authRequired = false;
      row.toolCount = tools.length;
      row.toolsHash = hash;
      row.toolsCache = tools;
      await this.repo.save(row);
      return {
        ok: true,
        status: row.status as McpClientStatus,
        tools,
        toolCount: tools.length,
        lastError: null,
      };
    } catch (err) {
      const message = this.sanitizeError(err);
      row.status = "error";
      row.lastError = message;
      if (isMcpAuthRequiredError(err)) {
        row.authRequired = true;
      }
      await this.repo.save(row);
      this.logger.warn(`connect failed: id=${id} err=${message}`);
      return {
        ok: false,
        status: "error" as McpClientStatus,
        tools: [],
        toolCount: 0,
        lastError: message,
      };
    }
  }

  /**
   * 管理员手动试调工具（走同样 SSRF / 超时 / 大小限制）。
   */
  async invoke(
    id: string,
    toolName: string,
    args: Record<string, unknown> | undefined,
    subject?: McpCallSubject,
  ) {
    const row = await this.getEntity(id);
    this.assertUsable(row);
    await validateMcpServerUrl(row.url, row.allowPrivateNetwork);

    const argsSize = Buffer.byteLength(JSON.stringify(args ?? {}), "utf8");
    if (argsSize > MCP_CALL_INPUT_MAX_BYTES) {
      throw new AppError(ErrorCode.MCP_CLIENT_PAYLOAD_TOO_LARGE, {
        limit: `${MCP_CALL_INPUT_MAX_BYTES} bytes`,
      });
    }

    const cached = this.findCachedTool(row, toolName);
    const { bearerToken, staticHeaders } = await this.loadCredentials(
      row,
      subject,
    );
    let sessionId: string | undefined;
    if (!cached) {
      // 未缓存：允许先刷新一次清单再核对。
      const refreshed = await this.refreshCache(row, subject);
      sessionId = refreshed.sessionId;
      this.assertCached(refreshed.tools, toolName, row.id);
    }

    const { content, isError } = await this.callTool(row, sessionId, {
      bearerToken,
      staticHeaders,
      toolName,
      args: args ?? {},
    });
    const { text, truncated } = this.truncateText(
      content,
      MCP_CALL_RESULT_MAX_BYTES,
    );
    return { ok: true, isError, content: text, truncated };
  }

  /**
   * 复用既有 SSRF 校验、凭据解析、握手与分页 `tools/list` 拉取远端工具清单。
   * 供 `McpHealthMonitorService` 探活与漂移检测复用，保持出站安全姿态单一事实源。
   */
  async fetchRemoteTools(
    row: McpClientServer,
    subject?: McpCallSubject,
  ): Promise<{
    tools: McpCachedTool[];
    toolsHash: string;
    sessionId?: string;
  }> {
    await validateMcpServerUrl(row.url, row.allowPrivateNetwork);
    const { bearerToken, staticHeaders } = await this.loadCredentials(
      row,
      subject,
    );
    const { sessionId } = await handshake(row.url, {
      bearerToken,
      staticHeaders,
    });
    const tools = await this.listTools(row.url, sessionId, {
      bearerToken,
      staticHeaders,
    });
    return {
      tools,
      toolsHash: this.hashTools(tools),
      sessionId,
    };
  }

  /** 脱敏截断错误文案（与 connect / probe 共用同一口径）。 */
  formatErrorMessage(err: unknown): string {
    return this.sanitizeError(err);
  }

  // ───────────────────────── Agent 桥接数据面 ─────────────────────────

  /**
   * `list_mcp_tools` 桥接：列出 enabled 且有缓存的服务器及其工具。
   * 支持按 `serverId` 和可选 `query` 关键词渐进过滤；描述总字节超 30KB 时截断。
   */
  async listAgentTools(serverId?: string, query?: string) {
    const tokens = tokenizeSearchQuery(query);
    const rows = await this.repo.find({
      where: { enabled: true },
      order: { createdAt: "DESC" },
    });
    const servers = rows
      .filter((r) => !serverId || r.id === serverId)
      .map((r) => {
        const matchedTools = (r.toolsCache ?? []).filter((t) =>
          matchesToolQuery(tokens, r.name, t),
        );
        return {
          serverId: r.id,
          name: r.name,
          status: r.status,
          tools: matchedTools.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            ...(t.readOnlyHint !== undefined
              ? { readOnlyHint: t.readOnlyHint }
              : {}),
          })),
        };
      })
      .filter((s) => s.tools.length > 0);

    // 总字节封顶；超出按服务器顺序截断。
    let budget = MCP_LISTING_MAX_BYTES;
    const trimmed = servers.map((s) => {
      const bytes = Buffer.byteLength(JSON.stringify(s.tools), "utf8");
      if (bytes <= budget) {
        budget -= bytes;
        return s;
      }
      const kept: typeof s.tools = [];
      for (const t of s.tools) {
        const b = Buffer.byteLength(JSON.stringify(t), "utf8");
        if (b > budget) break;
        kept.push(t);
        budget -= b;
      }
      return { ...s, tools: kept, truncated: true as const };
    });
    return { servers: trimmed, listingMaxBytes: MCP_LISTING_MAX_BYTES };
  }

  /**
   * `call_mcp_tool` 桥接：核对 enabled + 缓存存在（缺失先刷新一次），再调远端。
   * 抛错语义：未知 server / 未缓存工具 / 载荷超限 / 远端错误分别带稳定错误码。
   */
  async callAgentTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
    subject?: McpCallSubject,
  ): Promise<{ content: string; isError: boolean; truncated: boolean }> {
    const row = await this.getEntity(serverId);
    this.assertUsable(row);
    await validateMcpServerUrl(row.url, row.allowPrivateNetwork);

    const argsSize = Buffer.byteLength(JSON.stringify(args ?? {}), "utf8");
    if (argsSize > MCP_CALL_INPUT_MAX_BYTES) {
      throw new AppError(ErrorCode.MCP_CLIENT_PAYLOAD_TOO_LARGE, {
        limit: `${MCP_CALL_INPUT_MAX_BYTES} bytes`,
      });
    }

    const { bearerToken, staticHeaders } = await this.loadCredentials(
      row,
      subject,
    );
    let sessionId: string | undefined;
    if (!this.findCachedTool(row, toolName)) {
      const refreshed = await this.refreshCache(row, subject);
      sessionId = refreshed.sessionId;
      this.assertCached(refreshed.tools, toolName, row.id);
    }
    const { content, isError } = await this.callTool(row, sessionId, {
      bearerToken,
      staticHeaders,
      toolName,
      args: args ?? {},
    });
    const { text, truncated } = this.truncateText(
      content,
      MCP_CALL_RESULT_MAX_BYTES,
    );
    return { content: text, isError, truncated };
  }

  // ───────────────────────── 内部 ─────────────────────────

  private async assertNameAvailable(name: string, excludeId?: string) {
    const row = await this.repo.findOneBy({ name });
    if (row && row.id !== excludeId) {
      throw new AppError(ErrorCode.MCP_CLIENT_NAME_CONFLICT, { name });
    }
  }

  private assertUsable(row: McpClientServer) {
    if (!row.enabled) {
      throw new AppError(ErrorCode.MCP_CLIENT_DISABLED, { name: row.name });
    }
  }

  private findCachedTool(
    row: McpClientServer,
    toolName: string,
  ): McpCachedTool | undefined {
    return row.toolsCache.find((t) => t.name === toolName);
  }

  private assertCached(
    tools: McpCachedTool[],
    toolName: string,
    serverId: string,
  ) {
    if (!tools.some((t) => t.name === toolName)) {
      throw new AppError(ErrorCode.MCP_CLIENT_TOOL_NOT_FOUND, {
        serverId,
        toolName,
      });
    }
  }

  /** 握手 + 分页拉取 tools/list（最多 5 页防循环）。 */
  private async listTools(
    url: string,
    sessionId: string | undefined,
    headers: {
      bearerToken?: string | null;
      staticHeaders?: Record<string, string>;
    },
  ): Promise<McpCachedTool[]> {
    const tools: McpCachedTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MCP_MAX_LIST_PAGES; page += 1) {
      const params: Record<string, unknown> = {};
      if (cursor) params.cursor = cursor;
      const res = await postJsonRpc(url, headers, {
        method: "tools/list",
        sessionId,
        params,
      });
      const result = (res.result ?? {}) as {
        tools?: unknown[];
        nextCursor?: string | null;
      };
      for (const raw of result.tools ?? []) {
        const normalized = this.normalizeTool(raw);
        if (normalized) tools.push(normalized);
      }
      cursor = result.nextCursor ?? undefined;
      if (!cursor) break;
    }
    return tools;
  }

  /** 规范化单条工具清单项（描述/schema 截断，防脏数据撑爆缓存）。 */
  private normalizeTool(raw: unknown): McpCachedTool | null {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw))
      return null;
    const r = raw as Record<string, unknown>;
    const name = typeof r.name === "string" ? r.name : "";
    if (!name) return null;
    const description =
      typeof r.description === "string"
        ? r.description.slice(0, MAX_DESC_CHARS)
        : null;
    let inputSchema = (r.inputSchema ?? {}) as Record<string, unknown>;
    const schemaBytes = Buffer.byteLength(JSON.stringify(inputSchema), "utf8");
    if (schemaBytes > MAX_SCHEMA_BYTES) inputSchema = { type: "object" };
    const normalized: McpCachedTool = { name, description, inputSchema };
    const annotations =
      typeof r.annotations === "object" &&
      r.annotations !== null &&
      !Array.isArray(r.annotations)
        ? (r.annotations as Record<string, unknown>)
        : null;
    const rawReadOnly =
      typeof r.readOnlyHint === "boolean"
        ? r.readOnlyHint
        : typeof annotations?.readOnlyHint === "boolean"
          ? annotations.readOnlyHint
          : undefined;
    if (rawReadOnly !== undefined) {
      normalized.readOnlyHint = rawReadOnly;
    }
    return normalized;
  }

  /** 刷新缓存（connect 失败时不落库，只返回本次清单供调用方核对）。 */
  private async refreshCache(
    row: McpClientServer,
    subject?: McpCallSubject,
  ): Promise<{
    tools: McpCachedTool[];
    sessionId?: string;
  }> {
    await validateMcpServerUrl(row.url, row.allowPrivateNetwork);
    const { bearerToken, staticHeaders } = await this.loadCredentials(
      row,
      subject,
    );
    const { sessionId } = await handshake(row.url, {
      bearerToken,
      staticHeaders,
    });
    const tools = await this.listTools(row.url, sessionId, {
      bearerToken,
      staticHeaders,
    });
    row.toolsCache = tools;
    row.toolCount = tools.length;
    row.toolsHash = this.hashTools(tools);
    // adr-026-exempt: MCP 工具列表缓存刷新（toolsCache/toolCount/toolsHash 派生缓存字段），按连接行主键覆盖
    await this.repo.save(row);
    return { tools, sessionId };
  }

  private async callTool(
    row: McpClientServer,
    sessionId: string | undefined,
    opts: {
      bearerToken?: string | null;
      staticHeaders?: Record<string, string>;
      toolName: string;
      args: Record<string, unknown>;
    },
  ): Promise<{ content: string; isError: boolean }> {
    const res = await postJsonRpc(row.url, opts, {
      method: "tools/call",
      sessionId,
      params: { name: opts.toolName, arguments: opts.args },
    });
    const result = (res.result ?? {}) as {
      content?: unknown[];
      isError?: boolean;
    };
    return {
      content: this.extractContent(result.content ?? []),
      isError: result.isError === true,
    };
  }

  /** 从 MCP content 块数组提取文本（非 text 块 JSON.stringify）。 */
  private extractContent(content: unknown[]): string {
    const parts: string[] = [];
    for (const block of content) {
      if (typeof block !== "object" || block === null) {
        parts.push(String(block));
        continue;
      }
      const b = block as Record<string, unknown>;
      if (b.type === "text" && typeof b.text === "string") {
        parts.push(b.text);
      } else {
        parts.push(JSON.stringify(block));
      }
    }
    return parts.join("\n");
  }

  private truncateText(
    text: string,
    maxBytes: number,
  ): { text: string; truncated: boolean } {
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes <= maxBytes) return { text, truncated: false };
    let sliced = Buffer.from(text, "utf8")
      .subarray(0, maxBytes)
      .toString("utf8");
    // 截断可能落在多字节字符中间；回退到上一个完整字符边界。
    sliced = sliced.replace(/[\uD800-\uDBFF]$/, "");
    return { text: sliced, truncated: true };
  }

  private hashTools(tools: McpCachedTool[]): string {
    const payload = tools
      .map(
        (t) =>
          `${t.name}\0${t.description ?? ""}\0${JSON.stringify(t.inputSchema)}`,
      )
      .sort()
      .join("\n");
    return createHash("sha256").update(payload).digest("hex").slice(0, 64);
  }

  private sanitizeError(
    err: unknown,
    scrubber: RuntimeSecretScrubber = new RuntimeSecretScrubber(),
  ): string {
    return scrubber.scrubError(err, { maxLength: MCP_LAST_ERROR_MAX_CHARS });
  }

  // ───────────────────────── secret 存取 ─────────────────────────

  private async saveToken(id: string, token: string): Promise<void> {
    if (!this.configService) return;
    await this.configService.upsert({
      key: tokenKey(id),
      value: token,
      description: "MCP client bearer token (R40-W2)",
      valueType: "string",
      isSecret: true,
    });
  }

  private async saveHeaders(
    id: string,
    headers: Record<string, string>,
  ): Promise<void> {
    if (!this.configService) return;
    await this.configService.upsert({
      key: headersKey(id),
      value: JSON.stringify(headers),
      description: "MCP client static headers (R40-W2)",
      valueType: "json",
      isSecret: false,
    });
  }

  /**
   * 静态 Bearer Token 与凭据绑定互斥（DTO 层之外的服务收口，防两条写路径各漏一道）。
   */
  private assertNoAuthConflict(
    bearerToken: string | undefined,
    credentialId: string | null | undefined,
  ): void {
    const hasStatic = Boolean(
      bearerToken && bearerToken !== TOKEN_UNCHANGED_SENTINEL,
    );
    const hasBound = Boolean(credentialId);
    if (hasStatic && hasBound) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "静态 Bearer Token 与用户凭据绑定不可同时配置（二选一）",
      });
    }
  }

  /** 绑定前校验凭据存在且未撤销；不存在/已撤销同形 422。 */
  private async assertCredentialBindable(
    credentialId: string | null | undefined,
  ): Promise<void> {
    if (!credentialId) return;
    if (!this.credentialsService) {
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {
        reason: "凭据服务未装配",
      });
    }
    await this.credentialsService.getForBinding(credentialId);
  }

  /**
   * 凭据代取入口：
   * - 绑定 `credentialId` → 经 `UserCredentialsService.resolveForSubject` 受控代取
   *   （授权 / 白名单 / SSRF / 自动刷新全部在凭据域内收口）；缺主体、无授权、凭据
   *   失效时直接抛错，**请求不发往目标 server**。
   * - 已完成交互式 OAuth 2.1 授权 → 经 `McpOAuthService.resolveAccessToken` 解密、
   *   校验 `serverFingerprint` 并在临期时经互斥租约自动刷新。
   * - 未绑定 → 既有静态 token / 静态 headers 路径。
   */
  private async loadCredentials(
    row: McpClientServer,
    subject?: McpCallSubject,
  ): Promise<{
    bearerToken: string | null;
    staticHeaders: Record<string, string>;
    source: "static" | "credential" | "oauth" | "none";
  }> {
    if (row.credentialId) {
      if (!subject) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "MCP 服务器绑定了用户凭据，但本次调用缺少授权主体",
        });
      }
      if (!this.credentialsService) {
        throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {
          reason: "凭据服务未装配",
        });
      }
      const resolved = await this.credentialsService.resolveForSubject({
        credentialId: row.credentialId,
        subjectKind: subject.subjectKind,
        subjectId: subject.subjectId,
        host: hostOfUrl(row.url),
        allowPrivateNetwork: row.allowPrivateNetwork,
      });
      const bearer = bearerFromPayload(resolved.payload);
      if (!bearer) {
        throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
          resource: "user_credential",
          credentialId: row.credentialId,
          reason: "missing_bearer_leaf",
        });
      }
      return { bearerToken: bearer, staticHeaders: {}, source: "credential" };
    }

    let staticHeaders: Record<string, string> = {};
    if (this.configService) {
      try {
        const headersCfg = await this.configService.findOne(headersKey(row.id));
        const parsed = JSON.parse(headersCfg.value || "{}") as Record<
          string,
          unknown
        >;
        staticHeaders = Object.fromEntries(
          Object.entries(parsed).filter(([, v]) => typeof v === "string"),
        ) as Record<string, string>;
      } catch {
        staticHeaders = {};
      }
    }

    if (this.oauthService) {
      const oauthToken = await this.oauthService.resolveAccessToken(row);
      if (oauthToken) {
        return {
          bearerToken: oauthToken.accessToken,
          staticHeaders,
          source: "oauth",
        };
      }
    }

    if (!this.configService) {
      return { bearerToken: null, staticHeaders, source: "none" };
    }
    let bearerToken: string | null = null;
    try {
      const tokenCfg = await this.configService.findOne(tokenKey(row.id));
      bearerToken = tokenCfg.value || null;
    } catch {
      bearerToken = null;
    }
    return {
      bearerToken,
      staticHeaders,
      source: bearerToken ? "static" : "none",
    };
  }

  private async removeSecret(id: string): Promise<void> {
    if (!this.configService) return;
    for (const key of [tokenKey(id), headersKey(id), mcpOAuthConfigKey(id)]) {
      try {
        await this.configService.remove(key);
      } catch {
        // 配置项可能本就不存在；删除实体已完成，secret 清理失败不阻断。
      }
    }
  }

  /** 视图脱敏：只回 `hasToken`，不读明文。 */
  private async toView(row: McpClientServer) {
    let hasToken = false;
    if (this.configService) {
      try {
        await this.configService.findOne(tokenKey(row.id));
        hasToken = true;
      } catch {
        hasToken = false;
      }
    }
    if (!hasToken && this.oauthService) {
      hasToken = await this.oauthService.hasStoredOAuthToken(row.id);
    }
    return {
      id: row.id,
      name: row.name,
      url: row.url,
      enabled: row.enabled,
      allowPrivateNetwork: row.allowPrivateNetwork,
      status: row.status,
      lastError: row.lastError,
      lastConnectedAt: row.lastConnectedAt,
      toolCount: row.toolCount,
      toolsHash: row.toolsHash,
      hasToken,
      credentialId: row.credentialId,
      trustReadOnlyAnnotations: row.trustReadOnlyAnnotations === true,
      lastProbeAt: row.lastProbeAt ?? null,
      lastProbeLatencyMs: row.lastProbeLatencyMs ?? null,
      lastDriftSummary: row.lastDriftSummary ?? null,
      authRequired: row.authRequired === true,
      oauthConfigJson: row.oauthConfigJson ?? null,
      toolsCache: row.toolsCache,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
