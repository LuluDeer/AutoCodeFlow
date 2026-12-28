import { Controller, Get, Header, Query, Res, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import type { Response } from "express";

import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../users/entities/user.entity";
import { CompliancePostureService } from "./compliance-posture.service";
import {
  CompliancePostureQueryDto,
  CompliancePostureReportDto,
} from "./dto/compliance-posture.dto";

/**
 * INNOV-18：企业治理合规态势一键体检与审计就绪报告 —— `/api/evidence-packs/compliance-posture`（仅 ADMIN）。
 *
 * 授权形态：类级 `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN)`（由全局 RolesGuard 强制），
 * 与 `EvidencePacksController` 一致，不混挂 `@WriteGuard`。
 *
 * 路由接线提示：主模块装配时须将 `CompliancePostureModule` 置于 `EvidencePacksModule` 之前
 * （或在 `EvidencePacksModule` 中先挂载 `CompliancePostureController`），以确保静态路由
 * `/api/evidence-packs/compliance-posture` 优先于 `/api/evidence-packs/:id` 匹配。
 */
@ApiTags("Evidence Packs")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("evidence-packs/compliance-posture")
export class CompliancePostureController {
  constructor(private readonly compliancePosture: CompliancePostureService) {}

  @Get()
  @Header("Cache-Control", "no-store")
  @ApiOperation({
    summary: "企业治理合规态势一键体检与审计就绪评估（仅 ADMIN）",
    description:
      "参数化只读聚合 10 项企业级治理控制点（沙箱隔离、出站护栏、凭据健康、MCP 探活、预算与告警、审批策略、Kill-Switch、高危工具边界、数据保留、审计链与证据归档），单项异常 fail-open 降级，返回 0..100 总分、A/B/C/D 等级及可导出 Markdown 就绪报告。",
  })
  @ApiOkResponse({ type: CompliancePostureReportDto })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  getPosture(
    @Query() query: CompliancePostureQueryDto,
  ): Promise<CompliancePostureReportDto> {
    return this.compliancePosture.evaluatePosture(query);
  }

  @Get("export")
  @Header("Cache-Control", "no-store")
  @Header("X-Content-Type-Options", "nosniff")
  @ApiOperation({
    summary: "一键下载企业治理合规就绪报告 Markdown 附件（仅 ADMIN）",
    description:
      "执行实时只读合规体检并返回带 SHA-256 摘要头的 Markdown 就绪报告附件，可直接用于外部审计或内审归档。",
  })
  @ApiOkResponse({
    description: "合规就绪报告 Markdown 附件（text/markdown; charset=utf-8）",
    content: {
      "text/markdown": { schema: { type: "string" } },
    },
  })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  async exportMarkdown(
    @Query() query: CompliancePostureQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    const payload = await this.compliancePosture.exportMarkdownReport(query);
    res.setHeader("Content-Type", payload.contentType);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${payload.filename}"`,
    );
    res.setHeader("X-Compliance-Score", String(payload.overallScore));
    res.setHeader("X-Compliance-Grade", payload.grade);
    res.setHeader("X-Compliance-Audit-Ready", String(payload.auditReady));
    res.setHeader("X-Compliance-Sha256", payload.sha256);
    res.send(payload.content);
  }
}
