import {
  Body,
  Controller,
  Get,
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
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  ReplayFixtureResponseDto,
  ReplayVerificationResultDto,
  VerifyReplayFixtureDto,
} from "./dto/replay-fixture.dto";
import { ReplayFixtureService } from "./replay-fixture.service";
import type {
  ReplayFixtureV1,
  ReplayVerificationResult,
} from "./replay-fixture.types";

/**
 * 确定性会话回放夹具导出与无密钥 CI 回归校验 HTTP 控制器。
 *
 * 路由（挂全局前缀 `/api`，静态路由声明在参数路由之前）：
 *  - `POST /api/agent/replay-fixtures/verify`
 *  - `GET  /api/agent/replay-fixtures/export/:sessionId`
 *
 * 鉴权说明：
 *  - 使用 `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN, UserRole.USER)`，
 *    不使用 `@WriteGuard`（避免与 `@Roles` 混用；`/verify` 为纯无副作用离线干跑校验）；
 *  - `GET export/:sessionId` 在服务层严格校验读归属 `assertAgentSessionAccess(..., { mode: "read" })`
 *    （ADMIN、原发起人、交接接收人可读；他人与不存在同形 404）。
 */
@ApiTags("Agent Replay Fixtures")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/replay-fixtures")
export class ReplayFixtureController {
  constructor(private readonly replayFixtureService: ReplayFixtureService) {}

  @Post("verify")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "无密钥 CI 离线回放夹具回归校验（零 LLM 调用、零副作用）",
    description:
      "在完全离线、零外部模型调用、零真实工具副作用的前提下，校验 acf-replay-fixture/v1 夹具的 SHA-256 完整性、不可覆盖命令黑名单、候选工具策略规则及全部断言（expectedBlockedTools、expectedApprovalTools、forbiddenOutputPatterns、maxToolCalls、maxSteps）。",
  })
  @ApiBody({ type: VerifyReplayFixtureDto })
  @ApiOkResponse({
    type: ReplayVerificationResultDto,
    description: "离线回归校验报告（含通过/失败统计与逐项回归详情）",
  })
  @ApiBadRequestResponse({
    description: "夹具结构非法或超出有界体积护栏",
  })
  verify(@Body() dto: VerifyReplayFixtureDto): ReplayVerificationResult {
    return this.replayFixtureService.verify(dto);
  }

  @Get("export/:sessionId")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "导出确定性脱敏会话回放夹具（acf-replay-fixture/v1）",
    description:
      "校验会话读归属后，将全部提示词、助手回复、工具参数与工具结果经 sanitizeSecrets 深度脱敏并计算规范 JSON 的 SHA-256 摘要，同时记录仅含元数据的 agent.replay_fixture.export 审计日志。",
  })
  @ApiParam({
    name: "sessionId",
    description: "Agent 会话编号（UUID）",
    format: "uuid",
  })
  @ApiOkResponse({
    type: ReplayFixtureResponseDto,
    description:
      "已脱敏的确定性会话回放夹具（acf-replay-fixture/v1 + contentSha256）",
  })
  @ApiNotFoundResponse({
    description:
      "目标会话不存在或当前用户无只读访问权限（AGENT_SESSION_NOT_FOUND）",
  })
  exportSession(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<ReplayFixtureV1> {
    // HTTP 面严格传 `user ?? null`，避免 viewer=undefined 被视作内部可信调用而跳过归属校验。
    return this.replayFixtureService.exportSession(sessionId, user ?? null);
  }
}
