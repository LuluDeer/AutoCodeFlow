import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { McpClientServer } from "../../mcp-client/entities/mcp-client-server.entity";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentStep } from "../entities/agent-step.entity";
import { AgentToolCall } from "../entities/agent-tool-call.entity";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import {
  type IndexableToolInput,
  searchToolsBm25,
} from "./bm25-tool-index.util";
import type {
  MicrocompactPreviewDto,
  MicrocompactPreviewResponseDto,
  SearchToolsBm25Dto,
  SearchToolsBm25ResponseDto,
} from "./dto/tool-search-microcompact.dto";
import {
  extractPinnedStepIdsFromContext,
  runLosslessMicrocompact,
} from "./lossless-microcompact.util";

function hasMcpToolReference(
  steps: readonly AgentStep[],
  toolCalls: readonly AgentToolCall[],
): boolean {
  for (const tc of toolCalls) {
    if (
      typeof tc.toolName === "string" &&
      tc.toolName.trim().toLowerCase().startsWith("mcp_")
    ) {
      return true;
    }
  }
  for (const step of steps) {
    if (step.role !== "assistant" || !Array.isArray(step.toolCallsJson)) {
      continue;
    }
    for (const raw of step.toolCallsJson) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const obj = raw as Record<string, unknown>;
      const fn = obj.function as Record<string, unknown> | undefined;
      const name =
        typeof fn?.name === "string"
          ? fn.name
          : typeof obj.name === "string"
            ? obj.name
            : "";
      if (name.trim().toLowerCase().startsWith("mcp_")) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Deferred MCP BM25 tool search & Stage-1 lossless microcompact preview service.
 *
 * Strictly read-only and zero-LLM: never mutates session steps, tool calls, or
 * MCP server rows, and requires no database migrations.
 */
@Injectable()
export class ToolSearchMicrocompactService {
  constructor(
    @InjectRepository(McpClientServer)
    private readonly mcpServersRepo: Repository<McpClientServer>,
    @InjectRepository(AgentSession)
    private readonly sessionsRepo: Repository<AgentSession>,
    @InjectRepository(AgentStep)
    private readonly stepsRepo: Repository<AgentStep>,
    @InjectRepository(AgentToolCall)
    private readonly toolCallsRepo: Repository<AgentToolCall>,
  ) {}

  /**
   * Searches live enabled MCP cached tools (or an inline tool catalog) using
   * the zero-dependency Okapi BM25 inverted index.
   */
  async searchBm25(
    dto: SearchToolsBm25Dto,
  ): Promise<SearchToolsBm25ResponseDto> {
    const serverIdFilter =
      typeof dto.serverId === "string" && dto.serverId.trim().length > 0
        ? dto.serverId.trim()
        : undefined;

    const catalog = Array.isArray(dto.tools)
      ? this.buildInlineCatalog(dto.tools, serverIdFilter)
      : await this.loadLiveMcpCatalog(serverIdFilter);

    return searchToolsBm25(catalog, dto.query ?? "", {
      limit: dto.limit,
    });
  }

  /**
   * Enforces read ownership on `sessionId` and runs a dry-run Stage-1 lossless
   * microcompact pass over the session's persisted steps and tool-call metadata.
   */
  async microcompactPreview(
    sessionId: string,
    dto: MicrocompactPreviewDto = {},
    viewer: AuthUser | null = null,
  ): Promise<MicrocompactPreviewResponseDto> {
    const session = await this.sessionsRepo.findOne({
      where: { id: sessionId },
    });
    if (!session) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }
    assertAgentSessionAccess(viewer, session, { mode: "read" });

    const [steps, toolCalls] = await Promise.all([
      this.stepsRepo.find({
        where: { sessionId },
        order: { seq: "ASC" },
      }),
      this.toolCallsRepo.find({
        where: { sessionId },
        order: { createdAt: "ASC" },
      }),
    ]);

    const pinnedStepIds = [
      ...extractPinnedStepIdsFromContext(session.contextJson),
      ...(Array.isArray(dto.pinnedStepIds) ? dto.pinnedStepIds : []),
    ];

    const readOnlyMcpTools = hasMcpToolReference(steps, toolCalls)
      ? await this.loadTrustedReadOnlyMcpTools()
      : undefined;

    const result = runLosslessMicrocompact(steps, {
      toolCalls,
      pinnedStepIds,
      keepRecentToolResults: dto.keepRecentToolResults,
      minTokenSavings: dto.minTokenSavings,
      readOnlyMcpTools,
    });

    return {
      sessionId,
      totalSteps: result.totalSteps,
      eligibleCount: result.eligibleCount,
      clearedCount: result.clearedCount,
      preservedErrorCount: result.preservedErrorCount,
      preservedPinnedCount: result.preservedPinnedCount,
      estimatedTokensBefore: result.estimatedTokensBefore,
      estimatedTokensAfter: result.estimatedTokensAfter,
      estimatedSavedTokens: result.estimatedSavedTokens,
      meetsThreshold: result.meetsThreshold,
      tombstones: result.tombstones,
    };
  }

  private buildInlineCatalog(
    tools: NonNullable<SearchToolsBm25Dto["tools"]>,
    serverIdFilter: string | undefined,
  ): IndexableToolInput[] {
    const out: IndexableToolInput[] = [];
    for (const tool of tools) {
      const serverId =
        typeof tool.serverId === "string" && tool.serverId.trim().length > 0
          ? tool.serverId.trim()
          : "inline";
      if (serverIdFilter && serverId !== serverIdFilter) {
        continue;
      }
      out.push({
        name: tool.name,
        serverId,
        serverName: tool.serverName ?? null,
        description: tool.description ?? null,
        inputSchema: tool.inputSchema ?? {},
        readOnlyHint: tool.readOnlyHint,
      });
    }
    return out;
  }

  private async loadLiveMcpCatalog(
    serverIdFilter: string | undefined,
  ): Promise<IndexableToolInput[]> {
    // Guard against non-UUID serverId reaching PG UUID column equality filter.
    if (serverIdFilter && !isUuidShape(serverIdFilter)) {
      return [];
    }

    const where = serverIdFilter
      ? { enabled: true, id: serverIdFilter }
      : { enabled: true };
    const servers = await this.mcpServersRepo.find({
      where,
      order: { createdAt: "DESC" },
    });

    const catalog: IndexableToolInput[] = [];
    for (const server of servers) {
      if (!Array.isArray(server.toolsCache)) continue;
      for (const tool of server.toolsCache) {
        if (!tool || typeof tool.name !== "string") continue;
        catalog.push({
          name: tool.name,
          serverId: server.id,
          serverName: server.name,
          description: tool.description ?? null,
          inputSchema: tool.inputSchema ?? {},
          readOnlyHint: tool.readOnlyHint,
        });
      }
    }
    return catalog;
  }

  private async loadTrustedReadOnlyMcpTools(): Promise<Set<string>> {
    const servers = await this.mcpServersRepo.find({
      where: { enabled: true, trustReadOnlyAnnotations: true },
    });
    const readOnlySet = new Set<string>();
    for (const server of servers) {
      if (!Array.isArray(server.toolsCache)) continue;
      const normalizedServer = (server.name ?? "").trim().toLowerCase();
      for (const tool of server.toolsCache) {
        if (!tool || tool.readOnlyHint !== true) continue;
        const normalizedTool = tool.name.trim().toLowerCase();
        if (!normalizedTool) continue;
        readOnlySet.add(normalizedTool);
        readOnlySet.add(`mcp_${normalizedTool}`);
        if (normalizedServer) {
          readOnlySet.add(`mcp_${normalizedServer}_${normalizedTool}`);
          readOnlySet.add(`mcp__${normalizedServer}__${normalizedTool}`);
        }
      }
    }
    return readOnlySet;
  }
}
