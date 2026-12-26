import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../common/utils/cron-guard.util";
import { AuditService } from "../audit/audit.service";
import {
  McpClientServer,
  type McpClientStatus,
} from "./entities/mcp-client-server.entity";
import { McpClientService, type McpCallSubject } from "./mcp-client.service";
import type { McpClientActor } from "./dto/mcp-client.dto";
import type {
  McpCompactToolItemDto,
  McpDriftReportDto,
  McpProbeAllResultDto,
  McpProbeResultDto,
  McpToolDescriptionDto,
  McpToolSearchResultDto,
} from "./dto/mcp-health.dto";
import {
  clampToolSearchLimit,
  computeToolDrift,
  isMcpAuthRequiredError,
  matchesToolQuery,
  summarizeToolDescription,
  tokenizeSearchQuery,
} from "./mcp-health.util";

/** 全局探活的并发上限（防同时大量出站握手打满连接池）。 */
const PROBE_CONCURRENCY = 4;

/** 渐进式工具检索入参。 */
export interface McpToolSearchOptions {
  query?: string;
  serverId?: string;
  readOnlyOnly?: boolean;
  limit?: number;
}

/**
 * W45-8（F5）：入站 MCP 生产连接健康探活、工具漂移检测与渐进式工具发现服务。
 *
 * - 非抛错安全探针 `probeServer` / `probeAllEnabled`：复用 `McpClientService` 的 SSRF 闸、
 *   凭据代取与流式握手/列表逻辑，识别 401/403 置 `authRequired=true`，计算工具清单结构化 diff
 *   （`added` / `removed` / `schemaChanged`），有漂移时记审计与 warn 日志。
 * - 渐进式发现 `searchCachedTools` / `describeCachedTool`：先按关键词/只读过滤返回紧凑单行清单，
 *   按需再展开单个工具的完整 JSON Schema，避免 150+ 工具一次倾倒截断上下文。
 */
@Injectable()
export class McpHealthMonitorService {
  private readonly logger = new Logger(McpHealthMonitorService.name);

  constructor(
    @InjectRepository(McpClientServer)
    private readonly repo: Repository<McpClientServer>,
    private readonly mcpClientService: McpClientService,
    @Optional()
    private readonly auditService: AuditService | null = null,
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
  ) {}

  /** 每 10 分钟后台巡检已启用的 MCP 服务器（仅 Cron Leader 执行，外裹 guardedCron 异常闸）。 */
  @Cron("*/10 * * * *")
  async scheduledHealthProbe(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) {
      this.logger.debug("mcp health probe skipped: not the cron leader");
      return;
    }
    await guardedCron("mcp-client.healthProbe", this.logger, () =>
      this.probeAllEnabled(),
    );
  }

  /**
   * 单台 MCP 服务器安全探活并检测工具漂移。
   * - 服务器不存在时抛 `MCP_CLIENT_NOT_FOUND`（404）；
   * - 其余网络 / SSRF / 鉴权 / 协议错误一律内部捕获落库并返回 `{ ok: false }`，不向外抛错。
   */
  async probeServer(
    serverId: string,
    actor?: McpClientActor,
  ): Promise<McpProbeResultDto> {
    const row = await this.repo.findOneBy({ id: serverId });
    if (!row) {
      throw new AppError(ErrorCode.MCP_CLIENT_NOT_FOUND, { id: serverId });
    }
    return this.probeEntity(row, actor);
  }

  /**
   * 批量探活全部已启用的 MCP 服务器并返回汇总健康报告。
   * 单台失败不中断其余服务器。
   */
  async probeAllEnabled(actor?: McpClientActor): Promise<McpProbeAllResultDto> {
    const rows = await this.repo.find({
      where: { enabled: true },
      order: { createdAt: "DESC" },
    });

    const results: McpProbeResultDto[] = [];
    for (let i = 0; i < rows.length; i += PROBE_CONCURRENCY) {
      const batch = rows.slice(i, i + PROBE_CONCURRENCY);
      const batchResults = await Promise.all(
        batch.map((row) => this.probeEntity(row, actor)),
      );
      results.push(...batchResults);
    }

    let healthy = 0;
    let unhealthy = 0;
    let authRequiredCount = 0;
    let driftedCount = 0;
    for (const item of results) {
      if (item.ok) healthy += 1;
      else unhealthy += 1;
      if (item.authRequired) authRequiredCount += 1;
      if (item.ok && item.drift?.hasDrift) driftedCount += 1;
    }

    return {
      probedAt: new Date().toISOString(),
      total: results.length,
      healthy,
      unhealthy,
      authRequiredCount,
      driftedCount,
      results,
    };
  }

  /** 查看单台 MCP 服务器最近一次探活的工具漂移报告。 */
  async getDriftReport(serverId: string): Promise<McpDriftReportDto> {
    const row = await this.repo.findOneBy({ id: serverId });
    if (!row) {
      throw new AppError(ErrorCode.MCP_CLIENT_NOT_FOUND, { id: serverId });
    }
    return {
      serverId: row.id,
      serverName: row.name,
      status: row.status,
      enabled: row.enabled,
      authRequired: row.authRequired === true,
      lastProbeAt: row.lastProbeAt ?? null,
      lastProbeLatencyMs: row.lastProbeLatencyMs ?? null,
      toolCount: row.toolCount,
      toolsHash: row.toolsHash ?? null,
      drift: row.lastDriftSummary ?? null,
    };
  }

  /**
   * 渐进式工具发现（第一步）：检索已启用服务器的缓存工具，仅返回紧凑单行摘要，不含完整 `inputSchema`。
   */
  async searchCachedTools(
    opts: McpToolSearchOptions = {},
  ): Promise<McpToolSearchResultDto> {
    const limit = clampToolSearchLimit(opts.limit);
    const tokens = tokenizeSearchQuery(opts.query);
    const where = opts.serverId
      ? { enabled: true, id: opts.serverId }
      : { enabled: true };
    const rows = await this.repo.find({
      where,
      order: { createdAt: "DESC" },
    });

    const matched: McpCompactToolItemDto[] = [];
    for (const row of rows) {
      const cache = Array.isArray(row.toolsCache) ? row.toolsCache : [];
      for (const tool of cache) {
        const readOnlyHint = tool.readOnlyHint === true;
        if (opts.readOnlyOnly === true && !readOnlyHint) continue;
        if (!matchesToolQuery(tokens, row.name, tool)) continue;
        matched.push({
          serverId: row.id,
          serverName: row.name,
          name: tool.name,
          description: summarizeToolDescription(tool.description),
          readOnlyHint,
          trustedReadOnly:
            row.trustReadOnlyAnnotations === true && readOnlyHint,
        });
      }
    }

    return {
      items: matched.slice(0, limit),
      total: matched.length,
      truncated: matched.length > limit,
    };
  }

  /**
   * 渐进式工具发现（第二步）：按需获取单个缓存工具的完整描述与 `inputSchema`。
   */
  async describeCachedTool(
    serverId: string,
    toolName: string,
  ): Promise<McpToolDescriptionDto> {
    const row = await this.repo.findOneBy({ id: serverId });
    if (!row) {
      throw new AppError(ErrorCode.MCP_CLIENT_NOT_FOUND, { id: serverId });
    }
    if (!row.enabled) {
      throw new AppError(ErrorCode.MCP_CLIENT_DISABLED, { name: row.name });
    }
    const cache = Array.isArray(row.toolsCache) ? row.toolsCache : [];
    const tool = cache.find((t) => t.name === toolName);
    if (!tool) {
      throw new AppError(ErrorCode.MCP_CLIENT_TOOL_NOT_FOUND, {
        serverId: row.id,
        toolName,
      });
    }
    const readOnlyHint = tool.readOnlyHint === true;
    const trustReadOnlyAnnotations = row.trustReadOnlyAnnotations === true;
    return {
      serverId: row.id,
      serverName: row.name,
      status: row.status,
      trustReadOnlyAnnotations,
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      readOnlyHint,
      trustedReadOnly: trustReadOnlyAnnotations && readOnlyHint,
    };
  }

  // ───────────────────────── 内部实现 ─────────────────────────

  private async probeEntity(
    row: McpClientServer,
    actor?: McpClientActor,
  ): Promise<McpProbeResultDto> {
    const startedAt = Date.now();
    const subject: McpCallSubject | undefined = actor?.userId
      ? { subjectKind: "user", subjectId: String(actor.userId) }
      : undefined;

    try {
      const { tools, toolsHash } = await this.mcpClientService.fetchRemoteTools(
        row,
        subject,
      );
      const probedAt = new Date();
      const latencyMs = Math.max(0, Date.now() - startedAt);
      const drift = computeToolDrift({
        previousTools: Array.isArray(row.toolsCache) ? row.toolsCache : [],
        nextTools: tools,
        previousHash: row.toolsHash ?? null,
        currentHash: toolsHash,
        detectedAt: probedAt,
      });

      await this.repo.update(
        { id: row.id },
        {
          status: "connected" as McpClientStatus,
          lastConnectedAt: probedAt,
          lastError: null,
          lastProbeAt: probedAt,
          lastProbeLatencyMs: latencyMs,
          lastDriftSummary: drift as never,
          authRequired: false,
          toolCount: tools.length,
          toolsHash,
          toolsCache: tools as never,
        },
      );

      if (drift.hasDrift) {
        this.logger.warn(
          `MCP tool drift detected: server=${row.name} (${row.id}) added=${drift.added.length} removed=${drift.removed.length} schemaChanged=${drift.schemaChanged.length}`,
        );
        await this.recordDriftAudit(row, drift, actor);
      }

      return {
        serverId: row.id,
        serverName: row.name,
        ok: true,
        status: "connected",
        probedAt: probedAt.toISOString(),
        latencyMs,
        authRequired: false,
        toolCount: tools.length,
        drift,
        lastError: null,
      };
    } catch (err) {
      const probedAt = new Date();
      const latencyMs = Math.max(0, Date.now() - startedAt);
      const message = this.mcpClientService.formatErrorMessage(err);
      const authRequired = isMcpAuthRequiredError(err)
        ? true
        : row.authRequired === true;

      try {
        await this.repo.update(
          { id: row.id },
          {
            status: "error" as McpClientStatus,
            lastError: message,
            lastProbeAt: probedAt,
            lastProbeLatencyMs: latencyMs,
            authRequired,
          },
        );
      } catch (persistErr) {
        this.logger.error(
          `Failed to persist probe error state for MCP server ${row.id}: ${
            persistErr instanceof Error
              ? persistErr.message
              : String(persistErr)
          }`,
        );
      }

      this.logger.warn(
        `MCP probe failed: server=${row.name} (${row.id}) authRequired=${authRequired} latencyMs=${latencyMs} err=${message}`,
      );

      return {
        serverId: row.id,
        serverName: row.name,
        ok: false,
        status: "error",
        probedAt: probedAt.toISOString(),
        latencyMs,
        authRequired,
        toolCount:
          row.toolCount ??
          (Array.isArray(row.toolsCache) ? row.toolsCache.length : 0),
        drift: row.lastDriftSummary ?? null,
        lastError: message,
      };
    }
  }

  private async recordDriftAudit(
    row: McpClientServer,
    drift: ReturnType<typeof computeToolDrift>,
    actor?: McpClientActor,
  ): Promise<void> {
    if (!this.auditService) return;
    try {
      await this.auditService.log({
        userId: actor?.userId,
        username: actor?.username ?? "system:mcp-probe",
        action: "mcp_server.tools_drift_detected",
        resource: "mcp_client_server",
        resourceId: row.id,
        ip: actor?.ip ?? undefined,
        result: "success",
        detail: {
          serverName: row.name,
          added: drift.added,
          removed: drift.removed,
          schemaChanged: drift.schemaChanged.map((item) => item.name),
          previousCount: drift.previousCount,
          currentCount: drift.currentCount,
          previousHash: drift.previousHash,
          currentHash: drift.currentHash,
        },
      });
    } catch (auditErr) {
      this.logger.warn(
        `Failed to write MCP drift audit log for server ${row.id}: ${
          auditErr instanceof Error ? auditErr.message : String(auditErr)
        }`,
      );
    }
  }
}
