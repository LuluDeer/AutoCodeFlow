import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";
import type { Response } from "express";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import {
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_WRITE_GUARD_RESOURCE,
  buildAttachmentContentDisposition,
} from "./agent-attachments.constants";
import { AgentAttachmentsService } from "./agent-attachments.service";
import {
  AgentAttachmentDetailDto,
  AgentAttachmentListResponseDto,
  AgentAttachmentMetaDto,
  DeleteAttachmentResponseDto,
  UploadAttachmentDto,
} from "./dto/agent-attachments.dto";

/**
 * W44-6（r78 G1）：会话附件持久化与预览/下载 REST 面。
 *
 * 鉴权与归属口径：
 *  - 类级仅挂 `JwtAuthGuard`（不与写方法 `@WriteGuard` 混用 `@Roles`，对齐
 *    `write-guard-coverage.spec.ts` 与 `route-authz-matrix.spec.ts` 守卫规则）；
 *  - 读端点（`GET /`、`GET /:attachmentId`、`GET /:attachmentId/download`）在服务层
 *    执行 `assertAgentSessionAccess`（ADMIN / 原发起人 / 交接接收人可读，其余同形 404）；
 *  - 写端点（`POST /`、`DELETE /:attachmentId`）声明 `@WriteGuard(scope: "ownership")`，
 *    由服务层 `assertAgentSessionOperate` + `recordOwnershipAssertion` 双重强制
 *    （仅 ADMIN 或原发起人可增删，其余同形 404）。
 */
@ApiTags("Agent Session Attachments")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("agent/sessions/:sessionId/attachments")
export class AgentAttachmentsController {
  constructor(private readonly attachments: AgentAttachmentsService) {}

  @Get()
  @ApiOperation({
    summary: "列出当前会话附件（仅元信息与预览标记，不含大正文）",
  })
  @ApiParam({ name: "sessionId", description: "会话 ID", format: "uuid" })
  @ApiOkResponse({ type: AgentAttachmentListResponseDto })
  @ApiNotFoundResponse({ description: "会话不存在或无权访问（同形 404）" })
  list(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() viewer: AuthUser,
  ): Promise<AgentAttachmentListResponseDto> {
    return this.attachments.listForSession(sessionId, viewer);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @WriteGuard(ATTACHMENT_WRITE_GUARD_RESOURCE, { scope: "ownership" })
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: ATTACHMENT_MAX_FILE_BYTES, files: 1 },
    }),
  )
  @ApiConsumes("application/json", "multipart/form-data")
  @ApiOperation({
    summary:
      "上传/保存会话附件（支持 JSON content/base64/dataUrl 或 multipart file）",
  })
  @ApiParam({ name: "sessionId", description: "会话 ID", format: "uuid" })
  @ApiCreatedResponse({ type: AgentAttachmentMetaDto })
  @ApiNotFoundResponse({ description: "会话不存在或无权操作（同形 404）" })
  upload(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: UploadAttachmentDto,
    @CurrentUser() viewer: AuthUser,
    @UploadedFile() file?: Express.Multer.File,
  ): Promise<AgentAttachmentMetaDto> {
    return this.attachments.upload(
      sessionId,
      {
        ...dto,
        file,
      },
      viewer,
    );
  }

  @Get(":attachmentId")
  @ApiOperation({
    summary: "获取单附件详情与预览内容（脱敏文本或图片 dataUrl）",
  })
  @ApiParam({ name: "sessionId", description: "会话 ID", format: "uuid" })
  @ApiParam({ name: "attachmentId", description: "附件 ID", format: "uuid" })
  @ApiOkResponse({ type: AgentAttachmentDetailDto })
  @ApiNotFoundResponse({ description: "会话或附件不存在（同形 404）" })
  getOne(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Param("attachmentId", ParseUuidShapePipe) attachmentId: string,
    @CurrentUser() viewer: AuthUser,
  ): Promise<AgentAttachmentDetailDto> {
    return this.attachments.getOne(sessionId, attachmentId, viewer);
  }

  @Get(":attachmentId/download")
  @ApiOperation({
    summary: "下载单附件原始字节流（文本类附件返回脱敏后的内容）",
  })
  @ApiParam({ name: "sessionId", description: "会话 ID", format: "uuid" })
  @ApiParam({ name: "attachmentId", description: "附件 ID", format: "uuid" })
  @ApiNotFoundResponse({ description: "会话或附件不存在（同形 404）" })
  async download(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Param("attachmentId", ParseUuidShapePipe) attachmentId: string,
    @CurrentUser() viewer: AuthUser,
    @Res() res: Response,
  ): Promise<void> {
    const payload = await this.attachments.getDownloadPayload(
      sessionId,
      attachmentId,
      viewer,
    );
    res.setHeader("Content-Type", payload.mimeType);
    res.setHeader("Content-Length", String(payload.sizeBytes));
    res.setHeader(
      "Content-Disposition",
      buildAttachmentContentDisposition(payload.filename),
    );
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("ETag", `"${payload.sha256}"`);
    res.status(HttpStatus.OK).send(payload.buffer);
  }

  @Delete(":attachmentId")
  @HttpCode(HttpStatus.OK)
  @WriteGuard(ATTACHMENT_WRITE_GUARD_RESOURCE, { scope: "ownership" })
  @ApiOperation({ summary: "删除指定会话附件" })
  @ApiParam({ name: "sessionId", description: "会话 ID", format: "uuid" })
  @ApiParam({ name: "attachmentId", description: "附件 ID", format: "uuid" })
  @ApiOkResponse({ type: DeleteAttachmentResponseDto })
  @ApiNotFoundResponse({ description: "会话或附件不存在（同形 404）" })
  remove(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Param("attachmentId", ParseUuidShapePipe) attachmentId: string,
    @CurrentUser() viewer: AuthUser,
  ): Promise<DeleteAttachmentResponseDto> {
    return this.attachments.remove(sessionId, attachmentId, viewer);
  }
}
