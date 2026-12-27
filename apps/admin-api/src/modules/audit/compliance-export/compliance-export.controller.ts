import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { ComplianceExportService } from "./compliance-export.service";
import type { ComplianceExportActor } from "./compliance-export.types";
import {
  ComplianceExportGenerateResponseDto,
  ComplianceExportVerifyResponseDto,
  GenerateComplianceExportDto,
  VerifyComplianceBundleDto,
} from "./dto/compliance-export.dto";

/**
 * Tamper-Evident Audit Chain Verifier & Compliance Evidence Bundle Exporter API.
 *
 * Auth matrix compliance:
 * - Class-level `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN)`.
 * - Never combines `@Roles` with `@WriteGuard`.
 * - Static routes only (`POST /audit/compliance-export/generate`,
 *   `POST /audit/compliance-export/verify`).
 */
@ApiTags("audit")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("audit/compliance-export")
export class ComplianceExportController {
  constructor(private readonly service: ComplianceExportService) {}

  @Post("generate")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "生成防篡改合规证据包与 SHA-256 哈希链（SOC2 / ISO-27001 / 通用治理，仅管理员）",
    description:
      "跨 audit_logs / agent_approvals / approval_auto_policy_rules 生成按 (timestamp ASC, id ASC) 排序、经 sanitizeSecrets 深度脱敏并链接 SHA-256 哈希链的合规取证档案（JSON 或 Markdown），时间窗口上限 90 天、最多 2000 条，同时写入仅元数据审计日志 audit.compliance_bundle.export。",
  })
  @ApiOkResponse({ type: ComplianceExportGenerateResponseDto })
  @ApiBadRequestResponse({ description: "VALIDATION_FAILED" })
  @ApiForbiddenResponse({ description: "仅 ADMIN 可访问" })
  generate(
    @Body() dto: GenerateComplianceExportDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<ComplianceExportGenerateResponseDto> {
    const actor = this.toActor(user);
    return this.service.generate(dto, actor);
  }

  @Post("verify")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "校验已导出合规证据包的 SHA-256 哈希链完整性（仅管理员）",
    description:
      "接收导出的 JSON 证据包（{ chainHeadSha256, records } 或完整导出包），逐条重算链式 SHA-256 摘要并校验规范序与链头根哈希，精确报告任意增、删、重排或篡改的首次失配位置。",
  })
  @ApiOkResponse({ type: ComplianceExportVerifyResponseDto })
  @ApiBadRequestResponse({ description: "VALIDATION_FAILED" })
  @ApiForbiddenResponse({ description: "仅 ADMIN 可访问" })
  verify(
    @Body() dto: VerifyComplianceBundleDto,
  ): ComplianceExportVerifyResponseDto {
    return this.service.verify(dto);
  }

  private toActor(user?: RequestUser): ComplianceExportActor | undefined {
    if (!user) return undefined;
    if (isApiKeyUser(user)) {
      return {
        id: user.userId,
        username: `apikey:${user.keyPrefix}`,
      };
    }
    return {
      id: user.id,
      username: user.username,
      role: user.role,
    };
  }
}
