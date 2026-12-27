import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import {
  AnalyzePromptPrefixRequestDto,
  AnalyzePromptPrefixResponseDto,
  PromptCacheReportQueryDto,
  PromptCacheReportResponseDto,
} from "./dto/prompt-cache-advisor.dto";
import { PromptCacheAdvisorService } from "./prompt-cache-advisor.service";

/**
 * Prompt-Cache Prefix Stability & KV-Cache Hit-Rate Optimizer Controller.
 *
 * Route prefix: `admin/llm-gateway/prompt-cache-advisor` (mounted under global `/api`):
 * - `GET  /api/admin/llm-gateway/prompt-cache-advisor/report?windowDays=14`
 *   Aggregates `ai_usage_ledger` KV-cache hit ratios, realized savings, and missed savings
 *   by provider and model (fail-open to empty summary when unavailable).
 * - `POST /api/admin/llm-gateway/prompt-cache-advisor/analyze-prefix` (HTTP 200)
 *   Audits a system prompt, tool declarations, messages, and inter-turn interval for 6
 *   KV-cache-busting anti-patterns, scrubs secrets before echoing snippets, and returns
 *   findings, canonical reordered prefix layout diff, and projected monthly USD savings.
 */
@ApiTags("LLM 网关 Prompt Cache 前缀稳定性分析")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("admin/llm-gateway/prompt-cache-advisor")
export class PromptCacheAdvisorController {
  constructor(private readonly advisor: PromptCacheAdvisorService) {}

  @Get("report")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "聚合 ai_usage_ledger 的 KV-Cache 命中率、实际节省与错失节省（按 Provider 与模型拆分，fail-open）",
  })
  @ApiOkResponse({
    type: PromptCacheReportResponseDto,
    description: "Prompt Cache 命中率与微美元节省报告",
  })
  async getReport(
    @Query() query: PromptCacheReportQueryDto,
  ): Promise<PromptCacheReportResponseDto> {
    return this.advisor.getReport(query?.windowDays);
  }

  @Post("analyze-prefix")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "检测系统提示词、工具声明与轮次间隔中的 6 类 KV-Cache 破坏反模式并输出重排方案与月度省费估算",
  })
  @ApiOkResponse({
    type: AnalyzePromptPrefixResponseDto,
    description: "前缀稳定性评分、反模式诊断、重排布局差异与月度节省估算",
  })
  async analyzePrefix(
    @Body() dto: AnalyzePromptPrefixRequestDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<AnalyzePromptPrefixResponseDto> {
    const isAdmin =
      !!user && !isApiKeyUser(user) && user.role === UserRole.ADMIN;
    return this.advisor.analyzePrefix(dto, { isAdmin });
  }
}
