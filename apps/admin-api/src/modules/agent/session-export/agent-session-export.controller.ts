import { Controller, Get, Param, Query, Res, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";
import type { Response } from "express";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import { AgentSessionExportService } from "./agent-session-export.service";
import {
  AgentSessionReportExportQueryDto,
  AgentSessionReportExportResponseDto,
} from "./dto/session-export.dto";
import type {
  SessionReportExportPayload,
  SessionReportFormat,
} from "./session-export.types";
import { buildContentDisposition } from "./session-report-sanitize.util";

/**
 * 原始 HTML 报告的纵深防御 CSP：无任何外部资源与脚本执行，仅允许内联样式与打印。
 */
const RAW_HTML_REPORT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'";

/**
 * Agent 会话可读报告导出 HTTP 面（Markdown & 自包含可打印 HTML）。
 *
 * 独立控制器（不撑大既有 `agent.controller.ts`），与会话详情/审批/交付物读面共用
 * 同一权限与归属口径：JWT + Roles(ADMIN, USER) + `assertAgentSessionAccess`
 * （管理员全量，普通用户仅本人发起或已交接给本人的会话，非属主与不存在同形 404）。
 */
@ApiTags("Agent")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent")
export class AgentSessionExportController {
  constructor(private readonly sessionExport: AgentSessionExportService) {}

  @Get("sessions/:id/export/markdown")
  @ApiOperation({
    summary: "导出 Agent 会话可读报告（Markdown）",
    description:
      "生成结构化、已完成脱敏与安全截断的 Markdown 报告（含元信息表、执行摘要与交付物清单、完整步骤与工具调用时间线、审批裁决表与脱敏/截断声明）。默认返回 JSON 包装；传 ?raw=1 直接返回 text/markdown; charset=utf-8；传 ?download=1 触发 Content-Disposition: attachment 下载。普通用户仅可导出本人会话或已交接给本人的会话。",
  })
  @ApiParam({ name: "id", description: "Agent 会话 ID", format: "uuid" })
  @ApiOkResponse({
    type: AgentSessionReportExportResponseDto,
    description:
      "默认返回 JSON 包装（{ filename, contentType, content, exportedAt, stats }）；传 ?raw=1 或 ?download=1 返回 text/markdown; charset=utf-8 正文。",
  })
  @ApiNotFoundResponse({
    description: "会话不存在或当前用户无权访问（AGENT_SESSION_NOT_FOUND）",
  })
  async exportMarkdown(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: AgentSessionReportExportQueryDto,
    @CurrentUser() user: AuthUser | null | undefined,
    @Res() res?: Response,
  ): Promise<SessionReportExportPayload | void> {
    // HTTP 面严格传 `user ?? null`，避免 viewer=undefined 被视作内部可信调用而跳过归属校验。
    const payload = await this.sessionExport.exportMarkdown(id, user ?? null);
    return this.writeExportResponse(payload, query, "markdown", res);
  }

  @Get("sessions/:id/export/html")
  @ApiOperation({
    summary: "导出 Agent 会话可读报告（自包含可打印 HTML）",
    description:
      "生成零外部 CDN 依赖、支持浏览器直接打开与 Ctrl+P 打印导出 PDF 的企业风格 HTML 报告（全字段 HTML 转义防 XSS，已脱敏并剥离 reviewKey）。默认返回 JSON 包装；传 ?raw=1 直接返回 text/html; charset=utf-8；传 ?download=1 触发 Content-Disposition: attachment 下载。普通用户仅可导出本人会话或已交接给本人的会话。",
  })
  @ApiParam({ name: "id", description: "Agent 会话 ID", format: "uuid" })
  @ApiOkResponse({
    type: AgentSessionReportExportResponseDto,
    description:
      "默认返回 JSON 包装（{ filename, contentType, content, exportedAt, stats }）；传 ?raw=1 或 ?download=1 返回 text/html; charset=utf-8 正文。",
  })
  @ApiNotFoundResponse({
    description: "会话不存在或当前用户无权访问（AGENT_SESSION_NOT_FOUND）",
  })
  async exportHtml(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: AgentSessionReportExportQueryDto,
    @CurrentUser() user: AuthUser | null | undefined,
    @Res() res?: Response,
  ): Promise<SessionReportExportPayload | void> {
    const payload = await this.sessionExport.exportHtml(id, user ?? null);
    return this.writeExportResponse(payload, query, "html", res);
  }

  private writeExportResponse(
    payload: SessionReportExportPayload,
    query: AgentSessionReportExportQueryDto | undefined,
    format: SessionReportFormat,
    res?: Response,
  ): SessionReportExportPayload | void {
    if (!res) {
      return payload;
    }

    const wantDownload = query?.download === true;
    const wantRaw = query?.raw === true || wantDownload;

    res.setHeader("Cache-Control", "no-store");

    if (wantRaw) {
      res.setHeader("Content-Type", payload.contentType);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader(
        "Content-Disposition",
        buildContentDisposition(payload.filename, wantDownload),
      );
      if (format === "html") {
        res.setHeader("Content-Security-Policy", RAW_HTML_REPORT_CSP);
      }
      res.status(200).send(payload.content);
      return;
    }

    res.status(200).json({
      code: 200,
      message: "success",
      data: payload,
    });
  }
}
