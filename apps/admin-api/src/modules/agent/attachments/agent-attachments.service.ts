import { createHash } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import { recordOwnershipAssertion } from "../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { AgentSession } from "../entities/agent-session.entity";
import { AgentSessionService } from "../runtime/agent-session.service";
import {
  assertAgentSessionAccess,
  assertAgentSessionOperate,
  resolveViewerUserId,
} from "../runtime/agent-session-ownership";
import {
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_FILES_PER_SESSION,
  ATTACHMENT_MAX_SESSION_TOTAL_BYTES,
  ATTACHMENT_TOOL_DEFAULT_MAX_CHARS,
  ATTACHMENT_TOOL_MAX_MAX_CHARS,
  ATTACHMENT_TOOL_MIN_MAX_CHARS,
  type AgentAttachmentKind,
  classifyAttachmentKind,
  isAllowedAttachmentMime,
  normalizeAttachmentFilename,
  normalizeMimeType,
} from "./agent-attachments.constants";
import { attachmentsError } from "./agent-attachments.errors";
import { redactAttachmentText } from "./agent-attachments.redactor";
import {
  type AttachmentExtractionMeta,
  detectExtractableFormat,
  extractAttachmentDocument,
  extractStructuredCsv,
  extractXlsxDocument,
  filterAttachmentTextByQuery,
} from "./attachment-extractor.util";
import type {
  AgentAttachmentDetailDto,
  AgentAttachmentListResponseDto,
  AgentAttachmentMetaDto,
  DeleteAttachmentResponseDto,
  UploadAttachmentDto,
} from "./dto/agent-attachments.dto";
import { AgentSessionAttachment } from "./entities/agent-session-attachment.entity";

const MAX_METADATA_JSON_BYTES = 4096;
const DATA_URL_RE =
  /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)?(?:;[^;,]*)*;base64,([\s\S]+)$/i;
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/** 上传服务的统一输入（JSON DTO 或 multipart Multer 文件二选一）。 */
export interface UploadAttachmentInput extends UploadAttachmentDto {
  file?: {
    originalname?: string;
    mimetype?: string;
    buffer?: Buffer;
    size?: number;
  };
}

/** 下载流载荷（`GET /:attachmentId/download` 使用）。 */
export interface AttachmentDownloadPayload {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  buffer: Buffer;
}

/** `list_attachments` 工具返回的精简条目（不含正文）。 */
export interface ToolAttachmentSummary {
  id: string;
  filename: string;
  mimeType: string;
  kind: AgentAttachmentKind;
  sizeBytes: number;
  sha256: string;
  redacted: boolean;
  hasText: boolean;
  charCount: number;
  createdAt: string;
}

export interface ToolAttachmentListResult {
  items: ToolAttachmentSummary[];
  totalCount: number;
  totalBytes: number;
}

/** `read_attachment` 工具选项（切片分页 + 关键词聚焦摘录 + XLSX 工作表选择）。 */
export interface ReadAttachmentForToolOptions {
  maxChars?: number;
  offset?: number;
  query?: string;
  sheetName?: string;
}

/** `read_attachment` 工具结构化返回。 */
export interface ToolReadAttachmentResult {
  found: boolean;
  readable: boolean;
  attachment: ToolAttachmentSummary | null;
  content: string | null;
  offset: number;
  length: number;
  totalChars: number;
  hasMore: boolean;
  nextOffset: number | null;
  note: string | null;
  query?: string | null;
  matchCount?: number;
  sheetName?: string | null;
}

interface RawAttachmentMetaRow {
  id: string;
  sessionId: string;
  ownerUserId: number | string;
  filename: string;
  mimeType: string;
  kind: AgentAttachmentKind;
  sizeBytes: number | string;
  sha256: string;
  redacted: boolean | string;
  metadata: Record<string, unknown> | null;
  createdAt: Date | string;
  textLength: number | string;
  hasStorageRef: boolean | string;
}

interface ExtractedUploadPayload {
  buffer: Buffer;
  filename: string;
  mimeType: string;
  preferText: boolean;
  source: "multipart" | "content" | "base64" | "dataUrl";
}

/**
 * W44-6（r78 G1）：会话附件持久化、配额校验、凭据脱敏与跨轮回读服务。
 *
 * 安全不变量：
 *  - 所有外部 HTTP 读/写路径均先通过 `AgentSessionService.requireById` +
 *    `assertAgentSessionAccess` / `assertAgentSessionOperate` 校验归属，
 *    非属主且非 ADMIN 统一返回同形 404（`AGENT_SESSION_NOT_FOUND`），不泄露存在性；
 *  - 写路径（upload / remove）落 `recordOwnershipAssertion("agent-session-attachment", "write")`
 *    证据，与 `@WriteGuard("agent-session-attachment", { scope: "ownership" })`
 *    运行时强制拦截器咬合；
 *  - 文本类附件入库前强制做凭据模式脱敏并置 `redacted=true`，不落原文明文密钥；
 *  - 工具回读路径（`listForTool` / `readForTool`）的 `sessionId` 严格由执行器上下文注入，
 *    SQL 查询恒带 `session_id = :sessionId`，阻断跨会话读取。
 */
@Injectable()
export class AgentAttachmentsService {
  constructor(
    @InjectRepository(AgentSessionAttachment)
    private readonly attachments: Repository<AgentSessionAttachment>,
    private readonly sessions: AgentSessionService,
  ) {}

  /** 上传并持久化单个会话附件（支持 JSON content/base64/dataUrl 或 multipart file）。 */
  async upload(
    sessionId: string,
    input: UploadAttachmentInput,
    viewer?: AuthUser | null,
  ): Promise<AgentAttachmentMetaDto> {
    await this.requireSessionWrite(sessionId, viewer);

    const ownerUserId = resolveViewerUserId(viewer);
    if (ownerUserId === null) {
      throw attachmentsError("AGENT_ATTACHMENT_OWNER_REQUIRED");
    }

    const extracted = this.extractPayload(input);
    const filename = normalizeAttachmentFilename(extracted.filename);
    if (!filename) {
      throw attachmentsError("AGENT_ATTACHMENT_INVALID_FILENAME");
    }

    const mimeType = normalizeMimeType(
      extracted.mimeType,
      filename,
      extracted.preferText,
    );
    if (!isAllowedAttachmentMime(mimeType)) {
      throw attachmentsError("AGENT_ATTACHMENT_UNSUPPORTED_MIME", { mimeType });
    }

    if (extracted.buffer.length === 0) {
      throw attachmentsError("AGENT_ATTACHMENT_EMPTY");
    }
    if (extracted.buffer.length > ATTACHMENT_MAX_FILE_BYTES) {
      throw attachmentsError("AGENT_ATTACHMENT_FILE_TOO_LARGE", {
        maxMb: Math.round(ATTACHMENT_MAX_FILE_BYTES / (1024 * 1024)),
      });
    }

    const kind = classifyAttachmentKind(mimeType, filename);

    let textContent: string | null = null;
    let storageRef: string | null = null;
    let redacted = false;
    let redactedRules: string[] = [];
    let extractionMeta: AttachmentExtractionMeta | null = null;
    let persistedBuffer = extracted.buffer;

    if (kind === "text") {
      const decoded = extracted.buffer.toString("utf8");
      const redaction = redactAttachmentText(decoded);
      textContent = redaction.text;
      redacted = redaction.redacted;
      redactedRules = redaction.matchedRules;
      // 脱敏后的字节作为落盘与下载的唯一事实源，不保留明文密钥
      persistedBuffer = Buffer.from(textContent, "utf8");
      if (persistedBuffer.length > ATTACHMENT_MAX_FILE_BYTES) {
        throw attachmentsError("AGENT_ATTACHMENT_FILE_TOO_LARGE", {
          maxMb: Math.round(ATTACHMENT_MAX_FILE_BYTES / (1024 * 1024)),
        });
      }
      if (detectExtractableFormat(filename, mimeType) === "csv") {
        extractionMeta = extractStructuredCsv(textContent, {
          filename,
          mimeType,
        }).meta;
      }
    } else {
      storageRef = `data:${mimeType};base64,${persistedBuffer.toString("base64")}`;
      if (kind === "document" || kind === "binary") {
        const extraction = extractAttachmentDocument(persistedBuffer, {
          filename,
          mimeType,
        });
        if (extraction.meta !== null) {
          extractionMeta = extraction.meta;
          textContent = extraction.text;
          redacted = extraction.redacted;
          redactedRules = extraction.redactedRules;
        }
      }
    }

    const sizeBytes = persistedBuffer.length;
    await this.assertSessionQuota(sessionId, sizeBytes);

    const sha256 = createHash("sha256").update(persistedBuffer).digest("hex");
    const safeMetadata = this.buildSafeMetadata(input.metadata, {
      source: extracted.source,
      redactedRules,
      textContent,
      extractionMeta,
    });

    const entity = this.attachments.create({
      sessionId,
      ownerUserId,
      filename,
      mimeType,
      kind,
      sizeBytes,
      sha256,
      textContent,
      storageRef,
      redacted,
      metadata: safeMetadata,
    });

    const saved = await this.attachments.save(entity);
    return this.toMetaDto(
      saved,
      saved.textContent ? saved.textContent.length : 0,
      saved.storageRef !== null && saved.storageRef.length > 0,
    );
  }

  /** 列出当前会话附件（仅返回元信息与预览标记，不加载 text_content / storage_ref 大正文）。 */
  async listForSession(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<AgentAttachmentListResponseDto> {
    await this.requireSessionRead(sessionId, viewer);

    const rows = await this.queryMetaRows(sessionId);
    const items = rows.map((row) => this.rawRowToMetaDto(row));
    const totalBytes = items.reduce((sum, item) => sum + item.sizeBytes, 0);

    return {
      items,
      totalCount: items.length,
      totalBytes,
      maxFilesPerSession: ATTACHMENT_MAX_FILES_PER_SESSION,
      maxFileBytes: ATTACHMENT_MAX_FILE_BYTES,
      maxSessionTotalBytes: ATTACHMENT_MAX_SESSION_TOTAL_BYTES,
    };
  }

  /** 获取单个附件详情与预览内容（文本正文或受控 dataUrl）。 */
  async getOne(
    sessionId: string,
    attachmentId: string,
    viewer?: AuthUser | null,
  ): Promise<AgentAttachmentDetailDto> {
    await this.requireSessionRead(sessionId, viewer);

    const row = await this.attachments.findOne({
      where: { id: attachmentId, sessionId },
    });
    if (!row) {
      throw attachmentsError("AGENT_ATTACHMENT_NOT_FOUND", { attachmentId });
    }

    const charCount = row.textContent ? row.textContent.length : 0;
    const hasStorageRef =
      typeof row.storageRef === "string" && row.storageRef.length > 0;
    const meta = this.toMetaDto(row, charCount, hasStorageRef);
    const dataUrl =
      hasStorageRef && row.storageRef!.startsWith("data:")
        ? row.storageRef
        : null;

    return {
      ...meta,
      textContent: row.textContent ?? null,
      dataUrl,
    };
  }

  /** 读取单附件原始下载字节（供 `GET /:attachmentId/download` 输出二进制流）。 */
  async getDownloadPayload(
    sessionId: string,
    attachmentId: string,
    viewer?: AuthUser | null,
  ): Promise<AttachmentDownloadPayload> {
    await this.requireSessionRead(sessionId, viewer);

    const row = await this.attachments.findOne({
      where: { id: attachmentId, sessionId },
    });
    if (!row) {
      throw attachmentsError("AGENT_ATTACHMENT_NOT_FOUND", { attachmentId });
    }

    const buffer = this.decodeStoredBuffer(row);
    return {
      id: row.id,
      filename: row.filename,
      mimeType: row.mimeType,
      sizeBytes: buffer.length,
      sha256: row.sha256,
      buffer,
    };
  }

  /** 删除指定会话下的单个附件（仅原发起人或 ADMIN 可删除）。 */
  async remove(
    sessionId: string,
    attachmentId: string,
    viewer?: AuthUser | null,
  ): Promise<DeleteAttachmentResponseDto> {
    await this.requireSessionWrite(sessionId, viewer);

    const result = await this.attachments.delete({
      id: attachmentId,
      sessionId,
    });
    if (!result.affected || result.affected === 0) {
      throw attachmentsError("AGENT_ATTACHMENT_NOT_FOUND", { attachmentId });
    }

    return {
      deleted: true,
      id: attachmentId,
      sessionId,
    };
  }

  /**
   * 供 `list_attachments` 只读工具调用：仅按执行器注入的 `sessionId` 列出精简元数据，
   * 不拖出大正文，不校验 HTTP viewer（内部可信调用）。
   */
  async listForTool(sessionId: string): Promise<ToolAttachmentListResult> {
    const rows = await this.queryMetaRows(sessionId);
    const items: ToolAttachmentSummary[] = rows.map((row) => {
      const charCount = toNonNegativeInt(row.textLength);
      return {
        id: row.id,
        filename: row.filename,
        mimeType: row.mimeType,
        kind: row.kind,
        sizeBytes: toNonNegativeInt(row.sizeBytes),
        sha256: row.sha256,
        redacted: toBoolean(row.redacted),
        hasText: charCount > 0,
        charCount,
        createdAt: toIsoString(row.createdAt),
      };
    });
    const totalBytes = items.reduce((sum, item) => sum + item.sizeBytes, 0);
    return {
      items,
      totalCount: items.length,
      totalBytes,
    };
  }

  /**
   * 供 `read_attachment` 只读工具跨轮回读文本附件内容与元信息（切片分页，
   * 防止大报表撑爆模型上下文窗口）。
   */
  async readForTool(
    sessionId: string,
    attachmentId: string,
    opts?: ReadAttachmentForToolOptions,
  ): Promise<ToolReadAttachmentResult> {
    const row = await this.attachments.findOne({
      where: { id: attachmentId, sessionId },
    });

    if (!row) {
      return {
        found: false,
        readable: false,
        attachment: null,
        content: null,
        offset: 0,
        length: 0,
        totalChars: 0,
        hasMore: false,
        nextOffset: null,
        note:
          "No attachment with this id exists in the current session. " +
          "Call list_attachments to inspect available attachment ids.",
      };
    }

    const totalChars = row.textContent ? row.textContent.length : 0;
    const summary: ToolAttachmentSummary = {
      id: row.id,
      filename: row.filename,
      mimeType: row.mimeType,
      kind: row.kind,
      sizeBytes: row.sizeBytes,
      sha256: row.sha256,
      redacted: row.redacted === true,
      hasText: totalChars > 0,
      charCount: totalChars,
      createdAt: toIsoString(row.createdAt),
    };

    if (row.textContent === null) {
      const extraction = readExtractionMeta(row.metadata);
      const note =
        extraction?.status === "rejected_security"
          ? `Attachment "${row.filename}" (${row.kind}, ${row.mimeType}, ${row.sizeBytes} bytes) ` +
            `extraction was blocked by security guard (${extraction.securityReason ?? "unsafe_archive"}).`
          : `Attachment "${row.filename}" (${row.kind}, ${row.mimeType}, ${row.sizeBytes} bytes) ` +
            "is not a plain-text attachment and cannot be read as sliced text.";
      return {
        found: true,
        readable: false,
        attachment: summary,
        content: null,
        offset: 0,
        length: 0,
        totalChars: 0,
        hasMore: false,
        nextOffset: null,
        note,
      };
    }

    const maxChars = clampToolMaxChars(opts?.maxChars);
    const requestedOffset = clampToolOffset(opts?.offset);
    const requestedSheet =
      typeof opts?.sheetName === "string" && opts.sheetName.trim().length > 0
        ? opts.sheetName.trim()
        : undefined;
    const normalizedQuery =
      typeof opts?.query === "string" && opts.query.trim().length > 0
        ? opts.query.trim()
        : undefined;

    let sourceText = row.textContent;
    let effectiveRedacted = row.redacted === true;
    let resolvedSheetName: string | null = null;
    const notes: string[] = [];

    if (requestedSheet) {
      const format = detectExtractableFormat(row.filename, row.mimeType);
      if (format === "xlsx" && row.storageRef) {
        const rawBuf = this.decodeStoredBuffer(row);
        const sheetExtraction = extractXlsxDocument(rawBuf, {
          sheetName: requestedSheet,
        });
        if (sheetExtraction.text !== null) {
          sourceText = sheetExtraction.text;
          effectiveRedacted = effectiveRedacted || sheetExtraction.redacted;
          resolvedSheetName = sheetExtraction.meta?.selectedSheet ?? null;
          if (sheetExtraction.meta?.warnings?.length) {
            notes.push(...sheetExtraction.meta.warnings);
          }
        }
      } else {
        notes.push(
          "sheetName is only applicable to .xlsx workbook attachments; reading default extracted content.",
        );
      }
    }

    if (effectiveRedacted) {
      notes.push("Sensitive credentials in this text were redacted at upload.");
    }

    if (normalizedQuery) {
      const filtered = filterAttachmentTextByQuery(
        sourceText,
        normalizedQuery,
        {
          offset: requestedOffset,
          maxChars,
        },
      );
      if (filtered.matchCount === 0) {
        notes.push(
          `No matches found for query "${normalizedQuery}" in "${row.filename}". Try broader keywords or omit query to read from offset 0.`,
        );
      } else {
        notes.push(
          `Query "${normalizedQuery}" matched ${filtered.matchedLineCount} line(s) across ${filtered.matchCount} section(s).`,
        );
      }
      if (filtered.hasMore && filtered.nextOffset !== null) {
        notes.push(
          `Filtered excerpts truncated at ${filtered.offset + filtered.length}/${filtered.totalChars} chars; ` +
            `call read_attachment again with query="${normalizedQuery}" and offset=${filtered.nextOffset} to continue.`,
        );
      }

      return {
        found: true,
        readable: true,
        attachment: summary,
        content: filtered.content,
        offset: filtered.offset,
        length: filtered.length,
        totalChars: filtered.totalChars,
        hasMore: filtered.hasMore,
        nextOffset: filtered.nextOffset,
        note: notes.length > 0 ? notes.join(" ") : null,
        query: normalizedQuery,
        matchCount: filtered.matchCount,
        ...(resolvedSheetName ? { sheetName: resolvedSheetName } : {}),
      };
    }

    const effectiveTotalChars = sourceText.length;
    const safeOffset = Math.min(requestedOffset, effectiveTotalChars);
    const content = sourceText.slice(safeOffset, safeOffset + maxChars);
    const endOffset = safeOffset + content.length;
    const hasMore = endOffset < effectiveTotalChars;
    const nextOffset = hasMore ? endOffset : null;

    if (hasMore && nextOffset !== null) {
      notes.push(
        `Truncated at ${endOffset}/${effectiveTotalChars} chars; call read_attachment again with offset=${nextOffset} to continue.`,
      );
    }

    return {
      found: true,
      readable: true,
      attachment: summary,
      content,
      offset: safeOffset,
      length: content.length,
      totalChars: effectiveTotalChars,
      hasMore,
      nextOffset,
      note: notes.length > 0 ? notes.join(" ") : null,
      ...(resolvedSheetName ? { sheetName: resolvedSheetName } : {}),
    };
  }

  // ── 私有归属校验与辅助方法 ────────────────────────────────────────────

  private async requireSessionRead(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<AgentSession> {
    const session = await this.sessions.requireById(sessionId);
    assertAgentSessionAccess(viewer, session);
    return session;
  }

  private async requireSessionWrite(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<AgentSession> {
    const session = await this.sessions.requireById(sessionId);
    assertAgentSessionOperate(viewer, session);
    // 静态扫描（write-guard-coverage.spec.ts）与运行时 WriteGuardEnforcementInterceptor 均核对本字面量
    recordOwnershipAssertion("agent-session-attachment", "write");
    return session;
  }

  private async assertSessionQuota(
    sessionId: string,
    incomingBytes: number,
  ): Promise<void> {
    const raw = await this.attachments
      .createQueryBuilder("a")
      .select("COUNT(*)", "cnt")
      .addSelect("COALESCE(SUM(a.size_bytes), 0)", "totalBytes")
      .where("a.session_id = :sessionId", { sessionId })
      .getRawOne<{ cnt?: string | number; totalBytes?: string | number }>();

    const currentCount = toNonNegativeInt(raw?.cnt);
    const currentBytes = toNonNegativeInt(raw?.totalBytes);

    if (currentCount >= ATTACHMENT_MAX_FILES_PER_SESSION) {
      throw attachmentsError("AGENT_ATTACHMENT_SESSION_COUNT_LIMIT", {
        maxCount: ATTACHMENT_MAX_FILES_PER_SESSION,
      });
    }
    if (currentBytes + incomingBytes > ATTACHMENT_MAX_SESSION_TOTAL_BYTES) {
      throw attachmentsError("AGENT_ATTACHMENT_SESSION_SIZE_LIMIT", {
        maxMb: Math.round(ATTACHMENT_MAX_SESSION_TOTAL_BYTES / (1024 * 1024)),
      });
    }
  }

  private async queryMetaRows(
    sessionId: string,
  ): Promise<RawAttachmentMetaRow[]> {
    return this.attachments
      .createQueryBuilder("a")
      .select("a.id", "id")
      .addSelect("a.session_id", "sessionId")
      .addSelect("a.owner_user_id", "ownerUserId")
      .addSelect("a.filename", "filename")
      .addSelect("a.mime_type", "mimeType")
      .addSelect("a.kind", "kind")
      .addSelect("a.size_bytes", "sizeBytes")
      .addSelect("a.sha256", "sha256")
      .addSelect("a.redacted", "redacted")
      .addSelect("a.metadata", "metadata")
      .addSelect("a.created_at", "createdAt")
      .addSelect("COALESCE(LENGTH(a.text_content), 0)", "textLength")
      .addSelect("(a.storage_ref IS NOT NULL)", "hasStorageRef")
      .where("a.session_id = :sessionId", { sessionId })
      .orderBy("a.created_at", "ASC")
      .limit(ATTACHMENT_MAX_FILES_PER_SESSION)
      .getRawMany<RawAttachmentMetaRow>();
  }

  private extractPayload(input: UploadAttachmentInput): ExtractedUploadPayload {
    if (input.file && Buffer.isBuffer(input.file.buffer)) {
      return {
        buffer: input.file.buffer,
        filename: input.filename?.trim() || input.file.originalname || "",
        mimeType: input.mimeType?.trim() || input.file.mimetype || "",
        preferText: false,
        source: "multipart",
      };
    }

    const sourcesProvided = [
      typeof input.content === "string",
      typeof input.base64 === "string",
      typeof input.dataUrl === "string",
    ].filter(Boolean).length;

    if (sourcesProvided === 0) {
      throw attachmentsError("AGENT_ATTACHMENT_EMPTY");
    }
    if (sourcesProvided > 1) {
      throw attachmentsError("AGENT_ATTACHMENT_INVALID_PAYLOAD", {
        detail: "content、base64 与 dataUrl 只能提供其中一项",
      });
    }

    if (typeof input.content === "string") {
      return {
        buffer: Buffer.from(input.content, "utf8"),
        filename: input.filename ?? "",
        mimeType: input.mimeType ?? "",
        preferText: true,
        source: "content",
      };
    }

    if (typeof input.dataUrl === "string") {
      const match = DATA_URL_RE.exec(input.dataUrl.trim());
      if (!match) {
        throw attachmentsError("AGENT_ATTACHMENT_INVALID_PAYLOAD", {
          detail: "dataUrl 必须为合法的 data:<mime>;base64,<payload> 格式",
        });
      }
      const headerMime = match[1] ?? "";
      const buffer = decodeStrictBase64(match[2]);
      return {
        buffer,
        filename: input.filename ?? "",
        mimeType: input.mimeType?.trim() || headerMime,
        preferText: false,
        source: "dataUrl",
      };
    }

    const buffer = decodeStrictBase64(input.base64!);
    return {
      buffer,
      filename: input.filename ?? "",
      mimeType: input.mimeType ?? "",
      preferText: false,
      source: "base64",
    };
  }

  private decodeStoredBuffer(row: AgentSessionAttachment): Buffer {
    if (row.kind === "text" && row.textContent !== null) {
      return Buffer.from(row.textContent, "utf8");
    }
    if (typeof row.storageRef === "string" && row.storageRef.length > 0) {
      const match = DATA_URL_RE.exec(row.storageRef);
      if (match) {
        return Buffer.from(match[2], "base64");
      }
      return Buffer.from(row.storageRef, "utf8");
    }
    if (row.textContent !== null) {
      return Buffer.from(row.textContent, "utf8");
    }
    return Buffer.alloc(0);
  }

  private buildSafeMetadata(
    clientMeta: Record<string, unknown> | undefined,
    extra: {
      source: ExtractedUploadPayload["source"];
      redactedRules: string[];
      textContent: string | null;
      extractionMeta: AttachmentExtractionMeta | null;
    },
  ): Record<string, unknown> {
    let base: Record<string, unknown> = {};
    if (
      clientMeta &&
      typeof clientMeta === "object" &&
      !Array.isArray(clientMeta)
    ) {
      const serialized = JSON.stringify(clientMeta);
      if (Buffer.byteLength(serialized, "utf8") > MAX_METADATA_JSON_BYTES) {
        throw attachmentsError("AGENT_ATTACHMENT_INVALID_PAYLOAD", {
          detail: `metadata 序列化大小超过 ${MAX_METADATA_JSON_BYTES} 字节上限`,
        });
      }
      base = JSON.parse(serialized) as Record<string, unknown>;
    }

    const out: Record<string, unknown> = {
      ...base,
      uploadSource: extra.source,
    };

    if (extra.textContent !== null) {
      out.charCount = extra.textContent.length;
      out.lineCount =
        extra.textContent.length === 0
          ? 0
          : extra.textContent.split(/\r?\n/).length;
    }
    if (extra.redactedRules.length > 0) {
      out.redactedRules = extra.redactedRules;
    }
    if (extra.extractionMeta !== null) {
      out.extraction = extra.extractionMeta;
    }

    return out;
  }

  private toMetaDto(
    row: AgentSessionAttachment,
    charCount: number,
    hasStorageRef: boolean,
  ): AgentAttachmentMetaDto {
    const hasText = charCount > 0;
    const hasPreview = hasText || (row.kind === "image" && hasStorageRef);
    return {
      id: row.id,
      sessionId: row.sessionId,
      ownerUserId: row.ownerUserId,
      filename: row.filename,
      mimeType: row.mimeType,
      kind: row.kind,
      sizeBytes: row.sizeBytes,
      sha256: row.sha256,
      redacted: row.redacted === true,
      hasText,
      charCount,
      hasPreview,
      downloadPath: `/api/agent/sessions/${row.sessionId}/attachments/${row.id}/download`,
      metadata: row.metadata ?? {},
      createdAt: toIsoString(row.createdAt),
    };
  }

  private rawRowToMetaDto(row: RawAttachmentMetaRow): AgentAttachmentMetaDto {
    const charCount = toNonNegativeInt(row.textLength);
    const hasText = charCount > 0;
    const hasStorageRef = toBoolean(row.hasStorageRef);
    const hasPreview = hasText || (row.kind === "image" && hasStorageRef);

    return {
      id: row.id,
      sessionId: row.sessionId,
      ownerUserId: toNonNegativeInt(row.ownerUserId),
      filename: row.filename,
      mimeType: row.mimeType,
      kind: row.kind,
      sizeBytes: toNonNegativeInt(row.sizeBytes),
      sha256: row.sha256,
      redacted: toBoolean(row.redacted),
      hasText,
      charCount,
      hasPreview,
      downloadPath: `/api/agent/sessions/${row.sessionId}/attachments/${row.id}/download`,
      metadata:
        row.metadata && typeof row.metadata === "object" ? row.metadata : {},
      createdAt: toIsoString(row.createdAt),
    };
  }
}

function decodeStrictBase64(raw: string): Buffer {
  const cleaned = raw.replace(/\s+/g, "");
  if (!cleaned) {
    throw attachmentsError("AGENT_ATTACHMENT_EMPTY");
  }
  if (cleaned.length % 4 !== 0 || !STRICT_BASE64_RE.test(cleaned)) {
    throw attachmentsError("AGENT_ATTACHMENT_INVALID_PAYLOAD", {
      detail: "base64 内容格式非法",
    });
  }
  // 粗略估算解码后大小，超大载荷在分配完整 Buffer 前即拒绝
  const estimatedBytes = Math.floor((cleaned.length * 3) / 4);
  if (estimatedBytes > ATTACHMENT_MAX_FILE_BYTES + 4) {
    throw attachmentsError("AGENT_ATTACHMENT_FILE_TOO_LARGE", {
      maxMb: Math.round(ATTACHMENT_MAX_FILE_BYTES / (1024 * 1024)),
    });
  }
  return Buffer.from(cleaned, "base64");
}

function clampToolMaxChars(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return ATTACHMENT_TOOL_DEFAULT_MAX_CHARS;
  }
  const n = Math.floor(value);
  if (n < ATTACHMENT_TOOL_MIN_MAX_CHARS) return ATTACHMENT_TOOL_MIN_MAX_CHARS;
  return Math.min(n, ATTACHMENT_TOOL_MAX_MAX_CHARS);
}

function clampToolOffset(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  const n = Math.floor(value);
  return n < 0 ? 0 : n;
}

function toNonNegativeInt(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

function toBoolean(value: unknown): boolean {
  return value === true || value === "true" || value === "t" || value === 1;
}

function toIsoString(value: Date | string): string {
  if (value instanceof Date) return value.toISOString();
  return String(value ?? "");
}

function readExtractionMeta(
  metadata: Record<string, unknown> | null | undefined,
): AttachmentExtractionMeta | null {
  if (!metadata || typeof metadata !== "object") return null;
  const raw = metadata.extraction;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return raw as AttachmentExtractionMeta;
}
