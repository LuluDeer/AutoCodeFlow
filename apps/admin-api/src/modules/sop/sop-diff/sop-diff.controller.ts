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
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import {
  SopDiffPreviewRequestDto,
  SopDiffResponseDto,
  SopVersionDiffQueryDto,
} from "./dto/sop-diff.dto";
import { SopDiffService } from "./sop-diff.service";

/**
 * SOP 版本结构化对比与安全变更审计控制器（零写库）。
 *
 * 权限声明与 `SopValidateController` 对齐：
 * - 类级仅挂 `@UseGuards(JwtAuthGuard)`，不与 `@Roles` 共存；
 * - `GET /api/sops/:sopId/diff` 走 JWT + 服务层 SOP 只读可见性校验；
 * - `POST /api/sops/diff-preview` 显式登记 `@WriteGuard("sop", { scope: "authenticated" })`。
 */
@ApiTags("sop")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("sops")
export class SopDiffController {
  constructor(private readonly sopDiffService: SopDiffService) {}

  @Post("diff-preview")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("sop", { scope: "authenticated" })
  @ApiOperation({
    summary: "SOP 草稿实时结构化对比与安全变更审计（零落库）",
    description:
      "传入 baseMarkdown 与 targetMarkdown，实时计算 YAML front-matter 键值差异、步骤列表差异、Markdown 行级 hunks diff 与安全变更风险告警。",
  })
  @ApiOkResponse({ type: SopDiffResponseDto })
  previewDiff(@Body() dto: SopDiffPreviewRequestDto): SopDiffResponseDto {
    return this.sopDiffService.diffPreview(dto);
  }

  @Get(":sopId/diff")
  @ApiOperation({
    summary: "对比指定 SOP 的任意两个版本并输出安全变更审计报告",
    description:
      "缺省 toVersion 取当前最新版，缺省 fromVersion 取上一版本；支持将版本号设为 draft 对比工作副本。",
  })
  @ApiParam({ name: "sopId", format: "uuid", description: "SOP ID" })
  @ApiOkResponse({ type: SopDiffResponseDto })
  async diffVersions(
    @Param("sopId", ParseUuidShapePipe) sopId: string,
    @Query() query: SopVersionDiffQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<SopDiffResponseDto> {
    return this.sopDiffService.diffVersions(sopId, query, user);
  }
}
