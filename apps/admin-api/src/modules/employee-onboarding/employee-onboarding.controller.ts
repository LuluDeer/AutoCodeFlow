import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import {
  ApplyOnboardingDraftDto,
  ApplyOnboardingDraftResponseDto,
  CreateOnboardingDraftDto,
  EmployeeOnboardingDraftDto,
} from "./dto/employee-onboarding.dto";
import { EmployeeOnboardingService } from "./employee-onboarding.service";

/**
 * Wave 63 · 一句话雇员工控制器（`/api/employee-onboarding`）。
 *
 * 合同 docs/plan/digital-employee-closeloop-v1.md §3：
 *  - 类级 JwtAuthGuard + @Roles(ADMIN, USER)（对齐 employee-desk.controller）；
 *  - 两个写端点均声明 @Roles（满足 route-authz-matrix / write-guard-coverage）；
 *  - `:draftId` 是 HMAC 签名令牌（非 uuid），不走 ParseUuidShapePipe。
 */
@ApiTags("Employee Onboarding")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("employee-onboarding")
export class EmployeeOnboardingController {
  constructor(private readonly onboarding: EmployeeOnboardingService) {}

  @Post("draft")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "根据一句话岗位描述生成数字员工草稿卡（AI + 规则兜底）",
  })
  @ApiOkResponse({ type: EmployeeOnboardingDraftDto })
  createDraft(
    @Body() dto: CreateOnboardingDraftDto,
  ): Promise<EmployeeOnboardingDraftDto> {
    return this.onboarding.createDraft(dto);
  }

  @Post("draft/:draftId/apply")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "确认草稿：创建 draft 员工 + draft 版本（不发布、不授权）",
  })
  @ApiParam({
    name: "draftId",
    description: "草稿签名令牌（base64url.base64url）",
  })
  @ApiCreatedResponse({ type: ApplyOnboardingDraftResponseDto })
  applyDraft(
    @Param("draftId") draftId: string,
    @Body() dto: ApplyOnboardingDraftDto,
    @CurrentUser() user: AuthUser,
  ): Promise<ApplyOnboardingDraftResponseDto> {
    return this.onboarding.applyDraft(draftId, dto, user);
  }
}
