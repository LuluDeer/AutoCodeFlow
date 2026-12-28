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
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { EvalJudgeService } from "./eval-judge.service";
import { EvalScheduleService } from "./eval-schedule.service";
import {
  CreateEvalAlertRuleDto,
  CreateEvalScheduleDto,
  EvalAlertListDto,
  EvalAlertRuleListDto,
  EvalAlertRuleViewDto,
  EvalJudgeRunResultDto,
  EvalScheduleListDto,
  EvalScheduleViewDto,
  ListEvalAlertRulesQueryDto,
  ListEvalAlertsQueryDto,
  ListEvalSchedulesQueryDto,
  UpdateEvalAlertRuleDto,
  UpdateEvalScheduleDto,
} from "./dto/eval-automation.dto";

/**
 * 评测自动化（Wave 19 / w19-llm-judge）：LLM Judge 自动评分、评测定时
 * 调度与阈值告警 —— `/agent-evals` 的自动化子面。
 *
 * 权限沿用 AgentEvalsController 口径：全部端点 JwtAuthGuard 登录态；
 * 写端点 @WriteGuard("agent-evals", { scope: "authenticated" }) 并在 service
 * 内做评测集创建者 / ADMIN 归属校验（不可见 404，越权 403）。
 */
@ApiTags("Agent Evals")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("agent-evals")
export class EvalAutomationController {
  constructor(
    private readonly judge: EvalJudgeService,
    private readonly schedules: EvalScheduleService,
  ) {}

  // ── LLM Judge ─────────────────────────────────────────────────────────

  @Post("judge/run/:runId")
  @WriteGuard("agent-evals", { scope: "authenticated" })
  @ApiOperation({
    summary: "对一次评测运行执行自动评审评分（评测集创建者或管理员）",
    description:
      "遍历该运行的 case results 调可注入评测模型，解析 {passed, reason, evidenceQuote} 并写 eval_judge_results；解析失败降级 passed=null。",
  })
  @ApiOkResponse({ type: EvalJudgeRunResultDto })
  judgeRun(
    @CurrentUser() user: AuthUser,
    @Param("runId", ParseUuidShapePipe) runId: string,
  ): Promise<EvalJudgeRunResultDto> {
    return this.judge.judgeRunForUser(user, runId);
  }

  // ── 评测定时计划 ─────────────────────────────────────────────────────

  @Get("schedules")
  @ApiOperation({ summary: "列出可见评测集的评测定时计划" })
  @ApiOkResponse({ type: EvalScheduleListDto })
  listSchedules(
    @CurrentUser() user: AuthUser,
    @Query() query: ListEvalSchedulesQueryDto,
  ): Promise<EvalScheduleListDto> {
    return this.schedules.list(user, query);
  }

  @Post("schedules")
  @WriteGuard("agent-evals", { scope: "authenticated" })
  @ApiOperation({ summary: "新建评测定时计划（评测集创建者或管理员）" })
  @ApiCreatedResponse({ type: EvalScheduleViewDto })
  createSchedule(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateEvalScheduleDto,
  ): Promise<EvalScheduleViewDto> {
    return this.schedules.create(user, dto);
  }

  @Patch("schedules/:id")
  @WriteGuard("agent-evals", { scope: "authenticated" })
  @ApiOperation({ summary: "更新评测定时计划（评测集创建者或管理员）" })
  @ApiOkResponse({ type: EvalScheduleViewDto })
  updateSchedule(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateEvalScheduleDto,
  ): Promise<EvalScheduleViewDto> {
    return this.schedules.update(user, id, dto);
  }

  @Delete("schedules/:id")
  @WriteGuard("agent-evals", { scope: "authenticated" })
  @HttpCode(204)
  @ApiOperation({ summary: "删除评测定时计划（评测集创建者或管理员）" })
  @ApiNoContentResponse({ description: "已删除" })
  removeSchedule(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<void> {
    return this.schedules.remove(user, id);
  }

  // ── 阈值告警规则 ─────────────────────────────────────────────────────

  @Get("alert-rules")
  @ApiOperation({ summary: "列出可见评测集的阈值告警规则" })
  @ApiOkResponse({ type: EvalAlertRuleListDto })
  listAlertRules(
    @CurrentUser() user: AuthUser,
    @Query() query: ListEvalAlertRulesQueryDto,
  ): Promise<EvalAlertRuleListDto> {
    return this.judge.listAlertRules(user, query);
  }

  @Post("alert-rules")
  @WriteGuard("agent-evals", { scope: "authenticated" })
  @ApiOperation({ summary: "新建阈值告警规则（评测集创建者或管理员）" })
  @ApiCreatedResponse({ type: EvalAlertRuleViewDto })
  createAlertRule(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateEvalAlertRuleDto,
  ): Promise<EvalAlertRuleViewDto> {
    return this.judge.createAlertRule(user, dto);
  }

  @Patch("alert-rules/:id")
  @WriteGuard("agent-evals", { scope: "authenticated" })
  @ApiOperation({ summary: "更新阈值告警规则（评测集创建者或管理员）" })
  @ApiOkResponse({ type: EvalAlertRuleViewDto })
  updateAlertRule(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateEvalAlertRuleDto,
  ): Promise<EvalAlertRuleViewDto> {
    return this.judge.updateAlertRule(user, id, dto);
  }

  // ── 告警 ─────────────────────────────────────────────────────────────

  @Get("alerts")
  @ApiOperation({ summary: "分页列出可见评测集的阈值告警" })
  @ApiOkResponse({ type: EvalAlertListDto })
  listAlerts(
    @CurrentUser() user: AuthUser,
    @Query() query: ListEvalAlertsQueryDto,
  ): Promise<EvalAlertListDto> {
    return this.judge.listAlerts(user, query);
  }
}
