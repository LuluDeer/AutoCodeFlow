import { Controller, Get, HttpCode, Param, Post } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  CapabilitySecurityScanService,
  type CapabilitySecurityScanActor,
} from "./capability-security-scan.service";
import { CapabilitySecurityScanViewDto } from "./dto/capability-security-scan.dto";

/**
 * Wave 19 / w19-skill-scan：能力版本内容安全扫描端点。
 *
 *  GET  /api/capabilities/:id/versions/:versionId/security-scan   读最近一次扫描结论（JWT 可读）
 *  POST /api/capabilities/:id/versions/:versionId/security-scan   run-on-demand 重扫并落库（ADMIN）
 *
 * `:versionId` 是 `capability_versions.id`（行 UUID），不是版本号字符串——同能力的
 * 版本号在路径里已有 `:version` 的既有端点（yank），这里走主键避免歧义。
 */
@ApiTags("Capabilities")
@ApiBearerAuth("JWT")
@Controller("capabilities")
export class CapabilitySecurityScanController {
  constructor(private readonly svc: CapabilitySecurityScanService) {}

  @Get(":id/versions/:versionId/security-scan")
  @ApiOperation({ summary: "读取能力版本的内容安全扫描结论" })
  @ApiParam({ name: "id", description: "capability UUID" })
  @ApiParam({ name: "versionId", description: "capability_versions.id (UUID)" })
  @ApiOkResponse({ type: CapabilitySecurityScanViewDto })
  @ApiResponse({ status: 404, description: "能力或该版本不存在" })
  getScan(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("versionId", ParseUuidShapePipe) versionId: string,
  ): Promise<CapabilitySecurityScanViewDto> {
    return this.svc.getScan(id, versionId);
  }

  @Post(":id/versions/:versionId/security-scan")
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  @ApiOperation({
    summary: "对能力版本做内容安全扫描并保存 scanState/scanFindings（ADMIN）",
  })
  @ApiParam({ name: "id", description: "capability UUID" })
  @ApiParam({ name: "versionId", description: "capability_versions.id (UUID)" })
  @ApiOkResponse({ type: CapabilitySecurityScanViewDto })
  @ApiResponse({ status: 404, description: "能力或该版本不存在" })
  runScan(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("versionId", ParseUuidShapePipe) versionId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<CapabilitySecurityScanViewDto> {
    const actor: CapabilitySecurityScanActor = {
      id: user.id,
      username: user.username,
    };
    return this.svc.runScan(id, versionId, actor);
  }
}
