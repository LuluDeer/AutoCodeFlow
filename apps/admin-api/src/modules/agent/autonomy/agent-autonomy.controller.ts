import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { Roles } from "../../../common/decorators/roles.decorator";
import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import { AgentSubagentService } from "./agent-subagent.service";
import { AgentDeliveryService } from "./agent-delivery.service";
import {
  SpawnSubagentDto,
  SubagentMessageDto,
  SubagentPolicyDto,
  SubagentTreeResponseDto,
  SubagentWaitDto,
} from "./dto/subagent.dto";
import {
  CreateDeliveryDto,
  ListDeliveryDto,
  UpdateDeliveryDto,
} from "./dto/delivery.dto";

/**
 * W3-3：会话内子代理 + 定时投递 REST 面。
 *
 * 权限口径与既有 Agent 交互面一致：class 级 JwtAuthGuard，方法级
 * `@Roles(ADMIN, USER)`；归属校验在 service 层按会话 `createdBy` 判定，
 * 非本人与不存在同形 404（不泄露存在性）。
 */
@ApiTags("Agent Autonomy")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("agent")
export class AgentAutonomyController {
  constructor(
    private readonly subagents: AgentSubagentService,
    private readonly deliveries: AgentDeliveryService,
  ) {}

  // ── 子代理 ────────────────────────────────────────────────────────────

  @Post("sessions/:id/subagents")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "在指定会话下派生子代理" })
  spawn(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: SpawnSubagentDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.subagents.spawn(
      id,
      {
        task: dto.task,
        label: dto.label,
        announceMode: dto.announceMode,
        batchId: dto.batchId,
      },
      user,
    );
  }

  @Get("sessions/:id/subagents")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "列出指定会话的直接子代理" })
  listSubagents(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.subagents.listChildren(id, user);
  }

  @Get("sessions/:id/subagents/tree")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "查询指定会话的子代理父子拓扑树（状态、回报态与耗时）",
  })
  @ApiOkResponse({ type: SubagentTreeResponseDto })
  subagentTree(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.subagents.getSubagentTree(id, user);
  }

  @Get("subagents/:id")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "读取子代理状态摘要" })
  subagentStatus(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.subagents.getStatus(id, user);
  }

  @Post("subagents/:id/messages")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "向在管子代理追加指令" })
  subagentMessage(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: SubagentMessageDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.subagents.sendInstruction(id, dto.message, user);
  }

  @Post("subagents/:id/stop")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "终止子代理（走既有取消路径）" })
  stopSubagent(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.subagents.stop(id, user);
  }

  @Get("subagents/:id/result")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "读取子代理最后结论" })
  subagentResult(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.subagents.readResult(id, user);
  }

  @Post("subagents/:id/wait")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "等待子代理到达终态（或超时）" })
  waitSubagent(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: SubagentWaitDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.subagents.waitForResult(id, { timeoutMs: dto.timeoutMs }, user);
  }

  @Post("sessions/:id/subagents/wait")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "等待指定会话的全部直接子代理（聚合）" })
  waitAllSubagents(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: SubagentWaitDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.subagents.waitForAllChildren(
      id,
      { timeoutMs: dto.timeoutMs },
      user,
    );
  }

  @Get("subagent-policy")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "读取子代理并发/超时策略" })
  @ApiOkResponse({ type: SubagentPolicyDto })
  subagentPolicy() {
    return this.subagents.getPolicy();
  }

  // ── 定时投递 ───────────────────────────────────────────────────────────

  @Post("sessions/:id/deliveries")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "为会话创建定时投递任务" })
  createDelivery(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: CreateDeliveryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.deliveries.create(id, dto, user);
  }

  @Get("deliveries")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "列出本人名下的定时投递任务" })
  listDeliveries(
    @CurrentUser() user: AuthUser,
    @Query() query: ListDeliveryDto,
  ) {
    return this.deliveries.list(user, query);
  }

  @Get("deliveries/:id")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "读取定时投递任务详情" })
  delivery(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.deliveries.get(id, user);
  }

  @Patch("deliveries/:id")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "更新定时投递任务计划 / 正文" })
  updateDelivery(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateDeliveryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.deliveries.update(id, dto, user);
  }

  @Post("deliveries/:id/pause")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "暂停定时投递任务" })
  pauseDelivery(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.deliveries.pause(id, user);
  }

  @Post("deliveries/:id/resume")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "恢复定时投递任务" })
  resumeDelivery(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.deliveries.resume(id, user);
  }

  @Delete("deliveries/:id")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "删除定时投递任务" })
  removeDelivery(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.deliveries.remove(id, user);
  }

  @Post("deliveries/:id/run-now")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "手动立即触发一次定时投递" })
  runDelivery(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.deliveries.runNow(id, user);
  }
}
