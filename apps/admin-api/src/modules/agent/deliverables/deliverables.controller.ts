import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseIntShapePipe } from "../../../common/pipes/parse-int-shape.pipe";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  RecordDeclaredDeliverablesDto,
  RecordWorkspaceChangesDto,
} from "./dto/deliverables.dto";
import { AgentSessionDeliverableTurnsViewDto } from "./dto/session-deliverables-turns.dto";
import {
  AgentDeliverablesService,
  type AgentTurnDeliverablesView,
  type RecordDeliverablesResult,
} from "./deliverables.service";

/**
 * Wave 21（w21-deliverables）：每轮交付物与工作区变更摘要的 REST 面。
 *
 * 权限：class 级 JwtAuthGuard + Roles(ADMIN, USER)；数据归属在 service 层用
 * `assertAgentSessionAccess(viewer, session)` 校验（ADMIN 全量，USER 仅本人
 * 会话；非本人与不存在同形 404，不泄露存在性）。
 */
@ApiTags("Agent Session Deliverables")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/session-deliverables")
export class AgentDeliverablesController {
  constructor(private readonly deliverables: AgentDeliverablesService) {}

  /**
   * Wave 32（C16）：本会话全部轮次的交付物摘要（按轮分组读面）。
   *
   * 会话步骤只能按 `turnSeq` 单点读时，客户端拿不到「这个会话一共产出了几轮
   * 文件」。本端点补这一层**分组摘要**，不回全量文件清单（明细仍走
   * `:sessionId/turns/:turnSeq`）。空态是 `turns: []` + `truncated: false` ——
   * 「没有记录」不等于「零产出」。
   */
  @Get(":sessionId")
  @ApiOperation({
    summary: "列出本会话全部轮次的交付物摘要（按轮聚合，不回文件清单）",
  })
  @ApiOkResponse({
    type: AgentSessionDeliverableTurnsViewDto,
    description:
      "按 (sessionId, turnSeq) 聚合的轮次摘要与截断标记；无记录时 turns 为空数组且 truncated=false",
  })
  getSessionDeliverableTurns(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<AgentSessionDeliverableTurnsViewDto> {
    return this.deliverables.getSessionDeliverableTurns(sessionId, user);
  }

  @Get(":sessionId/turns/:turnSeq")
  @ApiOperation({ summary: "读取某轮交付物与工作区变更摘要" })
  @ApiOkResponse({ description: "该轮的 summary 与 items" })
  getTurnDeliverables(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Param("turnSeq", ParseIntShapePipe) turnSeq: number,
    @CurrentUser() user: AuthUser,
  ): Promise<AgentTurnDeliverablesView> {
    return this.deliverables.getTurnDeliverables(sessionId, turnSeq, user);
  }

  @Post(":sessionId/turns/:turnSeq/declared")
  @HttpCode(200)
  @ApiOperation({ summary: "记录 present 工具声明的本轮交付文件" })
  @ApiOkResponse({ description: "写入后的本轮交付物视图与计数" })
  recordDeclared(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Param("turnSeq", ParseIntShapePipe) turnSeq: number,
    @Body() dto: RecordDeclaredDeliverablesDto,
    @CurrentUser() user: AuthUser,
  ): Promise<RecordDeliverablesResult> {
    return this.deliverables.recordDeclared(
      sessionId,
      turnSeq,
      dto.files,
      user,
    );
  }

  @Post(":sessionId/turns/:turnSeq/changes")
  @HttpCode(200)
  @ApiOperation({ summary: "记录本轮工作区变更摘要" })
  @ApiOkResponse({ description: "写入后的本轮交付物视图与计数" })
  recordWorkspaceChanges(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Param("turnSeq", ParseIntShapePipe) turnSeq: number,
    @Body() dto: RecordWorkspaceChangesDto,
    @CurrentUser() user: AuthUser,
  ): Promise<RecordDeliverablesResult> {
    return this.deliverables.recordWorkspaceChanges(
      sessionId,
      turnSeq,
      dto.files,
      user,
    );
  }
}
