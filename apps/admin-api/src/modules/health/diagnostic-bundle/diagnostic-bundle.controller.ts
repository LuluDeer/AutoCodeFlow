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
import {
  DiagnosticBundleService,
  type DiagnosticBundleActor,
} from "./diagnostic-bundle.service";
import {
  DiagnosticBundleArchiveDto,
  ExportDiagnosticBundleDto,
  ValidateEgressProxyDto,
  ValidateEgressProxyResponseDto,
} from "./dto/diagnostic-bundle.dto";

/**
 * Redacted Diagnostic Archive & Pre-Deploy Egress Proxy Validator API.
 *
 * Auth matrix compliance:
 * - Class-level `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN)`.
 * - Never combines `@Roles` with `@WriteGuard`.
 * - Static routes only (`POST /health/diagnostic-bundle/export`,
 *   `POST /health/diagnostic-bundle/validate-proxy`).
 */
@ApiTags("Health Check")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("health/diagnostic-bundle")
export class DiagnosticBundleController {
  constructor(private readonly service: DiagnosticBundleService) {}

  @Post("export")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "导出跨文件一致别名脱敏诊断归档（仅管理员）",
    description:
      "生成包含 doctor-report.json、config-shape.json、queue-executors-snapshot.json、provider-mcp-health.json 与 manifest.json 的有界脱敏诊断归档（acf-diagnostic-bundle/1）。相同密钥/IP/主机名/邮箱跨全部文件映射为一致别名（[SECRET_01]/[IP_01]/[HOST_01]/[EMAIL_01]），不泄露任何原始敏感值，并写入仅元数据审计日志 health.diagnostic_bundle.export。",
  })
  @ApiOkResponse({ type: DiagnosticBundleArchiveDto })
  @ApiBadRequestResponse({ description: "VALIDATION_FAILED" })
  @ApiForbiddenResponse({ description: "仅 ADMIN 可访问" })
  exportBundle(
    @Body() dto?: ExportDiagnosticBundleDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<DiagnosticBundleArchiveDto> {
    return this.service.exportBundle(dto, this.toActor(user));
  }

  @Post("validate-proxy")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "部署前企业出站代理、自定义 CA PEM 与放行/拦截规则干跑校验（仅管理员）",
    description:
      "对企业出站代理 URL、allowedUrls/deniedUrls、noProxyHosts 及可选 customCaPem 执行零出站静态校验：语法、协议、云元数据与 SSRF 守卫、X.509 PEM 证书结构/私钥禁入校验与干跑放行/拦截求值；全程绝不回显代理 Basic Auth 凭据。",
  })
  @ApiOkResponse({ type: ValidateEgressProxyResponseDto })
  @ApiBadRequestResponse({ description: "VALIDATION_FAILED" })
  @ApiForbiddenResponse({ description: "仅 ADMIN 可访问" })
  validateProxy(
    @Body() dto: ValidateEgressProxyDto,
  ): ValidateEgressProxyResponseDto {
    return this.service.validateProxy(dto);
  }

  private toActor(user?: RequestUser): DiagnosticBundleActor | undefined {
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
    };
  }
}
