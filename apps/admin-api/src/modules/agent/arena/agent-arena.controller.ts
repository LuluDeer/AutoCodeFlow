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
import { SkipTimeout } from "../../../common/decorators/skip-timeout.decorator";
import { WriteGuard } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { AgentArenaService } from "./agent-arena.service";
import {
  ArenaCompareRequestDto,
  ArenaCompareResponseDto,
  ArenaLeaderboardQueryDto,
  ArenaLeaderboardResponseDto,
  ArenaRevealResponseDto,
  ArenaVoteRequestDto,
  ArenaVoteResponseDto,
} from "./dto/arena.dto";

/**
 * FEAT-MULTI-MODEL-ARENA / FEAT-ARENA-BLIND-ELO：多模型并行对比竞技场 HTTP 面。
 *
 * 路由（挂全局前缀 `/api`，静态路由严格声明在参数化路由之前）：
 *  - `GET  /api/agent/arena/leaderboard`
 *  - `POST /api/agent/arena/compare`
 *  - `POST /api/agent/arena/runs/:runId/vote`
 *  - `POST /api/agent/arena/runs/:runId/reveal`
 *
 * 鉴权说明：
 *  - 整类仅使用 `@UseGuards(JwtAuthGuard)`，绝不与 `@Roles` 共存；
 *  - `compare` 声明 `@WriteGuard("agent_session", { scope: "authenticated" })`；
 *  - `vote` 与 `reveal` 声明 `@WriteGuard("agent_arena_run", { scope: "ownership" })`，
 *    并在服务层校验 `run.userId === viewer.id`（非属主同形 404）后记录
 *    `recordOwnershipAssertion("agent_arena_run", "write")`。
 */
@ApiTags("Agent Arena")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("agent/arena")
export class AgentArenaController {
  constructor(private readonly arenaService: AgentArenaService) {}

  @Get("leaderboard")
  @ApiOperation({
    summary: "获取企业多模型确定性 Elo 排行榜与紧凑两两交锋胜负矩阵",
    description:
      "按时间窗口（默认 30 天）与可选任务标签筛选持久化投票，严格按 (created_at ASC, id ASC) 从基准分 1000（K=32）" +
      "确定性重放 Elo，返回各模型排名、胜率、平均延迟、平均估算成本、高频标签及紧凑 headToHead 胜负矩阵。",
  })
  @ApiOkResponse({
    type: ArenaLeaderboardResponseDto,
    description: "确定性 Elo 排行榜、延迟/成本聚合统计与两两交锋矩阵",
  })
  @ApiBadRequestResponse({
    description:
      "查询参数非法（如 rangeDays 超出 1..365 或 taskTag 含非法字符）",
  })
  getLeaderboard(
    @Query() query: ArenaLeaderboardQueryDto,
  ): Promise<ArenaLeaderboardResponseDto> {
    return this.arenaService.getLeaderboard(query ?? {});
  }

  @Post("compare")
  @SkipTimeout()
  @HttpCode(HttpStatus.OK)
  @WriteGuard("agent_session", { scope: "authenticated" })
  @ApiOperation({
    summary: "多模型并行对比竞技场（支持盲测洗牌与 2..4 路零副作用并排推理）",
    description:
      "使用 Promise.allSettled 并行调用 2..4 个模型或标准档位别名，强制禁用全部外部工具（tools: []）、" +
      "不写 agent_steps 且不修改原会话；落盘运行快照返回 arenaRunId；开启 blindMode 时以加密随机数打乱为 A/B/C/D " +
      "并在投票或主动揭晓前遮罩 Provider/模型名/成本。",
  })
  @ApiBody({ type: ArenaCompareRequestDto })
  @ApiOkResponse({
    type: ArenaCompareResponseDto,
    description: "逐路模型回复、通道标签、延迟/TTFT/Token/成本指标与汇总标杆",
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

  @Post("runs/:runId/vote")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("agent_arena_run", { scope: "ownership" })
  @ApiOperation({
    summary:
      "为单次竞技场对比提交成对投票，自动揭晓模型身份并返回即时 Elo 变化",
    description:
      "仅对比发起人可投票（非属主同形 404）；支持指定胜出通道 A/B/C/D 或 tie/both_bad，附带可选企业任务标签与脱敏备注；" +
      "通过 (arena_run_id, user_id) 唯一约束防重复投票（重复返回 409），落盘后自动标记 revealedAt 并返回揭晓身份与 Elo 增量。",
  })
  @ApiParam({
    name: "runId",
    description: "竞技场运行记录编号（UUID）",
    format: "uuid",
  })
  @ApiBody({ type: ArenaVoteRequestDto })
  @ApiOkResponse({
    type: ArenaVoteResponseDto,
    description: "投票记录、揭晓后的真实模型身份以及各模型 Elo 变化量",
  })
  @ApiBadRequestResponse({
    description:
      "参数非法（winnerLane 不在本次通道范围内、taskTag 或 note 不合法）",
  })
  @ApiNotFoundResponse({
    description: "竞技场运行记录不存在或当前用户无权投票",
  })
  @ApiConflictResponse({
    description: "该次对比已完成投票，禁止重复投票",
  })
  voteRun(
    @Param("runId", ParseUuidShapePipe) runId: string,
    @Body() dto: ArenaVoteRequestDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<ArenaVoteResponseDto> {
    return this.arenaService.voteRun(runId, dto, user ?? null);
  }

  @Post("runs/:runId/reveal")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("agent_arena_run", { scope: "ownership" })
  @ApiOperation({
    summary: "不投票直接揭晓盲测对比的真实模型身份",
    description:
      "仅对比发起人可揭晓（非属主同形 404）；幂等写入 revealedAt 并返回全部通道的真实 Provider、模型名、延迟与成本。",
  })
  @ApiParam({
    name: "runId",
    description: "竞技场运行记录编号（UUID）",
    format: "uuid",
  })
  @ApiOkResponse({
    type: ArenaRevealResponseDto,
    description: "揭晓后的全部通道真实模型身份与性能/成本明细",
  })
  @ApiNotFoundResponse({
    description: "竞技场运行记录不存在或当前用户无权揭晓",
  })
  revealRun(
    @Param("runId", ParseUuidShapePipe) runId: string,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<ArenaRevealResponseDto> {
    return this.arenaService.revealRun(runId, user ?? null);
  }
}
