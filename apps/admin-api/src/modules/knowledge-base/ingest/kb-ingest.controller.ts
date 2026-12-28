import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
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

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import {
  DeleteKbSourceQueryDto,
  IngestPageDto,
  KbIngestResultDto,
  KbSourceListDto,
  ListKbSourcesQueryDto,
} from "./dto/kb-ingest.dto";
import { KbIngestService } from "./kb-ingest.service";

/**
 * 知识库网页导入面（W6-7）——挂在既有的 `/kb-docs` 前缀下。
 *
 * ## 路由顺序（重要）
 *
 * `GET /kb-docs/sources` 与既有 `GET /kb-docs/:id` 同形。Nest 按模块
 * `controllers` 数组顺序注册路由，故 `knowledge-base.module.ts` 必须把
 * **本控制器排在 `KbDocController` 之前**——否则 `/sources` 会先命中
 * `:id` 并被 UUID 管道 400 掉。
 *
 * ## 授权
 *
 * - 类级 `JwtAuthGuard`（读面）；
 * - 三个写端点声明 `@WriteGuard("kb-ingest", { scope: "authenticated" })`：
 *   数据归属在 service 内按当前 JWT 用户强制（来源按 `createdByUserId` 隔离，
 *   越权读 / 改 / 删统一 404），不需要 ownership 证据通道；
 * - `purgeDoc=true` 的管理员收紧在 service 内判定（同一端点对普通用户开放
 *   "只删来源"，不能用类级 `@Roles(ADMIN)` 表达）。
 */
@ApiTags("Knowledge Base")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("kb-docs")
export class KbIngestController {
  constructor(private readonly ingestService: KbIngestService) {}

  @Post("ingest")
  @WriteGuard("kb-ingest", { scope: "authenticated" })
  @ApiOperation({
    summary: "粘贴 URL 导入网页为知识文档（创建或复用来源并立即同步抓取）",
    description:
      "只允许 http/https，且必须通过 SSRF 防护（内网 / 回环 / 云元数据地址一律拒绝，不跟随重定向）。" +
      "响应体上限 2MB、超时 10s；正文少于 200 字记为失败。同一 URL 只保留一条来源。",
  })
  @ApiCreatedResponse({ type: KbIngestResultDto })
  ingest(
    @CurrentUser() user: AuthUser,
    @Body() dto: IngestPageDto,
  ): Promise<KbIngestResultDto> {
    return this.ingestService.ingest(user, dto);
  }

  @Get("sources")
  @ApiOperation({ summary: "当前用户导入的网页来源列表（可按状态筛选）" })
  @ApiOkResponse({ type: KbSourceListDto })
  listSources(
    @CurrentUser() user: AuthUser,
    @Query() query: ListKbSourcesQueryDto,
  ): Promise<KbSourceListDto> {
    return this.ingestService.list(user, query);
  }

  @Post("sources/:id/resync")
  @WriteGuard("kb-ingest", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "重同步一个网页来源",
    description:
      "内容指纹未变时只更新抓取时间、不产生新的文档版本；内容变化时更新既有文档并保留历史版本。",
  })
  @ApiOkResponse({ type: KbIngestResultDto })
  resync(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<KbIngestResultDto> {
    return this.ingestService.resync(user, id);
  }

  @Delete("sources/:id")
  @WriteGuard("kb-ingest", { scope: "authenticated" })
  @HttpCode(204)
  @ApiOperation({
    summary: "删除网页来源（默认只删来源行，文档保留）",
    description: "purgeDoc=true 时同时归档生成的文档，该分支仅 ADMIN 可用。",
  })
  @ApiNoContentResponse({ description: "已删除来源" })
  remove(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: DeleteKbSourceQueryDto,
  ): Promise<void> {
    return this.ingestService.remove(user, id, query);
  }
}
