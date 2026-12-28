import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import { ComplianceWaiverService } from "./compliance-waiver.service";
import {
  ComplianceWaiverListDto,
  ComplianceWaiverViewDto,
  CreateComplianceWaiverDto,
  DecideComplianceWaiverDto,
  ListComplianceWaiversQueryDto,
} from "./dto/compliance-waiver.dto";

/**
 * W15-3 合规巡检风险接受 / 豁免 —— `/compliance-checks/waivers`。
 *
 * ## 授权形态
 * - 类级 `JwtAuthGuard`，登录即可；
 * - 申请 / 取消：`@WriteGuard("compliance-check-waiver", { scope: "authenticated" })`
 *   —— 归属谓词在 service 内（运行发起人 / 申请人 / ADMIN），越权显式 403；
 * - 批准 / 驳回：`@Roles(UserRole.ADMIN)` + service assert 双保险（403
 *   `COMPLIANCE_WAIVER_FORBIDDEN`）；
 * - 列表：按可见性过滤（ADMIN 全部；普通用户只看自己发起运行下的单或自己申请的单）。
 */
@ApiTags("Compliance Waivers")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("compliance-checks/waivers")
export class ComplianceWaiverController {
  constructor(private readonly svc: ComplianceWaiverService) {}

  @Post()
  @WriteGuard("compliance-check-waiver", { scope: "authenticated" })
  @ApiOperation({
    summary: "对未通过的巡检结果申请风险接受（结果所属运行发起人或 ADMIN）",
    description:
      "结果必须 passed=false；expiresAt 必须晚于当前时间；同一结果已有 pending 或未过期 approved 时返回 409。",
  })
  @ApiCreatedResponse({ type: ComplianceWaiverViewDto })
  @ApiBadRequestResponse({ description: "VALIDATION_FAILED" })
  @ApiNotFoundResponse({ description: "COMPLIANCE_CHECK_RESULT_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "COMPLIANCE_CHECK_FORBIDDEN" })
  @ApiConflictResponse({
    description:
      "COMPLIANCE_WAIVER_RESULT_NOT_FAILED / COMPLIANCE_WAIVER_ALREADY_ACTIVE / COMPLIANCE_WAIVER_EXPIRED",
  })
  request(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateComplianceWaiverDto,
  ): Promise<ComplianceWaiverViewDto> {
    return this.svc.request(user, dto);
  }

  @Get()
  @ApiOperation({
    summary: "风险接受单列表（分页；ADMIN 看全部，普通用户按可见性过滤）",
  })
  @ApiOkResponse({ type: ComplianceWaiverListDto })
  list(
    @CurrentUser() user: AuthUser,
    @Query() query: ListComplianceWaiversQueryDto,
  ): Promise<ComplianceWaiverListDto> {
    return this.svc.list(user, query);
  }

  @Post(":id/approve")
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  @ApiOperation({
    summary: "批准风险接受单（ADMIN；pending→approved）",
    description:
      "仅 pending 可批准；已裁决 409 INVALID_STATE；单已过期或 expiresAt<=now 时 409 EXPIRED。",
  })
  @ApiOkResponse({ type: ComplianceWaiverViewDto })
  @ApiNotFoundResponse({ description: "COMPLIANCE_WAIVER_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "COMPLIANCE_WAIVER_FORBIDDEN" })
  @ApiConflictResponse({
    description:
      "COMPLIANCE_WAIVER_INVALID_STATE / COMPLIANCE_WAIVER_EXPIRED / COMPLIANCE_WAIVER_ALREADY_ACTIVE",
  })
  approve(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: DecideComplianceWaiverDto,
  ): Promise<ComplianceWaiverViewDto> {
    return this.svc.approve(user, id, dto);
  }

  @Post(":id/reject")
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  @ApiOperation({
    summary: "驳回风险接受单（ADMIN；pending→rejected）",
    description:
      "仅 pending 可驳回；已裁决 409 INVALID_STATE；已过期 409 EXPIRED。",
  })
  @ApiOkResponse({ type: ComplianceWaiverViewDto })
  @ApiNotFoundResponse({ description: "COMPLIANCE_WAIVER_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "COMPLIANCE_WAIVER_FORBIDDEN" })
  @ApiConflictResponse({
    description: "COMPLIANCE_WAIVER_INVALID_STATE / COMPLIANCE_WAIVER_EXPIRED",
  })
  reject(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: DecideComplianceWaiverDto,
  ): Promise<ComplianceWaiverViewDto> {
    return this.svc.reject(user, id, dto);
  }

  @Post(":id/cancel")
  @WriteGuard("compliance-check-waiver", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "取消风险接受申请（申请人或 ADMIN；pending→cancelled）",
  })
  @ApiOkResponse({ type: ComplianceWaiverViewDto })
  @ApiNotFoundResponse({ description: "COMPLIANCE_WAIVER_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "COMPLIANCE_CHECK_FORBIDDEN" })
  @ApiConflictResponse({ description: "COMPLIANCE_WAIVER_INVALID_STATE" })
  cancel(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<ComplianceWaiverViewDto> {
    return this.svc.cancel(user, id);
  }
}
