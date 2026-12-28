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
import { AgentEvalsService } from "./agent-evals.service";
import { SessionEvalHarvesterService } from "./session-eval-harvester.service";
import {
  CreateEvalDatasetDto,
  ListEvalDatasetsQueryDto,
  UpdateEvalDatasetDto,
} from "./dto/eval-dataset.dto";
import { CreateEvalCaseDto, UpdateEvalCaseDto } from "./dto/eval-case.dto";
import {
  CreateEvalRunDto,
  EvalDatasetStatsQueryDto,
  ListEvalRunsQueryDto,
  SubmitEvalResultDto,
} from "./dto/eval-run.dto";
import {
  EvalFailureTaxonomyCatalogDto,
  EvalRunFailureTaxonomyDto,
  HarvestFromSessionResultDto,
  ImportEvalCaseFromSessionDto,
} from "./dto/eval-taxonomy-harvester.dto";
import {
  EvalCaseListDto,
  EvalCaseViewDto,
  EvalDatasetListDto,
  EvalDatasetStatsDto,
  EvalDatasetViewDto,
  EvalRunDetailDto,
  EvalRunListDto,
  EvalRunViewDto,
} from "./dto/eval-view.dto";

/**
 * 数字员工评测集与回归运行（W7-4）——`/agent-evals`。
 *
 * 全部端点走 JWT 当前用户：
 *  - 读面：team 评测集对所有登录用户可见；private 仅创建者与 ADMIN 可见；
 *    不可见与不存在同形 404，不泄露存在性；
 *  - 写面：评测集 / 用例 / 发起运行限评测集创建者或 ADMIN；结果提交与取消
 *    限运行创建者或 ADMIN；可见但无权 403。
 *  - 所有写端点声明 `@WriteGuard("agent-evals", { scope: "authenticated" })`，
 *    真实归属校验在 service 内完成。
 */
@ApiTags("Agent Evals")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("agent-evals")
export class AgentEvalsController {
  constructor(
    private readonly evals: AgentEvalsService,
    private readonly harvester: SessionEvalHarvesterService,
  ) {}

  // ── 失败根因分类目录（静态路由置于动态参数之前） ──────────────────────

  @Get("taxonomy/categories")
  @ApiOperation({
    summary: "获取评测失败根因分类目录与对应修复模式（8 类标准桶 + other）",
  })
  @ApiOkResponse({ type: EvalFailureTaxonomyCatalogDto })
  getFailureTaxonomyCatalog(): EvalFailureTaxonomyCatalogDto {
    return this.evals.getFailureTaxonomyCatalog();
  }

  // ── 评测集 ────────────────────────────────────────────────────────────

  @Get("datasets")
  @ApiOperation({
    summary: "分页列出可见评测集（team 全员可见 + private 仅创建者/管理员）",
  })
  @ApiOkResponse({ type: EvalDatasetListDto })
  listDatasets(
    @CurrentUser() user: AuthUser,
    @Query() query: ListEvalDatasetsQueryDto,
  ): Promise<EvalDatasetListDto> {
    return this.evals.listDatasets(user, query);
  }

  @Post("datasets")
  @WriteGuard("agent-evals", { scope: "authenticated" })
  @ApiOperation({
    summary: "新建评测集（登录用户；名称全局唯一）",
    description: "默认 scope=team 全员可见；private 仅创建者与管理员可见。",
  })
  @ApiCreatedResponse({ type: EvalDatasetViewDto })
  createDataset(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateEvalDatasetDto,
  ): Promise<EvalDatasetViewDto> {
    return this.evals.createDataset(user, dto);
  }

  @Get("datasets/:id/stats")
  @ApiOperation({
    summary: "评测集最近 N 次已完成运行的通过率趋势（时间升序）",
  })
  @ApiOkResponse({ type: EvalDatasetStatsDto })
  getDatasetStats(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: EvalDatasetStatsQueryDto,
  ): Promise<EvalDatasetStatsDto> {
    return this.evals.getDatasetStats(user, id, query);
  }

  @Get("datasets/:id/cases")
  @ApiOperation({ summary: "列出评测集下的全部用例（按 orderIndex 升序）" })
  @ApiOkResponse({ type: EvalCaseListDto })
  listCases(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<EvalCaseListDto> {
    return this.evals.listCases(user, id);
  }

  @Post("datasets/:id/cases")
  @WriteGuard("agent-evals", { scope: "authenticated" })
  @ApiOperation({
    summary: "新建评测用例（评测集创建者或管理员）",
    description: "orderIndex 缺省自动追加到末尾；weight 缺省 1（1~100）。",
  })
  @ApiCreatedResponse({ type: EvalCaseViewDto })
  createCase(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: CreateEvalCaseDto,
  ): Promise<EvalCaseViewDto> {
    return this.evals.createCase(user, id, dto);
  }

  @Post("datasets/:datasetId/import-from-session")
  @WriteGuard("agent-evals", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "从脱敏生产会话收获回归评测用例（支持 dryRun 预览）",
    description:
      "校验目标评测集写权限与源会话读权限（发起人/交接接收人/管理员），提取首轮提示词、助手最终回复与成功工具里程碑，经密钥/PII 脱敏后预览或写入 eval_cases。",
  })
  @ApiOkResponse({ type: HarvestFromSessionResultDto })
  importCaseFromSession(
    @CurrentUser() user: AuthUser,
    @Param("datasetId", ParseUuidShapePipe) datasetId: string,
    @Body() dto: ImportEvalCaseFromSessionDto,
  ): Promise<HarvestFromSessionResultDto> {
    return this.harvester.harvestFromSession(
      datasetId,
      dto.sessionId,
      dto,
      user,
    );
  }

  @Get("datasets/:id")
  @ApiOperation({ summary: "读取评测集详情（含用例数与最近运行摘要）" })
  @ApiOkResponse({ type: EvalDatasetViewDto })
  getDataset(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<EvalDatasetViewDto> {
    return this.evals.getDataset(user, id);
  }

  @Patch("datasets/:id")
  @WriteGuard("agent-evals", { scope: "authenticated" })
  @ApiOperation({ summary: "更新评测集（创建者或管理员）" })
  @ApiOkResponse({ type: EvalDatasetViewDto })
  updateDataset(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateEvalDatasetDto,
  ): Promise<EvalDatasetViewDto> {
    return this.evals.updateDataset(user, id, dto);
  }

  @Delete("datasets/:id")
  @WriteGuard("agent-evals", { scope: "authenticated" })
  @HttpCode(204)
  @ApiOperation({
    summary: "删除评测集（创建者或管理员；事务级联删用例/运行/结果）",
  })
  @ApiNoContentResponse({ description: "已删除" })
  removeDataset(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<void> {
    return this.evals.removeDataset(user, id);
  }

  // ── 评测用例 ──────────────────────────────────────────────────────────

  @Patch("cases/:id")
  @WriteGuard("agent-evals", { scope: "authenticated" })
  @ApiOperation({ summary: "更新评测用例（所属评测集创建者或管理员）" })
  @ApiOkResponse({ type: EvalCaseViewDto })
  updateCase(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateEvalCaseDto,
  ): Promise<EvalCaseViewDto> {
    return this.evals.updateCase(user, id, dto);
  }

  @Delete("cases/:id")
  @WriteGuard("agent-evals", { scope: "authenticated" })
  @HttpCode(204)
  @ApiOperation({
    summary: "删除评测用例（所属评测集创建者或管理员；历史运行快照不受影响）",
  })
  @ApiNoContentResponse({ description: "已删除" })
  removeCase(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<void> {
    return this.evals.removeCase(user, id);
  }

  // ── 评测运行 ──────────────────────────────────────────────────────────

  @Post("datasets/:id/runs")
  @WriteGuard("agent-evals", { scope: "authenticated" })
  @ApiOperation({
    summary: "发起评测运行（评测集创建者或管理员）",
    description:
      "要求评测集至少有一条用例，否则 400 AGENT_EVAL_EMPTY_DATASET；创建运行时快照全部用例生成结果行。",
  })
  @ApiCreatedResponse({ type: EvalRunDetailDto })
  createRun(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: CreateEvalRunDto,
  ): Promise<EvalRunDetailDto> {
    return this.evals.createRun(user, id, dto);
  }

  @Get("runs")
  @ApiOperation({
    summary: "分页列出运行（按评测集可见性过滤；可按 datasetId / status 收窄）",
  })
  @ApiOkResponse({ type: EvalRunListDto })
  listRuns(
    @CurrentUser() user: AuthUser,
    @Query() query: ListEvalRunsQueryDto,
  ): Promise<EvalRunListDto> {
    return this.evals.listRuns(user, query);
  }

  @Get("runs/:runId/failure-taxonomy")
  @ApiOperation({
    summary:
      "获取单次评测运行的失败根因 Pareto 分析报告（纯确定性、零 LLM 成本）",
    description:
      "基于该次运行的评测结果与 LLM Judge 裁决，将失败用例归入 8 类标准根因桶并输出 Pareto 排序、累计占比与修复建议。",
  })
  @ApiOkResponse({ type: EvalRunFailureTaxonomyDto })
  getRunFailureTaxonomy(
    @CurrentUser() user: AuthUser,
    @Param("runId", ParseUuidShapePipe) runId: string,
  ): Promise<EvalRunFailureTaxonomyDto> {
    return this.evals.getRunFailureTaxonomy(user, runId);
  }

  @Get("runs/:id")
  @ApiOperation({ summary: "读取运行详情（含逐条结果快照与提交状态）" })
  @ApiOkResponse({ type: EvalRunDetailDto })
  getRun(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<EvalRunDetailDto> {
    return this.evals.getRun(user, id);
  }

  @Patch("runs/:runId/results/:resultId")
  @WriteGuard("agent-evals", { scope: "authenticated" })
  @ApiOperation({
    summary: "提交单条评测结果（运行创建者或管理员）",
    description:
      "运行必须为 running，否则 409 AGENT_EVAL_INVALID_STATE；提交后按权重重算通过率，全部结算后自动完成运行并返回最新详情。",
  })
  @ApiOkResponse({ type: EvalRunDetailDto })
  submitResult(
    @CurrentUser() user: AuthUser,
    @Param("runId", ParseUuidShapePipe) runId: string,
    @Param("resultId", ParseUuidShapePipe) resultId: string,
    @Body() dto: SubmitEvalResultDto,
  ): Promise<EvalRunDetailDto> {
    return this.evals.submitResult(user, runId, resultId, dto);
  }

  @Post("runs/:id/cancel")
  @WriteGuard("agent-evals", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "取消运行（运行创建者或管理员；running → cancelled）",
    description:
      "已完成 / 已取消运行重复取消返回 409 AGENT_EVAL_INVALID_STATE。",
  })
  @ApiOkResponse({ type: EvalRunViewDto })
  cancelRun(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<EvalRunViewDto> {
    return this.evals.cancelRun(user, id);
  }
}
