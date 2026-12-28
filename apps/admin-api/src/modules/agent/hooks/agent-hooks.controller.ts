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
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  AgentHookRunResponseDto,
  CreateAgentHookDto,
  ListAgentHookRunsQueryDto,
  TestAgentHooksDto,
  TestAgentHooksResponseDto,
  UpdateAgentHookDto,
} from "./dto/agent-hooks.dto";
import { AgentHooksService } from "./agent-hooks.service";

/**
 * Wave 21（w21-hooks）：Agent 生命周期钩子 管理面。
 *
 * 路由前缀 `agent/hooks`：GET/POST 根、PATCH/DELETE :id、POST /test 试跑、
 * GET /runs 执行账本。class 级 JwtAuthGuard + RolesGuard，`@Roles(ADMIN)`
 * 意味着读和写都是 ADMIN（写端点由同一角色门覆盖）。
 */
@ApiTags("Agent Lifecycle Hooks")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller("agent/hooks")
export class AgentHooksController {
  constructor(private readonly hooks: AgentHooksService) {}

  @Get()
  @ApiOperation({ summary: "列出 Agent 生命周期钩子 配置" })
  @ApiOkResponse({ description: "钩子配置列表（按优先级降序）" })
  list() {
    return this.hooks.list();
  }

  @Post()
  @ApiOperation({ summary: "新建 Agent 生命周期钩子（ADMIN）" })
  @ApiCreatedResponse({ description: "新建的 钩子配置" })
  create(@Body() dto: CreateAgentHookDto, @CurrentUser() user: AuthUser) {
    return this.hooks.create(dto, user);
  }

  @Patch(":id")
  @ApiOperation({ summary: "更新 Agent 生命周期钩子（ADMIN）" })
  @ApiOkResponse({ description: "更新后的 钩子配置" })
  update(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateAgentHookDto,
  ) {
    return this.hooks.update(id, dto);
  }

  @Delete(":id")
  @ApiOperation({ summary: "删除 Agent 生命周期钩子（ADMIN）" })
  @ApiOkResponse({ description: "被删除的 钩子配置" })
  remove(@Param("id", ParseUuidShapePipe) id: string) {
    return this.hooks.remove(id);
  }

  @Post("test")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "试跑匹配的钩子 并返回聚合裁决（不写账本）" })
  @ApiOkResponse({
    description: "聚合后的 decision / context / results",
    type: TestAgentHooksResponseDto,
  })
  test(@Body() dto: TestAgentHooksDto) {
    const ctx: Record<string, unknown> = { ...(dto.ctx ?? {}) };
    if (dto.sessionId !== undefined) ctx.sessionId = dto.sessionId;
    if (dto.toolName !== undefined) ctx.toolName = dto.toolName;
    if (dto.input !== undefined) ctx.input = dto.input;
    if (dto.hookId !== undefined) {
      return this.hooks.testHooks(dto.event, ctx, { hookId: dto.hookId });
    }
    return this.hooks.testHooks(dto.event, ctx);
  }

  @Get("runs")
  @ApiOperation({ summary: "查询 Agent 钩子执行账本（ADMIN）" })
  @ApiOkResponse({
    description: "按创建时间倒序的钩子执行记录",
    type: [AgentHookRunResponseDto],
  })
  listRuns(@Query() query: ListAgentHookRunsQueryDto) {
    if (query.hookId !== undefined || query.event !== undefined) {
      return this.hooks.getRuns(query.limit ?? 50, query.session, {
        hookId: query.hookId,
        event: query.event,
      });
    }
    return this.hooks.getRuns(query.limit ?? 50, query.session);
  }
}
