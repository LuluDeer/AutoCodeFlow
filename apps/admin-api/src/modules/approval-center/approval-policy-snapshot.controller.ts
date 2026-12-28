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
import { UserRole } from "../users/entities/user.entity";
import { ApprovalPolicySnapshotService } from "./approval-policy-snapshot.service";
import {
  ApprovalPolicySnapshotListDto,
  ApprovalPolicySnapshotRecordDto,
  ApprovalPolicySnapshotVerifyDto,
  ListApprovalPolicySnapshotsQueryDto,
  RecordApprovalPolicySnapshotDto,
  VerifyApprovalPolicySnapshotQueryDto,
} from "./dto/approval-policy-snapshot.dto";

/**
 * W11-2 审批策略指纹与漂移复查 —— `/approval-policy-snapshots`。
 *
 * ## 授权形态
 * - 类级 `JwtAuthGuard`，登录即可；
 * - 写端点（record）：`@WriteGuard("approval-policy-snapshots",
 *   { scope: "authenticated" })`，归属谓词在 service 内（ADMIN 或该审批 session
 *   的创建者），越权显式 403 `APPROVAL_POLICY_SNAPSHOT_FORBIDDEN`；
 * - 读端点（:approvalKey）：ADMIN 或 session 创建者可见，其余与不存在同形 404
 *   `APPROVAL_POLICY_SNAPSHOT_NOT_FOUND`；
 * - 校验端点（verify）：`@Roles(UserRole.ADMIN)` + service assertAdmin 双保险。
 */
@ApiTags("Approval Policy Snapshots")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("approval-policy-snapshots")
export class ApprovalPolicySnapshotController {
  constructor(private readonly svc: ApprovalPolicySnapshotService) {}

  @Post(":approvalKey/record")
  @WriteGuard("approval-policy-snapshots", { scope: "authenticated" })
  @ApiOperation({
    summary: "记录审批策略指纹（幂等；指纹变化追加漂移证据）",
    description:
      "按审批单的 policyFingerprint + scope + toolName + argsDigest 计算 canonical sha256（不含 args 原文）；同 approvalKey 同指纹不重复写，指纹变化时追加 drift_detected。",
  })
  @ApiCreatedResponse({ type: ApprovalPolicySnapshotRecordDto })
  @ApiBadRequestResponse({
    description: "APPROVAL_POLICY_SNAPSHOT_INVALID_FINGERPRINT",
  })
  @ApiForbiddenResponse({ description: "APPROVAL_POLICY_SNAPSHOT_FORBIDDEN" })
  @ApiNotFoundResponse({
    description: "APPROVAL_POLICY_SNAPSHOT_APPROVAL_NOT_FOUND",
  })
  record(
    @CurrentUser() user: AuthUser,
    @Param("approvalKey") approvalKey: string,
    @Body() dto: RecordApprovalPolicySnapshotDto,
  ): Promise<ApprovalPolicySnapshotRecordDto> {
    return this.svc.record(approvalKey, dto, String(user.id), user);
  }

  @Get("verify")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "校验审批单当前落库策略指纹与 expectedFingerprint 是否一致（ADMIN）",
  })
  @ApiQuery({ name: "approvalKey", description: "审批幂等键" })
  @ApiQuery({
    name: "expectedFingerprint",
    description: "64 位小写十六进制 sha256",
  })
  @ApiOkResponse({ type: ApprovalPolicySnapshotVerifyDto })
  @ApiBadRequestResponse({
    description: "APPROVAL_POLICY_SNAPSHOT_INVALID_FINGERPRINT",
  })
  @ApiNotFoundResponse({
    description: "APPROVAL_POLICY_SNAPSHOT_APPROVAL_NOT_FOUND",
  })
  verify(
    @CurrentUser() user: AuthUser,
    @Query() query: VerifyApprovalPolicySnapshotQueryDto,
  ): Promise<ApprovalPolicySnapshotVerifyDto> {
    return this.svc.verify(user, query.approvalKey, query.expectedFingerprint);
  }

  @Get(":approvalKey")
  @ApiOperation({
    summary:
      "分页读取审批策略指纹证据链（时间正序；ADMIN 或 session 创建者可见）",
  })
  @ApiOkResponse({ type: ApprovalPolicySnapshotListDto })
  @ApiNotFoundResponse({
    description: "APPROVAL_POLICY_SNAPSHOT_NOT_FOUND",
  })
  list(
    @CurrentUser() user: AuthUser,
    @Param("approvalKey") approvalKey: string,
    @Query() query: ListApprovalPolicySnapshotsQueryDto,
  ): Promise<ApprovalPolicySnapshotListDto> {
    return this.svc.list(user, approvalKey, query);
  }
}
