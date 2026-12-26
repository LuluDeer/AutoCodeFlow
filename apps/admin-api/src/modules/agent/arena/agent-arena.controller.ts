import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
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
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AgentArenaService } from "./agent-arena.service";
import {
  ArenaCompareRequestDto,
  ArenaCompareResponseDto,
} from "./dto/arena.dto";

/**
 * FEAT-MULTI-MODEL-ARENA：多模型并行对比竞技场 HTTP 面。
 *
 * 路由（挂全局前缀 `/api`）：
 *  - `POST /api/agent/arena/compare`
 *
 * 鉴权说明：
 *  - 整类仅使用 `@UseGuards(JwtAuthGuard)`，绝不与 `@Roles` 共存；
 *  - 写面端点声明 `@WriteGuard("agent_session", { scope: "authenticated" })`；
 *  - 若请求附带可选 `sessionId`，由 `AgentArenaService` 执行会话属主校验（非属主同形 404），
 *    仅只读提取脱敏历史上下文，绝不修改原会话。
 */
@ApiTags("Agent Arena")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("agent/arena")
export class AgentArenaController {
  constructor(private readonly arenaService: AgentArenaService) {}

  @Post("compare")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("agent_session", { scope: "authenticated" })
  @ApiOperation({
    summary: "多模型并行对比竞技场（2..4 路零副作用并排推理与速度/成本标杆）",
    description:
      "使用 Promise.allSettled 并行调用 2..4 个模型或标准档位别名，强制禁用全部外部工具（tools: []）、" +
      "不写 agent_steps 且不修改原会话；单路超时或异常不影响兄弟模型返回，输出正文与错误经 RuntimeSecretScrubber 脱敏。",
  })
  @ApiBody({ type: ArenaCompareRequestDto })
  @ApiOkResponse({
    type: ArenaCompareResponseDto,
    description: "逐路模型回复、延迟/TTFT/Token/成本指标及速度与成本标杆汇总",
  })
  @ApiBadRequestResponse({
    description:
      "参数非法（prompt 为空、modelRefs 去重后不在 2..4 路范围内、temperature/maxTokens 越界或 sessionId 非 UUID）",
  })
  @ApiNotFoundResponse({
    description: "传入的 sessionId 不存在或当前用户无权访问该会话",
  })
  compare(
    @Body() dto: ArenaCompareRequestDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<ArenaCompareResponseDto> {
    return this.arenaService.compare(dto, user ?? null);
  }
}
