import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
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

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { AgentFeedbackService } from "./agent-feedback.service";
import {
  SubmitAgentFeedbackDto,
  MyAgentFeedbackQueryDto,
} from "./dto/submit-agent-feedback.dto";
import {
  AgentFeedbackListDto,
  AgentFeedbackRecentListDto,
  AgentFeedbackRecentQueryDto,
  AgentFeedbackStatsDto,
  AgentFeedbackStatsQueryDto,
  AgentFeedbackViewDto,
} from "./dto/agent-feedback.dto";

/**
 * W6-4：AI 回答反馈与质量分析 —— `/agent-feedback`。
 *
 * 写面（提交 / 删除）只认 JWT 当前用户，归属在服务层按 `String(user.id)`
 * 强制过滤，越权读 / 删他人反馈一律 404；管理面（stats / recent）类级
 * `@Roles(UserRole.ADMIN)`，服务层再兜一次 `AGENT_FEEDBACK_FORBIDDEN`。
 */
@ApiTags("Agent Feedback")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("agent-feedback")
export class AgentFeedbackController {
  constructor(private readonly feedback: AgentFeedbackService) {}

  @Post()
  @WriteGuard("agent-feedback", { scope: "authenticated" })
  @ApiOperation({
    summary: "提交 / 更新自己对某条 AI 回答的反馈",
    description:
      "同一 (sessionId, messageRef, userId) 重复提交改为更新（只留一行）；" +
      "sessionId 与 messageRef 必须成对出现；reasonTags 仅接受白名单机器码，最多 5 项。",
  })
  @ApiCreatedResponse({ type: AgentFeedbackViewDto })
  submit(
    @CurrentUser() user: AuthUser,
    @Body() dto: SubmitAgentFeedbackDto,
  ): Promise<AgentFeedbackViewDto> {
    return this.feedback.submit(user, dto);
  }

  @Get("mine")
  @ApiOperation({
    summary: "查询自己的反馈（可按会话过滤，按时间倒序）",
    description: "只返回当前 JWT 用户的反馈，不接受调用方指定他人。",
  })
  @ApiOkResponse({ type: AgentFeedbackListDto })
  mine(
    @CurrentUser() user: AuthUser,
    @Query() query: MyAgentFeedbackQueryDto,
  ): Promise<AgentFeedbackListDto> {
    return this.feedback.mine(user, query);
  }

  @Delete(":id")
  @WriteGuard("agent-feedback", { scope: "authenticated" })
  @HttpCode(204)
  @ApiOperation({
    summary: "删除自己的反馈",
    description: "非本人或不存在的反馈一律 404（不暴露存在性）。",
  })
  @ApiNoContentResponse({ description: "已删除" })
  remove(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<void> {
    return this.feedback.remove(user, id);
  }

  @Get("stats")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "管理面：AI 回答质量统计（总量 / 好评率 / 按天 / 按员工 / 按模型 / 差评原因）",
    description:
      "缺省窗口近 30 天；`from` / `to` 均为可空 ISO 时间。`down` 反馈的 `reasonTags` 参与原因分布。",
  })
  @ApiOkResponse({ type: AgentFeedbackStatsDto })
  stats(
    @CurrentUser() user: AuthUser,
    @Query() query: AgentFeedbackStatsQueryDto,
  ): Promise<AgentFeedbackStatsDto> {
    return this.feedback.stats(user, query);
  }

  @Get("recent")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "管理面：最近反馈（含评论，已脱敏并按 500 字截断）",
    description:
      "`limit` 上限 100（缺省 20）；`rating` 可选 `up` / `down`。评论做邮箱 / 手机号 / IPv4 / 长数字脱敏。",
  })
  @ApiOkResponse({ type: AgentFeedbackRecentListDto })
  recent(
    @CurrentUser() user: AuthUser,
    @Query() query: AgentFeedbackRecentQueryDto,
  ): Promise<AgentFeedbackRecentListDto> {
    return this.feedback.recent(user, query);
  }
}
