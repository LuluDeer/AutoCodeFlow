import {
  Controller,
  HttpCode,
  HttpStatus,
  Logger,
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
import { formatSkipSummary, observeSkipped } from "./skipped-observe.util";

/**
 * P4 · dispatch worker 的手动触发面（仅 ADMIN）。
 *
 * 与 cron 走**同一个** `dispatchQueued()`：limit 仍从 ConfigService 读，端点刻意
 * 不接受入参覆盖（与 budget-reclaim 同口径）。单独一个 controller 文件：
 * route-authz-matrix 要求一个文件一个 @Controller。
 *
 * P2-4：`dispatchQueued()` 的 `skipped` 以前只在这一拍的响应体里闪一次
 * （cron 那条路径整个返回值都丢掉），排障只能猜「enabled 却一直不动」。这里把
 * 同一份 `skipped` 交给 `skipped-observe.util` 归一出**稳定 reason code 计数**，
 * 落一行既有日志通道的摘要——返回体形状不变，读侧无需二次计算。
 */
@ApiTags("OrchestrationSweep")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("orchestration-sweeps")
export class OrchestrationDispatchController {
  private readonly logger = new Logger(OrchestrationDispatchController.name);

  constructor(private readonly dispatcher: OrchestrationDispatchService) {}

  @Post("dispatch")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "手动扫一轮 queued 节点派发（与 cron 同一实现，参数不可覆盖）",
  })
  @ApiForbiddenResponse({ description: "角色不足（仅 ADMIN）" })
  async runDispatch() {
    const result = await this.dispatcher.dispatchQueued();
    const skipped = observeSkipped(result.skipped);
    if (skipped.total > 0) {
      this.logger.warn(
        `Orchestration dispatch skipped nodes: ${formatSkipSummary(skipped)}`,
      );
    }
    return result;
  }
}
