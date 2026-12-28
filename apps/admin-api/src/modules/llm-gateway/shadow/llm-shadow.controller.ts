import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  CreateLlmShadowRuleDto,
  DeleteLlmShadowRuleResponseDto,
  GetLlmShadowReportsQueryDto,
  ListLlmShadowRulesQueryDto,
  LlmShadowReportResponseDto,
  LlmShadowRuleListResponseDto,
  LlmShadowRuleViewDto,
  RecordLlmShadowSampleDto,
  RecordLlmShadowSampleResponseDto,
  UpdateLlmShadowRuleDto,
} from "./dto/llm-shadow.dto";
import { LlmShadowService } from "./llm-shadow.service";

/**
 * LLM 网关灰度影子流量镜像（Dark-Launch / Shadow-Traffic）管理面控制器 ——
 * `/api/admin/llm-gateway/shadow`。
 *
 * 鉴权与路由规范：
 *  - 类级 `@UseGuards(JwtAuthGuard)`（配合全局 `RolesGuard`）+ 方法级显式 `@Roles(...)`；
 *  - 严禁与 `@WriteGuard` 共用；
 *  - 静态路由（`rules`、`reports`）严格声明在 `:id` 参数路由之前。
 */
@ApiTags("LLM 网关管理")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("admin/llm-gateway/shadow")
export class LlmShadowController {
  constructor(private readonly shadowService: LlmShadowService) {}

  @Get("rules")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "列出 LLM 网关影子镜像规则（支持按别名与启停状态筛选）",
  })
  @ApiOkResponse({ type: LlmShadowRuleListResponseDto })
  listRules(
    @Query() query: ListLlmShadowRulesQueryDto,
  ): Promise<LlmShadowRuleListResponseDto> {
    return this.shadowService.listRules(query);
  }

  @Get("reports")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "查询 LLM 网关影子流量并排对照报告（P50/P95 延迟、节省率、一致性与错误率）",
  })
  @ApiOkResponse({ type: LlmShadowReportResponseDto })
  @ApiBadRequestResponse({ description: "查询参数非法" })
  getReports(
    @Query() query: GetLlmShadowReportsQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<LlmShadowReportResponseDto> {
    return this.shadowService.getReports(query, new Date(), user);
  }

  @Post("rules")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: "创建 LLM 网关影子镜像规则（仅 ADMIN，写审计日志）",
  })
  @ApiCreatedResponse({ type: LlmShadowRuleViewDto })
  @ApiBadRequestResponse({ description: "规则参数非法" })
  @ApiForbiddenResponse({ description: "仅管理员可操作" })
  createRule(
    @Body() dto: CreateLlmShadowRuleDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<LlmShadowRuleViewDto> {
    return this.shadowService.createRule(dto, user);
  }

  @Patch("rules/:id")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "更新或启停 LLM 网关影子镜像规则（仅 ADMIN，写审计日志）",
  })
  @ApiParam({ name: "id", description: "影子镜像规则 UUID" })
  @ApiOkResponse({ type: LlmShadowRuleViewDto })
  @ApiBadRequestResponse({ description: "更新参数非法" })
  @ApiNotFoundResponse({ description: "影子规则不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可操作" })
  updateRule(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateLlmShadowRuleDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<LlmShadowRuleViewDto> {
    return this.shadowService.updateRule(id, dto, user);
  }

  @Delete("rules/:id")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "删除 LLM 网关影子镜像规则及关联样本（仅 ADMIN，写审计日志）",
  })
  @ApiParam({ name: "id", description: "影子镜像规则 UUID" })
  @ApiOkResponse({ type: DeleteLlmShadowRuleResponseDto })
  @ApiNotFoundResponse({ description: "影子规则不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可操作" })
  deleteRule(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<DeleteLlmShadowRuleResponseDto> {
    return this.shadowService.deleteRule(id, user);
  }

  @Post("rules/:id/record-sample")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      "写入单次主/影子并排对照样本（强制脱敏差异预览、校验每日预算上限与过期并按需自动暂停，仅 ADMIN）",
  })
  @ApiParam({ name: "id", description: "影子镜像规则 UUID" })
  @ApiCreatedResponse({ type: RecordLlmShadowSampleResponseDto })
  @ApiBadRequestResponse({ description: "样本参数非法" })
  @ApiNotFoundResponse({ description: "影子规则不存在" })
  @ApiConflictResponse({
    description: "规则已禁用、已过期或已达每日成本预算上限",
  })
  @ApiForbiddenResponse({ description: "仅管理员可操作" })
  recordSample(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: RecordLlmShadowSampleDto,
  ): Promise<RecordLlmShadowSampleResponseDto> {
    return this.shadowService.recordSample(id, dto);
  }
}
