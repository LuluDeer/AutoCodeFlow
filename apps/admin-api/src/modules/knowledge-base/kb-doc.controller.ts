import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import type { Response } from "express";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import {
  buildExportFilename,
  formatKbDocsJson,
  formatKbDocsMarkdown,
} from "./kb-doc.export";
import {
  CreateKbDocDto,
  ExportKbDocsQueryDto,
  KbDocPageDto,
  KbDocResponseDto,
  KbDocVersionResponseDto,
  ListKbDocsQueryDto,
  UpdateKbDocDto,
} from "./dto/kb-doc.dto";
import { KbDocRow, KbDocService } from "./kb-doc.service";
import { KbDocVersion } from "./entities/kb-doc-version.entity";

function toDto(row: KbDocRow): KbDocResponseDto {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    folder: row.folder,
    tags: row.tags,
    visibility: row.visibility,
    sensitivity: row.sensitivity,
    projectId: row.projectId,
    aclUserIds: row.aclUserIds,
    ownerUserId: row.ownerUserId,
    version: row.version,
    updatedByUserId: row.updatedByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    archivedAt: row.archivedAt,
  };
}

function toVersionDto(row: KbDocVersion): KbDocVersionResponseDto {
  return {
    id: row.id,
    docId: row.docId,
    version: row.version,
    title: row.title,
    content: row.content,
    folder: row.folder,
    tags: row.tags,
    savedByUserId: row.savedByUserId,
    createdAt: row.createdAt,
  };
}

/**
 * 团队知识库 / 业务手册面（R40-S4 KB Docs）。
 *
 * 授权形态：
 * - 类级 `JwtAuthGuard`；读面可见性校验全部在 service 的 SQL WHERE / 谓词内完成。
 * - `POST /kb-docs` 为 authenticated 写守卫（登录即可创建属于自己的文档）。
 * - `PATCH` / `archive` / `restore` 为 ownership 写守卫（owner / ACL / ADMIN，
 *   service 内做归属与权限断言并落 ownership 证据）。
 */
@ApiTags("Knowledge Base")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("kb-docs")
export class KbDocController {
  constructor(private readonly kbDocService: KbDocService) {}

  /**
   * 导出知识库文档（流式附件）。
   *
   * 路由顺序：`@Get("export")` 必须声明在 `@Get(":id")` 之前——Nest/Express
   * 按声明顺序注册，否则 `/kb-docs/export` 会先命中 `:id` 并被 UUID 管道 400。
   * 可见性过滤沿用 `kb-doc.service` 读面同一份谓词，不绕过权限装配。
   */
  @Get("export")
  @ApiOperation({
    summary: "导出知识库文档（md / json 流式下载，沿用可见性过滤）",
  })
  @ApiOkResponse({
    description: "Markdown / JSON 附件导出（Res 直传，UTF-8）",
    content: {
      "text/markdown": { schema: { type: "string" } },
      "application/json": { schema: { type: "string" } },
    },
  })
  async exportDocs(
    @Query() query: ExportKbDocsQueryDto,
    @CurrentUser() user: AuthUser,
    @Res() res: Response,
  ): Promise<void> {
    const exportedAt = new Date();
    const docs = await this.kbDocService.exportDocs(user, query.projectId);
    const format = query.format;

    res.setHeader(
      "Content-Type",
      format === "json"
        ? "application/json; charset=utf-8"
        : "text/markdown; charset=utf-8",
    );
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${buildExportFilename(format, exportedAt)}"`,
    );
    // 不缓冲：边拉边发给反代 / 浏览器（与既有 CSV 导出同口径）。
    res.setHeader("X-Accel-Buffering", "no");

    const write = (chunk: string): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        if (res.writableEnded) {
          resolve();
          return;
        }
        const onError = (err: Error) => {
          res.off("drain", onDrain);
          reject(err);
        };
        const onDrain = () => {
          res.off("error", onError);
          resolve();
        };
        if (res.write(chunk)) {
          resolve();
          return;
        }
        res.once("drain", onDrain);
        res.once("error", onError);
      });

    try {
      const meta = { exportedAt, projectId: query.projectId ?? null };
      await write(
        format === "json"
          ? formatKbDocsJson(docs, meta)
          : formatKbDocsMarkdown(docs, meta),
      );
    } finally {
      if (!res.writableEnded) res.end();
    }
  }

  @Get()
  @ApiOperation({
    summary: "知识文档分页列表（关键词 / 目录 / 标签 / 可见范围过滤）",
  })
  @ApiOkResponse({ type: KbDocPageDto })
  async list(
    @Query() query: ListKbDocsQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<KbDocPageDto> {
    const result = await this.kbDocService.list(user, {
      keyword: query.keyword,
      folder: query.folder,
      tag: query.tag,
      visibility: query.visibility,
      page: query.page,
      pageSize: query.pageSize,
    });
    return {
      data: result.data.map(toDto),
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
    };
  }

  @Post()
  @WriteGuard("kb-doc-create", { scope: "authenticated" })
  @ApiOperation({
    summary: "新建知识文档（project 可见需为该项目成员或 ADMIN）",
  })
  @ApiCreatedResponse({ type: KbDocResponseDto })
  async create(
    @Body() dto: CreateKbDocDto,
    @CurrentUser() user: AuthUser,
  ): Promise<KbDocResponseDto> {
    return toDto(await this.kbDocService.create(dto, user));
  }

  @Get(":id")
  @ApiOperation({ summary: "知识文档详情（不可见与不存在统一 404）" })
  @ApiOkResponse({ type: KbDocResponseDto })
  async getById(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<KbDocResponseDto> {
    return toDto(await this.kbDocService.getById(id, user));
  }

  @Patch(":id")
  @WriteGuard("kb-doc", { scope: "ownership" })
  @ApiOperation({ summary: "编辑知识文档（乐观锁 version 冲突返回 409）" })
  @ApiOkResponse({ type: KbDocResponseDto })
  async update(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateKbDocDto,
    @CurrentUser() user: AuthUser,
  ): Promise<KbDocResponseDto> {
    return toDto(await this.kbDocService.update(id, dto, user));
  }

  @Post(":id/archive")
  @WriteGuard("kb-doc", { scope: "ownership" })
  @ApiOperation({ summary: "软归档知识文档（owner 或 ADMIN）" })
  @ApiOkResponse({ type: KbDocResponseDto })
  async archive(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<KbDocResponseDto> {
    return toDto(await this.kbDocService.archive(id, user));
  }

  @Get(":id/versions")
  @ApiOperation({ summary: "历史版本快照列表（版本号倒序）" })
  @ApiOkResponse({ type: [KbDocVersionResponseDto] })
  async listVersions(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<KbDocVersionResponseDto[]> {
    const versions = await this.kbDocService.listVersions(id, user);
    return versions.map(toVersionDto);
  }

  @Get(":id/versions/:version")
  @ApiOperation({ summary: "历史版本快照详情" })
  @ApiOkResponse({ type: KbDocVersionResponseDto })
  async getVersion(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("version") version: string,
    @CurrentUser() user: AuthUser,
  ): Promise<KbDocVersionResponseDto> {
    const target = Number.parseInt(version, 10);
    const snap = await this.kbDocService.getVersion(id, target, user);
    return toVersionDto(snap);
  }

  @Post(":id/restore/:version")
  @WriteGuard("kb-doc", { scope: "ownership" })
  @ApiOperation({ summary: "恢复到指定历史版本（生成新快照，不改写历史）" })
  @ApiOkResponse({ type: KbDocResponseDto })
  async restore(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("version") version: string,
    @CurrentUser() user: AuthUser,
  ): Promise<KbDocResponseDto> {
    const target = Number.parseInt(version, 10);
    return toDto(await this.kbDocService.restoreVersion(id, target, user));
  }
}
