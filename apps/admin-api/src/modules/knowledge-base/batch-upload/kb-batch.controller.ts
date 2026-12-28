import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FilesInterceptor } from "@nestjs/platform-express";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConsumes,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import {
  KB_BATCH_MAX_DECODED_BYTES,
  KB_BATCH_MAX_FILES,
  KbBatchReindexStaleRequestDto,
  KbBatchReindexStaleResponseDto,
  KbBatchUploadRequestDto,
  KbBatchUploadResponseDto,
  KbFolderTreeQueryDto,
  KbFolderTreeResponseDto,
  KbIndexHealthQueryDto,
  KbIndexHealthResponseDto,
} from "./dto/kb-batch.dto";
import {
  KbBatchService,
  type KbBatchUploadItemInput,
} from "./kb-batch.service";

/** Hard memory ceiling for multipart uploads (1 MiB headroom above 5 MiB so per-file limit errors still fail-open cleanly). */
const MULTIPART_FILE_HARD_CAP_BYTES = KB_BATCH_MAX_DECODED_BYTES + 1024 * 1024;

/**
 * KB Multi-File Batch Ingestion, Folder Tree & Index-Health / Stale Re-Chunking Controller.
 *
 * Routes (under global `/api` prefix):
 * - `GET  /api/kb-batch/folders/tree`   (ADMIN, USER)
 * - `GET  /api/kb-batch/index-health`   (ADMIN, USER)
 * - `POST /api/kb-batch/upload`         (ADMIN, USER, HTTP 200; JSON batch & multipart)
 * - `POST /api/kb-batch/reindex-stale`  (ADMIN, HTTP 200; bounded up to 50 docs)
 *
 * Authz hygiene: `@UseGuards(JwtAuthGuard)` + `@Roles(...)` only (no `@WriteGuard`).
 */
@ApiTags("Knowledge Base Batch")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("kb-batch")
export class KbBatchController {
  constructor(private readonly kbBatchService: KbBatchService) {}

  @Get("folders/tree")
  @ApiOperation({
    summary: "获取当前主体可见的知识库嵌套目录树与各层级文档计数",
    description:
      "基于可见性谓词（ADMIN 全量；USER 受 authenticated / owner / aclUserIds / project_members 约束）" +
      "聚合非归档文档的目录路径为排序嵌套树；数据库不可用时 fail-open 返回空树与 degraded=true。",
  })
  @ApiOkResponse({
    type: KbFolderTreeResponseDto,
    description: "排序后的嵌套目录树与文档计数汇总",
  })
  @ApiUnauthorizedResponse({ description: "未登录或令牌无效" })
  getFolderTree(
    @Query() query: KbFolderTreeQueryDto,
    @CurrentUser() user: RequestUser,
  ): Promise<KbFolderTreeResponseDto> {
    return this.kbBatchService.getFolderTree(user, query ?? {});
  }

  @Get("index-health")
  @ApiOperation({
    summary: "获取知识库分块索引健康度与过期统计",
    description:
      "通过参数化 SQL 联查 kb_docs 与 kb_doc_chunks，返回总文档数、已健康分块数、未分块数、" +
      "过期分块数、覆盖率百分比、分块总数与篇均分块数；数据库不可用时 fail-open 返回 degraded=true。",
  })
  @ApiOkResponse({
    type: KbIndexHealthResponseDto,
    description: "知识库分块索引健康度汇总",
  })
  @ApiUnauthorizedResponse({ description: "未登录或令牌无效" })
  getIndexHealth(
    @Query() query: KbIndexHealthQueryDto,
    @CurrentUser() user: RequestUser,
  ): Promise<KbIndexHealthResponseDto> {
    return this.kbBatchService.getIndexHealth(user, query ?? {});
  }

  @Post("upload")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.USER)
  @UseInterceptors(
    FilesInterceptor("files", KB_BATCH_MAX_FILES, {
      limits: {
        fileSize: MULTIPART_FILE_HARD_CAP_BYTES,
        files: KB_BATCH_MAX_FILES,
      },
    }),
  )
  @ApiConsumes("application/json", "multipart/form-data")
  @ApiOperation({
    summary:
      "多文件批量导入知识库文档并自动分块（1..10 个文件，单文件 fail-open）",
    description:
      "支持 JSON 批量（files[] 携带 contentText 或 contentBase64）与 multipart/form-data（files 字段）；" +
      "自动复用零依赖文档安全提取器（docx/xlsx/pptx/pdf/csv/md/txt，防 Zip-Bomb/Zip-Slip，解码上限 5 MiB）" +
      "并强制执行凭据脱敏与段落分块。单个损坏或越限文件仅标记 failed，不中断同批其余文件。",
  })
  @ApiOkResponse({
    type: KbBatchUploadResponseDto,
    description: "逐文件批量导入结果与成功/失败汇总",
  })
  @ApiBadRequestResponse({
    description: "文件数量不在 1..10 范围内或请求参数不合法",
  })
  @ApiUnauthorizedResponse({ description: "未登录或令牌无效" })
  upload(
    @Body() dto: KbBatchUploadRequestDto,
    @CurrentUser() user: RequestUser,
    @UploadedFiles() uploadedFiles?: Express.Multer.File[],
  ): Promise<KbBatchUploadResponseDto> {
    const body = dto ?? {};
    const items: KbBatchUploadItemInput[] =
      Array.isArray(uploadedFiles) && uploadedFiles.length > 0
        ? uploadedFiles.map((file) => ({
            filename: file.originalname,
            mimeType: file.mimetype,
            buffer: file.buffer,
          }))
        : (body.files ?? []);

    return this.kbBatchService.uploadBatch(user, items, {
      defaultFolderPath: body.defaultFolderPath,
      defaultVisibility: body.defaultVisibility,
      defaultSensitivity: body.defaultSensitivity,
      defaultProjectId: body.defaultProjectId,
      defaultTags: body.defaultTags,
    });
  }

  @Post("reindex-stale")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "批量重建未分块或过期分块文档（ADMIN，单次上限 50 篇，支持 dryRun）",
    description:
      "筛选非归档且缺失分块或分块过期的知识文档（每次最多 50 篇），" +
      "支持 dryRun 干跑预览；非干跑时复用统一分块写入逻辑重建索引并记录审计日志。",
  })
  @ApiOkResponse({
    type: KbBatchReindexStaleResponseDto,
    description: "批量重分块执行结果或干跑预览明细",
  })
  @ApiBadRequestResponse({
    description: "请求参数不合法（如 limit 超出 1..50）",
  })
  @ApiUnauthorizedResponse({ description: "未登录或令牌无效" })
  @ApiForbiddenResponse({ description: "仅管理员（ADMIN）可执行批量重分块" })
  reindexStale(
    @Body() dto: KbBatchReindexStaleRequestDto,
    @CurrentUser() user: RequestUser,
  ): Promise<KbBatchReindexStaleResponseDto> {
    return this.kbBatchService.reindexStale(user, dto ?? {});
  }
}
