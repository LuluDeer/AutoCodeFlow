import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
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
  ApiTags,
} from "@nestjs/swagger";
import type { Response } from "express";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  CreateEvidencePackDto,
  DownloadEvidencePackQueryDto,
  EvidencePackDetailDto,
  EvidencePackListDto,
  EvidencePackVerifyDto,
  ListEvidencePacksQueryDto,
  SealEvidencePackDto,
} from "./dto/evidence-pack.dto";
import { EvidencePacksService } from "./evidence-packs.service";

/**
 * W44-14（r78 K5）：企业合规与离职交接证据包归档导出 —— `/api/evidence-packs`（仅 ADMIN）。
 *
 * 授权形态：类级 `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN)`（由全局 RolesGuard 强制），
 * 符合 `write-guard-coverage.spec.ts` 与 `route-authz-matrix.spec.ts` 的「`@Roles` 与 `@WriteGuard` 不共存」
 * 强守卫规则（同 `DataRetentionController` 范式）。
 */
@ApiTags("Evidence Packs")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("evidence-packs")
export class EvidencePacksController {
  constructor(private readonly evidencePacks: EvidencePacksService) {}

  @Get()
  @ApiOperation({
    summary: "分页查询合规证据包列表（仅 ADMIN）",
    description:
      "支持按 scopeType / scopeId / status / keyword 过滤；列表投影不含大字段 bundle_json / markdown_summary。",
  })
  @ApiOkResponse({ type: EvidencePackListDto })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  listPacks(
    @Query() query: ListEvidencePacksQueryDto,
  ): Promise<EvidencePackListDto> {
    return this.evidencePacks.listPacks(query);
  }

  @Post()
  @ApiOperation({
    summary: "按员工 / 项目 / 用户与时间周期生成脱敏证据包（仅 ADMIN）",
    description:
      "容错只读聚合会话、交付物、审批、审计事件与成本汇总（子源表异常标 degraded 而不中断），脱敏后计算规范化 SHA-256 指纹并归档。",
  })
  @ApiCreatedResponse({ type: EvidencePackDetailDto })
  @ApiBadRequestResponse({ description: "范围标识或时间周期不合法" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  createPack(
    @Body() dto: CreateEvidencePackDto,
    @CurrentUser() user: AuthUser,
  ): Promise<EvidencePackDetailDto> {
    return this.evidencePacks.createPack(dto, user);
  }

  @Get(":id")
  @ApiOperation({
    summary: "获取单份证据包完整详情（仅 ADMIN）",
    description:
      "返回档案元数据、摘要计数、脱敏结构化 bundle_json 与 Markdown 执行摘要。",
  })
  @ApiOkResponse({ type: EvidencePackDetailDto })
  @ApiNotFoundResponse({ description: "证据包不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  getPack(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<EvidencePackDetailDto> {
    return this.evidencePacks.getPack(id);
  }

  @Get(":id/download")
  @Header("Cache-Control", "no-store")
  @Header("X-Content-Type-Options", "nosniff")
  @ApiOperation({
    summary: "下载证据包附件（JSON 或 Markdown，仅 ADMIN）",
    description:
      "format=json 返回规范化 JSON（其字节流 SHA-256 与响应头 X-Evidence-Sha256 严格一致，可直接外部验签）；format=markdown 返回人可读执行摘要。",
  })
  @ApiOkResponse({
    description: "证据包附件（application/json 或 text/markdown）",
    content: {
      "application/json": { schema: { type: "string" } },
      "text/markdown": { schema: { type: "string" } },
    },
  })
  @ApiNotFoundResponse({ description: "证据包不存在" })
  @ApiBadRequestResponse({ description: "format 须为 json 或 markdown" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  async downloadPack(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: DownloadEvidencePackQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    const payload = await this.evidencePacks.downloadPack(
      id,
      query.format ?? "json",
    );
    res.setHeader("Content-Type", payload.contentType);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${payload.filename}"`,
    );
    res.setHeader("X-Evidence-Sha256", payload.sha256);
    res.setHeader("X-Evidence-Status", payload.status);
    res.send(payload.content);
  }

  @Post(":id/seal")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "封存证据包：ready → sealed（仅 ADMIN）",
    description:
      "封存前重新校验 SHA-256 完整性，通过后条件写入 sealed 状态与保留截止时间；封存后不可修改，且保留期满前禁止删除。",
  })
  @ApiOkResponse({ type: EvidencePackDetailDto })
  @ApiNotFoundResponse({ description: "证据包不存在" })
  @ApiConflictResponse({
    description: "证据包已封存、已过期或完整性校验未通过",
  })
  @ApiBadRequestResponse({ description: "保留期参数非法或尝试缩短既有保留期" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  sealPack(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: SealEvidencePackDto,
    @CurrentUser() user: AuthUser,
  ): Promise<EvidencePackDetailDto> {
    return this.evidencePacks.sealPack(id, user, dto);
  }

  @Get(":id/verify")
  @ApiOperation({
    summary: "校验单份证据包 SHA-256 完整性指纹（仅 ADMIN）",
    description:
      "对持久化的 bundle_json 重新计算规范化 SHA-256 与字节数，并与入库指纹作常数时间比对，立即发现篡改。",
  })
  @ApiOkResponse({ type: EvidencePackVerifyDto })
  @ApiNotFoundResponse({ description: "证据包不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  verifyIntegrity(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<EvidencePackVerifyDto> {
    return this.evidencePacks.verifyIntegrity(id);
  }
}
