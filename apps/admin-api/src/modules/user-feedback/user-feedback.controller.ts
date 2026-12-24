import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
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
import { UserFeedbackService } from "./user-feedback.service";
import { CreateUserFeedbackDto } from "./dto/create-user-feedback.dto";
import { UpdateUserFeedbackDto } from "./dto/update-user-feedback.dto";
import { ListUserFeedbackQueryDto } from "./dto/list-user-feedback-query.dto";
import { TriageUserFeedbackDto } from "./dto/triage-user-feedback.dto";
import {
  UserFeedbackListDto,
  UserFeedbackStatsDto,
  UserFeedbackViewDto,
  UserFeedbackVoteResultDto,
} from "./dto/user-feedback-view.dto";

/**
 * 员工建议与问题反馈箱（W7-6）——`/user-feedback`。
 *
 * 权限口径：
 *  - 读面（列表 / 详情 / 统计）：登录即可，团队公开反馈箱；
 *  - 创建 / 编辑 / 删除 / 投票：登录即可，服务层校验创建者 / 状态 / ADMIN；
 *  - 分诊：仅 ADMIN（@Roles 门控 + service 兜底）。
 */
@ApiTags("User Feedback")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("user-feedback")
export class UserFeedbackController {
  constructor(private readonly feedback: UserFeedbackService) {}

  @Get()
  @ApiOperation({
    summary: "分页列出反馈箱条目（所有登录用户可见）",
    description:
      "支持 status / category / mine=true 过滤，sort=recent|votes 排序；" +
      "每条返回当前用户是否已投票（voted）与可编辑标记（canEdit）。" +
      "匿名条目对非创建者且非 ADMIN 隐藏提交人与联系方式。",
  })
  @ApiOkResponse({ type: UserFeedbackListDto })
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: ListUserFeedbackQueryDto,
  ): Promise<UserFeedbackListDto> {
    return this.feedback.list(user, query);
  }

  @Get("stats")
  @ApiOperation({
    summary: "反馈箱看板统计（按状态 / 类别计数）",
    description:
      "所有登录用户可见；返回 total 与按 status / category 的计数（缺省 0）。",
  })
  @ApiOkResponse({ type: UserFeedbackStatsDto })
  stats(): Promise<UserFeedbackStatsDto> {
    return this.feedback.stats();
  }

  @Post()
  @WriteGuard("user-feedback", { scope: "authenticated" })
  @ApiOperation({
    summary: "提交反馈（登录用户）",
    description:
      "body: title / content / category? / anonymous? / contact?；" +
      "category 缺省 other，状态初始 open，优先级 normal。",
  })
  @ApiCreatedResponse({ type: UserFeedbackViewDto })
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateUserFeedbackDto,
  ): Promise<UserFeedbackViewDto> {
    return this.feedback.create(user, dto);
  }

  @Get(":id")
  @ApiOperation({ summary: "反馈详情（登录用户可见）" })
  @ApiOkResponse({ type: UserFeedbackViewDto })
  get(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<UserFeedbackViewDto> {
    return this.feedback.get(user, id);
  }

  @Patch(":id")
  @WriteGuard("user-feedback", { scope: "authenticated" })
  @ApiOperation({
    summary: "编辑反馈基础字段",
    description:
      "创建者仅可编辑 status=open 的条目（否则 409）；ADMIN 可编辑任意状态；" +
      "其余用户 403。可改字段：title / content / category / contact。",
  })
  @ApiOkResponse({ type: UserFeedbackViewDto })
  update(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateUserFeedbackDto,
  ): Promise<UserFeedbackViewDto> {
    return this.feedback.update(user, id, dto);
  }

  @Delete(":id")
  @WriteGuard("user-feedback", { scope: "authenticated" })
  @HttpCode(204)
  @ApiOperation({
    summary: "删除反馈（事务内连同投票一起删除）",
    description: "创建者仅可删除 status=open 的条目；ADMIN 可删除任意条目。",
  })
  @ApiNoContentResponse({ description: "已删除" })
  remove(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<void> {
    return this.feedback.remove(user, id);
  }

  @Post(":id/vote")
  @WriteGuard("user-feedback", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "投票 toggle（已投取消 / 未投新增）",
    description:
      "事务内行锁 + 唯一约束兜底，票数按 votes 表 count(*) 重算后回写；" +
      "返回 { voted, voteCount }。",
  })
  @ApiOkResponse({ type: UserFeedbackVoteResultDto })
  vote(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<UserFeedbackVoteResultDto> {
    return this.feedback.toggleVote(user, id);
  }

  @Post(":id/triage")
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  @ApiOperation({
    summary: "管理员分诊（状态流转 / 优先级 / 备注）",
    description:
      "目标状态 triaged|planned|in_progress|resolved|closed；closed 为终态，" +
      "再分诊 409；非法迁移 409。首次分诊写 triagedBy/triagedAt，resolved/closed 写 resolvedAt。",
  })
  @ApiOkResponse({ type: UserFeedbackViewDto })
  triage(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: TriageUserFeedbackDto,
  ): Promise<UserFeedbackViewDto> {
    return this.feedback.triage(user, id, dto);
  }
}
