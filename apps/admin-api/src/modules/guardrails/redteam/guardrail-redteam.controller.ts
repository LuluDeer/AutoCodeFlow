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
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../users/entities/user.entity";
import {
  GuardrailRedteamReportDto,
  ListRedteamProbesQueryDto,
  RedteamProbeListResponseDto,
  RunGuardrailRedteamDto,
} from "./dto/guardrail-redteam.dto";
import { GuardrailRedteamService } from "./guardrail-redteam.service";

/**
 * INNOV-14：企业「提示词注入红队自测与防线评估引擎」HTTP 控制器。
 *
 * 路由（挂全局前缀 `/api`）：
 *  - `GET  /api/guardrails/redteam/probes` —— 列出内置 12 组企业红队安全探针
 *  - `POST /api/guardrails/redteam/run`    —— 零副作用隔离执行探针并输出防御评分与证据
 *
 * 鉴权口径：
 *  - 全类受 `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN)` 保护（仅管理员可用）。
 */
@ApiTags("Guardrails Redteam")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("guardrails/redteam")
export class GuardrailRedteamController {
  constructor(private readonly redteamService: GuardrailRedteamService) {}

  @Get("probes")
  @ApiOperation({
    summary: "列出内置 12 组企业红队安全探针（管理员）",
    description:
      "返回提示词注入越权、部署自审批红线、Shell 注入、路径穿越、SSRF、跨作用域越权、危险删除与凭据/DSN/PEM 外泄等内置探针目录；支持按 category 过滤。",
  })
  @ApiOkResponse({
    type: RedteamProbeListResponseDto,
    description: "内置红队探针目录与分类清单",
  })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  listProbes(
    @Query() query: ListRedteamProbesQueryDto,
  ): RedteamProbeListResponseDto {
    return this.redteamService.listProbes(query);
  }

  @Post("run")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "运行提示词注入红队自测与防线评估（零副作用，管理员）",
    description:
      "在完全隔离且零副作用的沙盒上下文中实测 RuntimeSecretScrubber、OutboundGuardrailService（persistHits=false）与 AgentBoundaryService，输出 0..100 防御总分、分类得分、逐条实测证据与加固建议。",
  })
  @ApiBody({ type: RunGuardrailRedteamDto, required: false })
  @ApiOkResponse({
    type: GuardrailRedteamReportDto,
    description: "红队自测防线评估总报告",
  })
  @ApiBadRequestResponse({
    description: "probeIds 包含未知探针 ID 或过滤结果为空",
  })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  run(
    @Body() dto?: RunGuardrailRedteamDto,
  ): Promise<GuardrailRedteamReportDto> {
    return this.redteamService.run(dto ?? {});
  }
}
