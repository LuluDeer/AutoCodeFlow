import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import type { Request } from "express";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { McpClientService } from "./mcp-client.service";
import {
  CreateMcpClientDto,
  InvokeMcpToolDto,
  McpClientListQueryDto,
  McpClientPageDto,
  McpClientViewDto,
  McpConnectResultDto,
  McpInvokeResultDto,
  UpdateMcpClientDto,
} from "./dto/mcp-client.dto";

/**
 * R40-W2：入站 MCP 服务器管理面 —— `/api/mcp-servers`，全部 **ADMIN**。
 *
 * 登记外部团队的 MCP 服务器（Streamable HTTP），管理面测试连接 / 刷新工具清单 /
 * 手动试调；Agent 侧经两个静态桥接工具调用。Bearer Token 明文不回显，读面只见
 * `hasToken`。
 *
 * 写端点与既有管理员配置端点同口径：`@Roles(ADMIN)` 即满足写守卫条件（角色声明
 * 与写声明不共存，见 memory.controller 同款姿态）。
 *
 * ⚠️ 本面建议 lead 后续登记进 `JWT_ONLY_API_KEY_PATHS`（与 app-clients 同形态）：
 * 当前切片禁改 `jwt-auth.guard.ts`，见交付报告「待 lead 处理」段。
 */
@ApiTags("MCP Servers")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("mcp-servers")
export class McpClientController {
  constructor(private readonly mcpClientService: McpClientService) {}

  @Get()
  @Roles(UserRole.ADMIN)
  @ApiOkResponse({ type: McpClientPageDto })
  @ApiOperation({ summary: "列出 MCP 服务器（分页，按状态/名称过滤）" })
  list(@Query() query: McpClientListQueryDto) {
    return this.mcpClientService.list({
      page: query.page,
      pageSize: query.pageSize,
      status: query.status,
      name: query.name,
    });
  }

  @Get(":id")
  @Roles(UserRole.ADMIN)
  @ApiOkResponse({ type: McpClientViewDto })
  @ApiOperation({ summary: "MCP 服务器详情（脱敏读面）" })
  detail(@Param("id", ParseUUIDPipe) id: string) {
    return this.mcpClientService.getView(id);
  }

  @Post()
  @Roles(UserRole.ADMIN)
  @ApiCreatedResponse({ type: McpClientViewDto })
  @ApiOperation({ summary: "登记 MCP 服务器" })
  async create(
    @Body() dto: CreateMcpClientDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.mcpClientService.create(dto, {
      userId: user.id,
      username: user.username,
      ip: req?.ip,
    });
  }

  @Patch(":id")
  @Roles(UserRole.ADMIN)
  @ApiOkResponse({ type: McpClientViewDto })
  @ApiOperation({
    summary: "更新 MCP 服务器（URL / 名称 / 开关 / Token / 静态头）",
  })
  async update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateMcpClientDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.mcpClientService.update(id, dto, {
      userId: user.id,
      username: user.username,
      ip: req?.ip,
    });
  }

  @Delete(":id")
  @HttpCode(204)
  @Roles(UserRole.ADMIN)
  @ApiNoContentResponse({ description: "删除成功" })
  @ApiOperation({ summary: "删除 MCP 服务器并清理对应 secret" })
  remove(@Param("id", ParseUUIDPipe) id: string) {
    return this.mcpClientService.remove(id);
  }

  @Post(":id/connect")
  @Roles(UserRole.ADMIN)
  @ApiOkResponse({ type: McpConnectResultDto })
  @ApiOperation({
    summary: "测试连接并刷新工具清单缓存",
    description:
      "成功落 status=connected；失败落 status=error 与脱敏 lastError，结果体同时返回。",
  })
  connect(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.mcpClientService.connect(id, {
      subjectKind: "user",
      subjectId: String(user.id),
    });
  }

  @Post(":id/invoke")
  @Roles(UserRole.ADMIN)
  @ApiOkResponse({ type: McpInvokeResultDto })
  @ApiOperation({
    summary: "管理员手动试调工具",
    description:
      "走同样的 SSRF / 超时 / 大小限制；返回 isError 与截断后的内容预览。",
  })
  invoke(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: InvokeMcpToolDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.mcpClientService.invoke(id, dto.toolName, dto.args, {
      subjectKind: "user",
      subjectId: String(user.id),
    });
  }
}
