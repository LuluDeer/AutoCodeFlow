import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import { ComplianceEvidenceService } from "./compliance-evidence.service";
import {
  ComplianceEvidenceListDto,
  ComplianceEvidenceSnapshotDto,
  ComplianceEvidenceVerifyDto,
  ComplianceEvidenceViewDto,
  CreateComplianceEvidenceNoteDto,
  ListComplianceEvidenceQueryDto,
  VerifyComplianceEvidenceQueryDto,
} from "./dto/compliance-evidence.dto";

/**
 * W9-8 合规巡检证据链 —— `/compliance-evidence`。
 *
 * ## 授权形态
 * - 类级 `JwtAuthGuard`，登录即可；
 * - 写端点（snapshot / notes）：`@WriteGuard("compliance-evidence",
 *   { scope: "authenticated" })`，归属谓词在 service 内（发起人或 ADMIN），
 *   越权显式 403 `COMPLIANCE_EVIDENCE_FORBIDDEN`；
 * - 读端点（runs/:runId）：发起人或 ADMIN 可见，其余与不存在同形 404
 *   `COMPLIANCE_EVIDENCE_NOT_FOUND`；
 * - 校验端点（verify）：`@Roles(UserRole.ADMIN)` + service assertAdmin 双保险。
 */
@ApiTags("Compliance Evidence")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("compliance-evidence")
export class ComplianceEvidenceController {
  constructor(private readonly svc: ComplianceEvidenceService) {}

  @Post("runs/:runId/snapshot")
  @WriteGuard("compliance-evidence", { scope: "authenticated" })
  @ApiOperation({
    summary: "记录巡检当时的模板策略指纹（幂等；指纹变化追加漂移证据）",
    description:
      "按当前模板 items + severity 计算 canonical sha256；同 run 同 hash 不重复写 policy_snapshot；同 run 出现不同 hash 时追加 drift_detected。",
  })
  @ApiCreatedResponse({ type: ComplianceEvidenceSnapshotDto })
  @ApiNotFoundResponse({ description: "COMPLIANCE_EVIDENCE_RUN_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "COMPLIANCE_EVIDENCE_FORBIDDEN" })
  snapshot(
    @CurrentUser() user: AuthUser,
    @Param("runId", ParseUuidShapePipe) runId: string,
  ): Promise<ComplianceEvidenceSnapshotDto> {
    return this.svc.snapshot(user, runId);
  }

  @Post("runs/:runId/notes")
  @WriteGuard("compliance-evidence", { scope: "authenticated" })
  @ApiOperation({
    summary: "追加巡检结论备注证据（note ≤ 2000、evidenceRef ≤ 1000）",
  })
  @ApiCreatedResponse({ type: ComplianceEvidenceViewDto })
  @ApiNotFoundResponse({ description: "COMPLIANCE_EVIDENCE_RUN_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "COMPLIANCE_EVIDENCE_FORBIDDEN" })
  addNote(
    @CurrentUser() user: AuthUser,
    @Param("runId", ParseUuidShapePipe) runId: string,
    @Body() dto: CreateComplianceEvidenceNoteDto,
  ): Promise<ComplianceEvidenceViewDto> {
    return this.svc.addNote(user, runId, dto);
  }

  @Get("runs/:runId")
  @ApiOperation({
    summary: "分页读取巡检证据链（时间正序；仅发起人或 ADMIN 可见）",
  })
  @ApiOkResponse({ type: ComplianceEvidenceListDto })
  @ApiNotFoundResponse({ description: "COMPLIANCE_EVIDENCE_NOT_FOUND" })
  list(
    @CurrentUser() user: AuthUser,
    @Param("runId", ParseUuidShapePipe) runId: string,
    @Query() query: ListComplianceEvidenceQueryDto,
  ): Promise<ComplianceEvidenceListDto> {
    return this.svc.list(user, runId, query);
  }

  @Get("verify")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "校验巡检运行当前模板指纹与 expectedHash 是否一致（ADMIN）",
  })
  @ApiQuery({ name: "runId", format: "uuid" })
  @ApiQuery({ name: "expectedHash", description: "64 位小写十六进制 sha256" })
  @ApiOkResponse({ type: ComplianceEvidenceVerifyDto })
  @ApiBadRequestResponse({ description: "COMPLIANCE_EVIDENCE_INVALID_HASH" })
  @ApiNotFoundResponse({ description: "COMPLIANCE_EVIDENCE_RUN_NOT_FOUND" })
  verify(
    @CurrentUser() user: AuthUser,
    @Query() query: VerifyComplianceEvidenceQueryDto,
  ): Promise<ComplianceEvidenceVerifyDto> {
    return this.svc.verify(user, query.runId, query.expectedHash);
  }
}
