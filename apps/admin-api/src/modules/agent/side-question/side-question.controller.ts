import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { SkipTimeout } from "../../../common/decorators/skip-timeout.decorator";
import { WriteGuard } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import {
  SideQuestionDto,
  SideQuestionResponseDto,
} from "./dto/side-question.dto";
import { SideQuestionService } from "./side-question.service";

/**
 * 临时旁路追问（`/btw`）只读咨询 HTTP 控制器。
 *
 * 路由（挂全局前缀 `/api`）：
 *  - `POST /api/agent/sessions/:sessionId/side-question`
 *
 * 鉴权说明：
 *  - 整类仅使用 `@UseGuards(JwtAuthGuard)`，不与 `@Roles` 共存；
 *  - 该 POST 端点为纯只读旁路咨询（不写入 `agent_steps`、不改变会话状态、无工具调用），
 *    声明 `@WriteGuard("agent_session_side_question", { scope: "authenticated" })`，
 *    并在服务层严格执行 `canAccessAgentSession(user, session, { mode: "read" })`
 *    （非属主/非受让人/不存在统一同形返回 404）。
 */
@ApiTags("Agent Side-Question")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@SkipTimeout()
@Controller("agent/sessions")
export class SideQuestionController {
  constructor(private readonly sideQuestionService: SideQuestionService) {}

  @Post(":sessionId/side-question")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("agent_session_side_question", { scope: "authenticated" })
  @ApiOperation({
    summary: "对指定会话发起临时旁路只读追问（/btw）",
    description:
      "基于会话最近的脱敏步骤与工具调用快照回答一次性旁路问题；绝不中断运行中的会话、绝不写入 agent_steps、绝不执行任何工具。",
  })
  @ApiParam({
    name: "sessionId",
    description: "Agent 会话编号（UUID）",
    format: "uuid",
  })
  @ApiBody({ type: SideQuestionDto })
  @ApiOkResponse({
    type: SideQuestionResponseDto,
    description: "临时只读咨询回答（未配置模型时自动降级为脱敏上下文摘录）",
  })
  @ApiBadRequestResponse({
    description:
      "请求参数非法（question 为空或超长、maxContextSteps 或 modelRef 越界）",
  })
  @ApiNotFoundResponse({
    description: "会话不存在或当前用户无只读访问权限",
  })
  askSideQuestion(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: SideQuestionDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<SideQuestionResponseDto> {
    return this.sideQuestionService.askSideQuestion(
      sessionId,
      dto,
      user ?? null,
    );
  }
}
