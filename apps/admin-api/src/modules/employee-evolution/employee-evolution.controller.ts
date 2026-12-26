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
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiTooManyRequestsResponse,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  ApproveEvolutionProposalResponseDto,
  CreateEvolutionProposalDto,
  EvolutionProposalListResponseDto,
  EvolutionProposalResponseDto,
  ListEvolutionProposalsQueryDto,
  RecordSalienceResponseDto,
  RecordSalienceSignalDto,
  ResolveEvolutionProposalDto,
  RunReflectionDto,
  RunReflectionResponseDto,
} from "./dto/employee-evolution.dto";
import { EmployeeEvolutionService } from "./employee-evolution.service";

/**
 * 数字员工受控自进化提案与反思显著性接口 ——
 * `/api/employees/:employeeId/evolution-proposals`。
 *
 * 权限与路由规范：
 * - 类级 `JwtAuthGuard` + `@Roles(UserRole.ADMIN)`（绝不与 `@WriteGuard` 共用）；
 * - 静态路由（`reflect`、`salience`）严格声明在 `:proposalId` 参数路由之前；
 * - 批准提案仅暂存新草稿 `EmployeeVersion` 或草稿 `Sop`，绝不静默改动线上已发布版本。
 */
@ApiTags("Employee Evolution")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("employees/:employeeId/evolution-proposals")
export class EmployeeEvolutionController {
  constructor(private readonly service: EmployeeEvolutionService) {}

  @Get()
  @ApiOperation({
    summary: "列出数字员工的自进化提案与当前反思显著性状态",
    description:
      "支持按 status 与 proposalType 过滤分页，并附带当前 salienceScore、阈值与冷却窗口状态。",
  })
  @ApiParam({ name: "employeeId", description: "数字员工 UUID" })
  @ApiOkResponse({ type: EvolutionProposalListResponseDto })
  @ApiNotFoundResponse({ description: "EMPLOYEE_EVOLUTION_EMPLOYEE_NOT_FOUND" })
  listProposals(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Query() query: ListEvolutionProposalsQueryDto,
  ): Promise<EvolutionProposalListResponseDto> {
    return this.service.listProposals(employeeId, query);
  }

  @Post("reflect")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "触发基于真实证据的确定性反思聚类并生成进化提案草稿",
    description:
      "汇总近期失败运行、审批拒绝/策略阻断、负向反馈与高频非私密记忆，生成带证据回链的草稿提案，并重置显著性分数与设置冷却窗口。",
  })
  @ApiParam({ name: "employeeId", description: "数字员工 UUID" })
  @ApiOkResponse({ type: RunReflectionResponseDto })
  @ApiNotFoundResponse({ description: "EMPLOYEE_EVOLUTION_EMPLOYEE_NOT_FOUND" })
  @ApiTooManyRequestsResponse({
    description: "EMPLOYEE_EVOLUTION_REFLECTION_COOLDOWN",
  })
  reflect(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Body() dto: RunReflectionDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<RunReflectionResponseDto> {
    return this.service.reflect(employeeId, dto, user);
  }

  @Post("salience")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "记录一次异常显著性信号并判断是否跨越反思阈值",
    description:
      "按 failure (+3)、rejection (+2)、negative_feedback (+2) 原子累加显著性分数，返回是否达到阈值（默认 10）及冷却状态。",
  })
  @ApiParam({ name: "employeeId", description: "数字员工 UUID" })
  @ApiOkResponse({ type: RecordSalienceResponseDto })
  @ApiNotFoundResponse({ description: "EMPLOYEE_EVOLUTION_EMPLOYEE_NOT_FOUND" })
  recordSalience(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Body() dto: RecordSalienceSignalDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<RecordSalienceResponseDto> {
    return this.service.recordSalienceSignal(employeeId, dto, user);
  }

  @Post()
  @ApiOperation({
    summary: "人工创建一条数字员工自进化提案草稿",
    description:
      "允许运维/管理员手工录入 append_lesson / refine_constraint / graduate_to_sop 提案草稿进入受控审批流。",
  })
  @ApiParam({ name: "employeeId", description: "数字员工 UUID" })
  @ApiCreatedResponse({ type: EvolutionProposalResponseDto })
  @ApiBadRequestResponse({ description: "EMPLOYEE_EVOLUTION_INVALID_PATCH" })
  @ApiNotFoundResponse({ description: "EMPLOYEE_EVOLUTION_EMPLOYEE_NOT_FOUND" })
  createManual(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Body() dto: CreateEvolutionProposalDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<EvolutionProposalResponseDto> {
    return this.service.createManualProposal(employeeId, dto, user);
  }

  @Get(":proposalId")
  @ApiOperation({ summary: "获取单条数字员工自进化提案详情" })
  @ApiParam({ name: "employeeId", description: "数字员工 UUID" })
  @ApiParam({ name: "proposalId", description: "提案 UUID" })
  @ApiOkResponse({ type: EvolutionProposalResponseDto })
  @ApiNotFoundResponse({ description: "EMPLOYEE_EVOLUTION_PROPOSAL_NOT_FOUND" })
  getProposal(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Param("proposalId", ParseUuidShapePipe) proposalId: string,
  ): Promise<EvolutionProposalResponseDto> {
    return this.service.getProposal(employeeId, proposalId);
  }

  @Post(":proposalId/approve")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "批准提案并一键暂存草稿 EmployeeVersion 或草稿 SOP（永不静默发布）",
    description:
      "原子校验提案处于 draft 状态且员工未归档，应用结构化补丁暂存新草稿资产并记录血缘与审计日志。",
  })
  @ApiParam({ name: "employeeId", description: "数字员工 UUID" })
  @ApiParam({ name: "proposalId", description: "提案 UUID" })
  @ApiOkResponse({ type: ApproveEvolutionProposalResponseDto })
  @ApiBadRequestResponse({
    description:
      "EMPLOYEE_EVOLUTION_EMPLOYEE_ARCHIVED / EMPLOYEE_EVOLUTION_INVALID_PATCH",
  })
  @ApiNotFoundResponse({ description: "EMPLOYEE_EVOLUTION_PROPOSAL_NOT_FOUND" })
  @ApiConflictResponse({ description: "EMPLOYEE_EVOLUTION_PROPOSAL_NOT_DRAFT" })
  approve(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Param("proposalId", ParseUuidShapePipe) proposalId: string,
    @Body() dto: ResolveEvolutionProposalDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<ApproveEvolutionProposalResponseDto> {
    return this.service.approveProposal(employeeId, proposalId, dto, user);
  }

  @Post(":proposalId/reject")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "拒绝自进化提案草稿并留存审计理由",
    description: "仅允许 draft 状态原子流转为 rejected，可选附带拒绝说明。",
  })
  @ApiParam({ name: "employeeId", description: "数字员工 UUID" })
  @ApiParam({ name: "proposalId", description: "提案 UUID" })
  @ApiOkResponse({ type: EvolutionProposalResponseDto })
  @ApiNotFoundResponse({ description: "EMPLOYEE_EVOLUTION_PROPOSAL_NOT_FOUND" })
  @ApiConflictResponse({ description: "EMPLOYEE_EVOLUTION_PROPOSAL_NOT_DRAFT" })
  reject(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Param("proposalId", ParseUuidShapePipe) proposalId: string,
    @Body() dto: ResolveEvolutionProposalDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<EvolutionProposalResponseDto> {
    return this.service.rejectProposal(employeeId, proposalId, dto, user);
  }
}
