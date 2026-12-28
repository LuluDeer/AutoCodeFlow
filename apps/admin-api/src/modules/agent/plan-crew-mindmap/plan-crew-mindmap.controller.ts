import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  ApplyOperatorMindMapOpsDto,
  DispatchCrewDto,
  DispatchCrewResponseDto,
  EditForkSessionDto,
  EditForkSessionResponseDto,
  MindMapFooterQueryDto,
  MindMapFooterResponseDto,
} from "./dto/plan-crew-mindmap.dto";
import { PlanCrewMindMapService } from "./plan-crew-mindmap.service";

/**
 * Plan-to-Crew 受控协作派发桥接、探索图实时注脚与行内消息编辑分支控制器。
 *
 * 路由（挂全局前缀 `/api`）：
 *  - `POST /api/agent/plan-crew/cards/:cardId/dispatch-crew`
 *  - `GET  /api/agent/plan-crew/sessions/:sessionId/mind-map-footer`
 *  - `POST /api/agent/plan-crew/sessions/:sessionId/mind-map/ops`
 *  - `POST /api/agent/plan-crew/sessions/:sessionId/edit-fork`
 *
 * 鉴权说明：
 *  - 类级挂 `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN, UserRole.USER)`（无 `@WriteGuard`）；
 *  - 读面在服务层走 `assertAgentSessionAccess`（ADMIN / 发起人 / 交接接收人可读）；
 *  - 写面在服务层走 `assertAgentSessionOperate`（仅 ADMIN / 原发起人可写，他人与不存在同形 404）。
 */
@ApiTags("Agent Plan Crew & Mind Map")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/plan-crew")
export class PlanCrewMindMapController {
  constructor(private readonly service: PlanCrewMindMapService) {}

  @Post("cards/:cardId/dispatch-crew")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "受控将已批准计划卡步骤按依赖波次派发为协作任务板条目",
    description:
      "校验会话写归属、步骤依赖 DAG 无环性及并发写作用域重叠（非 dryRun 时冲突返回 409），按拓扑波次实体化为 AgentTeamTask 并写入审计日志。",
  })
  @ApiParam({ name: "cardId", description: "计划卡 ID", format: "uuid" })
  @ApiBody({ type: DispatchCrewDto })
  @ApiOkResponse({
    type: DispatchCrewResponseDto,
    description: "派发结果或干跑波次预览",
  })
  @ApiBadRequestResponse({
    description: "未确认 confirmed=true、依赖成环、非法步骤或无已批准步骤",
  })
  @ApiNotFoundResponse({ description: "计划卡不存在或当前用户无写权限" })
  @ApiConflictResponse({
    description: "并发步骤存在写作用域冲突或计划卡处于终态",
  })
  dispatchCrew(
    @Param("cardId", ParseUuidShapePipe) cardId: string,
    @Body() dto: DispatchCrewDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<DispatchCrewResponseDto> {
    return this.service.dispatchCrew(cardId, dto, user ?? null);
  }

  @Get("sessions/:sessionId/mind-map-footer")
  @ApiOperation({
    summary: "读取会话探索图与有界实时调查注脚（默认 ≤300 tokens）",
    description:
      "校验会话读权限后读取探索图节点与连线，返回计数摘要及压缩后的单行实时调查注脚；底层探索图存储不可用时 fail-open 返回空图。",
  })
  @ApiParam({ name: "sessionId", description: "会话 ID", format: "uuid" })
  @ApiOkResponse({
    type: MindMapFooterResponseDto,
    description: "探索图节点、连线、状态计数及有界实时注脚文本",
  })
  @ApiNotFoundResponse({ description: "会话不存在或当前用户无权查看" })
  getMindMapFooter(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Query() query: MindMapFooterQueryDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<MindMapFooterResponseDto> {
    return this.service.getMindMapFooter(sessionId, query ?? {}, user ?? null);
  }

  @Post("sessions/:sessionId/mind-map/ops")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "工作台操作员直接变更会话探索图（新增假设分支或更新节点状态）",
    description:
      "校验会话写归属后顺序应用探索图操作（add_node / update_status / link / set_goal），并对文本脱敏，返回最新图与重渲染的实时注脚。",
  })
  @ApiParam({ name: "sessionId", description: "会话 ID", format: "uuid" })
  @ApiBody({ type: ApplyOperatorMindMapOpsDto })
  @ApiOkResponse({
    type: MindMapFooterResponseDto,
    description: "变更后的探索图与最新实时调查注脚",
  })
  @ApiBadRequestResponse({ description: "操作序列为空或字段不合法" })
  @ApiNotFoundResponse({ description: "会话不存在或当前用户无写权限" })
  @ApiConflictResponse({ description: "新增连线导致探索图成环" })
  applyMindMapOps(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: ApplyOperatorMindMapOpsDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<MindMapFooterResponseDto> {
    return this.service.applyOperatorMindMapOps(sessionId, dto, user ?? null);
  }

  @Post("sessions/:sessionId/edit-fork")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "行内编辑历史用户消息并创建分支会话（原会话零修改）",
    description:
      "校验会话写归属及目标步必须为 role=user，复制前序步骤（seq < editStepSeq）至新分支并在 contextJson 写入 branchOrigin，追加脱敏后的修订用户消息并落审计。",
  })
  @ApiParam({ name: "sessionId", description: "源会话 ID", format: "uuid" })
  @ApiBody({ type: EditForkSessionDto })
  @ApiOkResponse({
    type: EditForkSessionResponseDto,
    description: "新建分支会话摘要与来源锚点",
  })
  @ApiBadRequestResponse({
    description: "目标步骤不存在、目标步角色非 user 或修订正文为空",
  })
  @ApiNotFoundResponse({ description: "源会话不存在或当前用户无写权限" })
  editFork(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: EditForkSessionDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<EditForkSessionResponseDto> {
    return this.service.editForkSession(sessionId, dto, user ?? null);
  }
}
