import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiExtraModels,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import {
  GenerateShiftHandoverDto,
  ShiftHandoverActiveSessionDto,
  ShiftHandoverChecklistItemDto,
  ShiftHandoverCompletedSummaryDto,
  ShiftHandoverDossierDto,
  ShiftHandoverPendingApprovalDto,
  ShiftHandoverRecentTriggerDto,
  ShiftHandoverUnresolvedFailureDto,
} from "./dto/shift-handover.dto";
import { ShiftHandoverService } from "./shift-handover.service";

/**
 * INNOV-5：企业自动化运维「一键值班交接单（Shift Handover Dossier）」接口 —— `/api/shift-handover`。
 *
 * 严格只读聚合（零数据库写入），聚合紧急停机闸状态、进行中/挂起数字员工会话、
 * Agent 待审批队列、窗口内最新仍失败任务及近期入站事件触发器统计，并生成带规范化
 * SHA-256 完整性指纹的结构化交接包与 Markdown 交接单。
 *
 * 权限策略：仅限 `UserRole.ADMIN`（`@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN)`），
 * 按全仓角色门控契约不与 `@WriteGuard` 共存。
 */
@ApiTags("Shift Handover")
@ApiBearerAuth()
@ApiExtraModels(
  GenerateShiftHandoverDto,
  ShiftHandoverActiveSessionDto,
  ShiftHandoverPendingApprovalDto,
  ShiftHandoverUnresolvedFailureDto,
  ShiftHandoverRecentTriggerDto,
  ShiftHandoverChecklistItemDto,
  ShiftHandoverCompletedSummaryDto,
  ShiftHandoverDossierDto,
)
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("shift-handover")
export class ShiftHandoverController {
  constructor(private readonly shiftHandoverService: ShiftHandoverService) {}

  @Post("generate")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "一键生成企业自动化运维值班交接单",
    description:
      "按指定回顾窗口（1–72 小时，默认 12）只读聚合停机闸、未结数字员工会话、待人工审批、窗口内最新仍失败任务与近期入站事件触发器态势，自动生成按严重度排序的交接核对清单、经 RuntimeSecretScrubber 脱敏的交班备注与可粘贴至值班群/工单的标准 Markdown 交接单，并附规范化 SHA-256 完整性摘要。各聚合维度独立 fail-open 降级，异常写入 degradedSections 而不返回 500。",
  })
  @ApiOkResponse({
    type: ShiftHandoverDossierDto,
    description: "结构化值班交接单与 Markdown 交接正文",
  })
  generate(
    @Body() body: GenerateShiftHandoverDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<ShiftHandoverDossierDto> {
    return this.shiftHandoverService.generate(body, user);
  }
}
