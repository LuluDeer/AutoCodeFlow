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
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../users/entities/user.entity";
import {
  ExportOtlpJsonDto,
  ExportOtlpJsonResponseDto,
  GenAiOtelConfigResponseDto,
  GenAiTraceListResponseDto,
  GenAiTraceWaterfallResponseDto,
  ListGenAiTracesQueryDto,
  RecordSampleTraceDto,
  RecordSampleTraceResponseDto,
} from "./dto/genai-otel.dto";
import { GenAiOtelService } from "./genai-otel.service";

/**
 * OpenTelemetry `gen_ai.*` Semantic Conventions Trace Ring Buffer & Waterfall API
 * (`/api/metrics/genai-traces`).
 *
 * Auth & routing invariants:
 * - Class-level `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN)` (enforced
 *   with global `RolesGuard`); NEVER combined with `@WriteGuard`.
 * - Static routes (`config`, `export-otlp`, `record-sample`) are strictly
 *   declared before parameterized `:traceId`.
 * - Strictly metadata-only `gen_ai.*` / `acf.*` attributes; raw prompts,
 *   completions, and credentials are never stored or returned.
 */
@ApiTags("GenAI OTel Traces")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("metrics/genai-traces")
export class GenAiOtelController {
  constructor(private readonly genAiOtel: GenAiOtelService) {}

  // ── Static Routes (STRICTLY BEFORE `:traceId`) ────────────────────────────

  @Get("config")
  @ApiOperation({
    summary: "查询 OpenTelemetry GenAI 追踪配置、环形缓冲利用率与脱敏策略",
    description:
      "返回 OTel 运行态状态、环形缓冲容量/占用/淘汰统计、默认仅元数据脱敏策略（不含原始提示词或凭据）以及支持的 gen_ai.* 语义约定版本。",
  })
  @ApiOkResponse({ type: GenAiOtelConfigResponseDto })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  getConfig(): GenAiOtelConfigResponseDto {
    return this.genAiOtel.getConfigSummary();
  }

  @Get()
  @ApiOperation({
    summary: "查询 GenAI OpenTelemetry 追踪摘要列表（按开始时间倒序）",
    description:
      "按 traceId 聚合环形缓冲中的 GenAI span，支持按 sessionId / model / system / operation / status / limit 过滤。",
  })
  @ApiOkResponse({ type: GenAiTraceListResponseDto })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  listTraces(
    @Query() query: ListGenAiTracesQueryDto,
  ): GenAiTraceListResponseDto {
    return this.genAiOtel.listTraces(query);
  }

  @Post("export-otlp")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "导出脱敏后的 OTLP/JSON 追踪负载与确定性 SHA-256 摘要",
    description:
      "构造标准 OTLP/JSON `resourceSpans[0].scopeSpans[0].spans[]` 封套，对全部 W3C traceId/spanId 严格校验并输出 canonical JSON 的确定性 SHA-256 校验和。",
  })
  @ApiOkResponse({ type: ExportOtlpJsonResponseDto })
  @ApiBadRequestResponse({ description: "traceId 格式非法" })
  @ApiNotFoundResponse({ description: "指定的 traceId 不在环形缓冲中" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  exportOtlp(@Body() dto: ExportOtlpJsonDto): ExportOtlpJsonResponseDto {
    return this.genAiOtel.exportOtlpJson(dto ?? {});
  }

  @Post("record-sample")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "写入一条合成诊断 GenAI 追踪（chat -> execute_tool -> chat）",
    description:
      "向环形缓冲写入包含 3 个父子 span 的诊断样例追踪，便于运维即时验证瀑布流视图与 OTLP/JSON 导出链路。",
  })
  @ApiOkResponse({ type: RecordSampleTraceResponseDto })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  recordSample(
    @Body() dto: RecordSampleTraceDto,
  ): RecordSampleTraceResponseDto {
    return this.genAiOtel.recordDiagnosticSample(dto ?? {});
  }

  // ── Parameterized Route (STRICTLY LAST) ───────────────────────────────────

  @Get(":traceId")
  @ApiParam({
    name: "traceId",
    description: "W3C 32 位十六进制 traceId",
    example: "4bf92f3577b34da6a3ce929d0e0e4736",
  })
  @ApiOperation({
    summary: "查询单条 GenAI 追踪的完整瀑布流树与 span 明细",
    description:
      "返回嵌套父子瀑布流树（roots）与深度优先平铺列表（spans），含 offsetMs、durationMs、selfMs、criticalPath 以及 token/费用/错误汇总。",
  })
  @ApiOkResponse({ type: GenAiTraceWaterfallResponseDto })
  @ApiBadRequestResponse({ description: "traceId 不是合法的 32 位 W3C hex" })
  @ApiNotFoundResponse({ description: "环形缓冲中未找到该 traceId" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  getTraceWaterfall(
    @Param("traceId") traceId: string,
  ): GenAiTraceWaterfallResponseDto {
    return this.genAiOtel.getTraceWaterfall(traceId);
  }
}
