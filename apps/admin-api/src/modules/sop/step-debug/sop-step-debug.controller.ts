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
  DebugSopStepRequestDto,
  DebugSopStepResponseDto,
  SopSchemaResponseDto,
  ValidateSopMarkdownDto,
  ValidateSopMarkdownResponseDto,
} from "./dto/sop-step-debug.dto";
import { SopStepDebugService } from "./sop-step-debug.service";

/**
 * SOP 参数化表单提取、发布前静态校验与隔离单步干跑调试控制器（零写库、零生产变更）。
 *
 * - 鉴权：类级 `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN, UserRole.USER)`（不叠加 `@WriteGuard`，
 *   与 `write-guard-coverage.spec.ts` / `route-authz-matrix.spec.ts` 角色门控口径保持一致）；
 * - 路由顺序：静态路径 `POST validate-markdown` 严格声明在动态参数路径 `:sopId/*` 之前。
 */
@ApiTags("sop-step-debug")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("sop-step-debug")
export class SopStepDebugController {
  constructor(private readonly stepDebugService: SopStepDebugService) {}

  @Post("validate-markdown")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "SOP 参数化发布前静态校验与 Schema 自动提取（零写库）",
    description:
      "静态解析 parameters[]、stepGates[] 与有序步骤，校验未声明占位符、必填默认值/参数、悬空步骤闸门、重复 stepKey、无效 outputSchema 与正文安全规则，并输出候选参数化建议。",
  })
  @ApiOkResponse({ type: ValidateSopMarkdownResponseDto })
  @ApiBadRequestResponse({ description: "请求体格式不合法" })
  validateMarkdown(
    @Body() dto: ValidateSopMarkdownDto,
  ): ValidateSopMarkdownResponseDto {
    return this.stepDebugService.validateMarkdown(dto);
  }

  @Get(":sopId/schema")
  @ApiOperation({
    summary: "提取已保存 SOP 的类型化启动表单参数 Schema、步骤与审批闸门",
    description:
      "按可读性策略加载 SOP，解析 parameters[]、steps[]、stepGates[] 与候选参数建议并返回完整组装 Markdown（不存在或无权查看返回 404）。",
  })
  @ApiParam({ name: "sopId", format: "uuid", description: "SOP ID" })
  @ApiOkResponse({ type: SopSchemaResponseDto })
  @ApiNotFoundResponse({ description: "SOP_NOT_FOUND" })
  async getSchema(
    @Param("sopId", ParseUuidShapePipe) sopId: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<SopSchemaResponseDto> {
    return this.stepDebugService.getSchema(sopId, user);
  }

  @Post(":sopId/debug-step")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "隔离单步干跑调试（强制 dryRunTools=true，零生产变更）",
    description:
      "加载已保存 SOP 或使用内联 markdown 草稿（sopId 支持 UUID 或 draft），校验提交参数、注入脱敏模拟上游输出渲染目标步骤 Prompt、评估步骤审批闸门并按 outputSchema 校验示例输出。",
  })
  @ApiParam({
    name: "sopId",
    description: "SOP ID（UUID，或未保存草稿调试时传 draft）",
  })
  @ApiOkResponse({ type: DebugSopStepResponseDto })
  @ApiBadRequestResponse({
    description: "dryRunTools=false、步骤不存在或参数形态错误",
  })
  @ApiNotFoundResponse({ description: "SOP_NOT_FOUND" })
  async debugStep(
    @Param("sopId") sopId: string,
    @Body() dto: DebugSopStepRequestDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<DebugSopStepResponseDto> {
    return this.stepDebugService.debugStep(sopId, dto, user);
  }
}
