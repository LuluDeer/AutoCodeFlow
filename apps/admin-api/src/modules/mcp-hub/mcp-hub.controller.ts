import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";
import type { Request, Response } from "express";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  CreateMcpHubProfileDto,
  DeleteMcpHubProfileResponseDto,
  ListMcpHubProfilesQueryDto,
  McpHubJsonRpcRequestDto,
  McpHubProfileListResponseDto,
  McpHubProfileViewDto,
  McpHubToolsPreviewQueryDto,
  McpHubToolsPreviewResponseDto,
  UpdateMcpHubProfileDto,
} from "./dto/mcp-hub.dto";
import { McpHubService } from "./mcp-hub.service";
import type { JsonRpcResponse } from "./mcp-hub.util";

const SAFE_HOST_RE = /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/;

function extractRequestOrigin(req?: Request): string | undefined {
  if (!req) return undefined;
  const rawHost =
    typeof req.get === "function"
      ? req.get("host")
      : typeof req.headers?.host === "string"
        ? req.headers.host
        : undefined;
  const host = typeof rawHost === "string" ? rawHost.trim() : "";
  if (!host || !SAFE_HOST_RE.test(host)) return undefined;

  const rawForwardedProto = req.headers?.["x-forwarded-proto"];
  const forwardedProto =
    typeof rawForwardedProto === "string"
      ? rawForwardedProto.split(",")[0]?.trim().toLowerCase()
      : undefined;
  const proto =
    forwardedProto === "https" || forwardedProto === "http"
      ? forwardedProto
      : req.protocol === "https"
        ? "https"
        : "http";
  return `${proto}://${host}`;
}

/**
 * 受控虚拟 MCP Hub 网关控制器（`/api/mcp-hub`）。
 *
 * 鉴权与路由不变量：
 *  - 类级 `@UseGuards(JwtAuthGuard)`；管理面接口使用显式 `@Roles(...)`；
 *  - `POST /mcp-hub/rpc/:profileSlug` 不挂 `@Roles(...)`，改为 `@WriteGuard("mcp-hub-rpc", { scope: "authenticated" })`，
 *    以便 `acf_` API Key 经 `JwtAuthGuard` 通过后可直达 `McpHubService.handleRpc`（服务内强制 `readonly` scope 门禁与 `project_members` 隔离）；
 *  - 静态路径（`profiles`）严格声明在参数路径（`profiles/:slug/tools-preview`、`profiles/:id`、`rpc/:profileSlug`）之前；
 *  - `POST /mcp-hub/rpc/:profileSlug` 使用 `@Res()` 直出标准 JSON-RPC 2.0 响应体（HTTP 200），
 *    规避 `ResponseInterceptor` 信封包装，确保标准 Streamable-HTTP MCP 客户端开箱兼容。
 */
@ApiTags("MCP Hub 虚拟网关")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("mcp-hub")
export class McpHubController {
  constructor(private readonly mcpHubService: McpHubService) {}

  @Get("profiles")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "列出虚拟 MCP Hub Profiles 及其实时投影工具数与渐进发现状态",
  })
  @ApiOkResponse({ type: McpHubProfileListResponseDto })
  listProfiles(
    @Query() query: ListMcpHubProfilesQueryDto,
    @CurrentUser() user?: RequestUser,
    @Req() req?: Request,
  ): Promise<McpHubProfileListResponseDto> {
    return this.mcpHubService.listProfiles(
      query ?? {},
      extractRequestOrigin(req),
      user,
    );
  }

  @Post("profiles")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: "创建受控虚拟 MCP Hub Profile（仅 ADMIN，写审计日志）",
  })
  @ApiCreatedResponse({ type: McpHubProfileViewDto })
  @ApiBadRequestResponse({ description: "Profile 参数非法" })
  @ApiConflictResponse({ description: "slug 已存在" })
  @ApiForbiddenResponse({ description: "仅管理员可操作" })
  createProfile(
    @Body() dto: CreateMcpHubProfileDto,
    @CurrentUser() user?: RequestUser,
    @Req() req?: Request,
  ): Promise<McpHubProfileViewDto> {
    return this.mcpHubService.createProfile(
      dto,
      user,
      extractRequestOrigin(req),
      req?.ip,
    );
  }

  @Get("profiles/:slug/tools-preview")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "干跑预览指定 Profile 的命名空间投影工具、过滤漏斗、渐进模式与客户端配置片段",
  })
  @ApiParam({ name: "slug", description: "Profile 全局唯一短标识" })
  @ApiOkResponse({ type: McpHubToolsPreviewResponseDto })
  @ApiNotFoundResponse({ description: "Profile 不存在" })
  previewProfileTools(
    @Param("slug") slug: string,
    @Query() query: McpHubToolsPreviewQueryDto,
    @CurrentUser() user?: RequestUser,
    @Req() req?: Request,
  ): Promise<McpHubToolsPreviewResponseDto> {
    return this.mcpHubService.previewProfileTools(
      slug,
      query ?? {},
      extractRequestOrigin(req),
      user,
    );
  }

  @Patch("profiles/:id")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "更新或启停虚拟 MCP Hub Profile（仅 ADMIN，写审计日志）",
  })
  @ApiParam({ name: "id", description: "Profile UUID" })
  @ApiOkResponse({ type: McpHubProfileViewDto })
  @ApiBadRequestResponse({ description: "更新参数非法" })
  @ApiConflictResponse({ description: "目标 slug 已被占用" })
  @ApiNotFoundResponse({ description: "Profile 不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可操作" })
  updateProfile(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateMcpHubProfileDto,
    @CurrentUser() user?: RequestUser,
    @Req() req?: Request,
  ): Promise<McpHubProfileViewDto> {
    return this.mcpHubService.updateProfile(
      id,
      dto,
      user,
      extractRequestOrigin(req),
      req?.ip,
    );
  }

  @Delete("profiles/:id")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "删除虚拟 MCP Hub Profile（仅 ADMIN，写审计日志）",
  })
  @ApiParam({ name: "id", description: "Profile UUID" })
  @ApiOkResponse({ type: DeleteMcpHubProfileResponseDto })
  @ApiNotFoundResponse({ description: "Profile 不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可操作" })
  deleteProfile(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: RequestUser,
    @Req() req?: Request,
  ): Promise<DeleteMcpHubProfileResponseDto> {
    return this.mcpHubService.deleteProfile(id, user, req?.ip);
  }

  @Post("rpc/:profileSlug")
  @WriteGuard("mcp-hub-rpc", { scope: "authenticated" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Streamable-HTTP JSON-RPC 2.0 代理端点（initialize / ping / tools/list / tools/call，严格隔离下游凭据）",
  })
  @ApiParam({ name: "profileSlug", description: "Profile 全局唯一短标识" })
  @ApiBody({ type: McpHubJsonRpcRequestDto })
  @ApiOkResponse({ description: "标准 JSON-RPC 2.0 响应体（非业务信封包装）" })
  async handleRpc(
    @Param("profileSlug") profileSlug: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() user?: RequestUser,
    @Req() req?: Request,
    @Res() res?: Response,
  ): Promise<JsonRpcResponse | void> {
    const rpcResponse = await this.mcpHubService.handleRpc(
      profileSlug,
      body,
      user,
      { ip: req?.ip },
    );
    if (res && typeof res.status === "function") {
      if (typeof res.setHeader === "function") {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Content-Type", "application/json; charset=utf-8");
      }
      res.status(HttpStatus.OK).json(rpcResponse);
      return;
    }
    return rpcResponse;
  }
}
