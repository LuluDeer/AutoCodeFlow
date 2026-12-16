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
import { OrchestrationDispatchService } from "../dispatch/orchestration-dispatch.service";

/**
 * P4 · dispatch worker 的手动触发面（仅 ADMIN）。
 *
 * 与 cron 走**同一个** `dispatchQueued()`：limit 仍从 ConfigService 读，端点刻意
 * 不接受入参覆盖（与 budget-reclaim 同口径）。单独一个 controller 文件：
 * route-authz-matrix 要求一个文件一个 @Controller。
 */
@ApiTags("OrchestrationSweep")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("orchestration-sweeps")
export class OrchestrationDispatchController {
  constructor(private readonly dispatcher: OrchestrationDispatchService) {}

  @Post("dispatch")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "手动扫一轮 queued 节点派发（与 cron 同一实现，参数不可覆盖）",
  })
  @ApiForbiddenResponse({ description: "角色不足（仅 ADMIN）" })
  runDispatch() {
    return this.dispatcher.dispatchQueued();
  }
}
