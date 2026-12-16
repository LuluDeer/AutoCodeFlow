import {
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../users/entities/user.entity";
import { OrchestrationBudgetReclaimSweepService } from "./orchestration-budget-reclaim-sweep.service";

/**
 * P4 · 预算/租约回收清扫的手动触发面（仅 ADMIN）。
 *
 * 与 cron 走**同一个** `sweep()`：grace / limit 仍从 ConfigService 读，端点刻意不
 * 接受入参覆盖——否则一次「临时放宽 grace」的调用就能绕过宽限期去退别人正在用的
 * 预留。cron 表达式不变（本切片只补「等下一拍 5 分钟」之外的排障与验收手段）。
 *
 * 单独一个 controller 文件：route-authz-matrix 要求一个文件一个 @Controller。
 */
@ApiTags("OrchestrationSweep")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("orchestration-sweeps")
export class OrchestrationSweepController {
  constructor(
    private readonly sweeps: OrchestrationBudgetReclaimSweepService,
  ) {}

  @Post("budget-reclaim")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "手动扫一轮孤儿预算预留/租约回收（与 cron 同一实现，参数不可覆盖）",
  })
  @ApiForbiddenResponse({ description: "角色不足（仅 ADMIN）" })
  runBudgetReclaim() {
    return this.sweeps.sweep();
  }
}
