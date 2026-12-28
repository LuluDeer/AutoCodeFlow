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
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { ASK_USER_WRITE_GUARD_RESOURCE } from "./ask-user.types";
import { AskUserService } from "./ask-user.service";
import {
  AnswerAskUserPromptDto,
  AnswerAskUserPromptResponseDto,
  ListAskUserPromptsQueryDto,
  ListAskUserPromptsResponseDto,
} from "./dto/ask-user.dto";

/**
 * W47-5（UX-F5）：会话内结构化交互提问（`ask_user` Elicitation）REST 控制器。
 *
 * 鉴权口径：
 *  - 类级仅挂 `@UseGuards(JwtAuthGuard)`，**不**声明 `@Roles`（严格遵守 `@Roles` 不与 `@WriteGuard` 共存铁律）；
 *  - `GET /api/agent/sessions/:sessionId/ask-user`：服务层校验会话读归属（ADMIN / 原发起人 / 交接接收人）；
 *  - `POST /api/agent/sessions/:sessionId/ask-user/:promptId/answer`：声明
 *    `@WriteGuard("agent-session", { scope: "ownership" })`，服务层校验会话写归属（仅 ADMIN 或原发起人）
 *    并落 `recordOwnershipAssertion("agent-session", "write")` 运行时证据。
 */
@ApiTags("Agent Ask User")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("agent/sessions/:sessionId/ask-user")
export class AskUserController {
  constructor(private readonly askUserService: AskUserService) {}

  @Get()
  @ApiOperation({
    summary: "列举指定会话的结构化提问卡片（待回答与已回答，含计数）",
  })
  @ApiParam({
    name: "sessionId",
    description: "会话 ID（UUID）",
    format: "uuid",
  })
  @ApiOkResponse({
    type: ListAskUserPromptsResponseDto,
    description: "会话提问卡片列表与待答/已答统计",
  })
  @ApiNotFoundResponse({ description: "会话不存在或无权访问（同形 404）" })
  list(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Query() query: ListAskUserPromptsQueryDto,
    @CurrentUser() viewer: AuthUser,
  ): Promise<ListAskUserPromptsResponseDto> {
    return this.askUserService.listPrompts(sessionId, viewer, {
      status: query?.status,
    });
  }

  @Post(":promptId/answer")
  @UseGuards(JwtAuthGuard)
  @WriteGuard(ASK_USER_WRITE_GUARD_RESOURCE, { scope: "ownership" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "提交结构化提问卡片的回答（原子冻结防双答，并自动唤醒等待中会话）",
  })
  @ApiParam({
    name: "sessionId",
    description: "会话 ID（UUID）",
    format: "uuid",
  })
  @ApiParam({
    name: "promptId",
    description: "提问卡片 ID（UUID）",
    format: "uuid",
  })
  @ApiOkResponse({
    type: AnswerAskUserPromptResponseDto,
    description: "已冻结的提问卡片回答记录与会话恢复结果",
  })
  @ApiBadRequestResponse({
    description: "缺少必填项、选项不在允许枚举内或字段类型非法",
  })
  @ApiNotFoundResponse({
    description: "会话无权操作、或提问卡片不存在（同形 404）",
  })
  @ApiConflictResponse({
    description: "提问卡片已被回答、已取消或已过期",
  })
  answer(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Param("promptId", ParseUuidShapePipe) promptId: string,
    @Body() dto: AnswerAskUserPromptDto,
    @CurrentUser() viewer: AuthUser,
  ): Promise<AnswerAskUserPromptResponseDto> {
    return this.askUserService.answerPrompt(sessionId, promptId, dto, viewer);
  }
}
