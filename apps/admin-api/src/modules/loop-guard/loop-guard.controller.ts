import { Body, Controller, Get, Put, Query, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import {
  ListLoopGuardViolationsQueryDto,
  LoopGuardConfigDto,
  LoopGuardViolationListDto,
  UpdateLoopGuardConfigDto,
} from "./dto/loop-guard.dto";
import { loopGuardError } from "./loop-guard.errors";
import { LoopGuardService } from "./loop-guard.service";
import type { LoopGuardViolationList } from "./loop-guard.constants";

/**
 * W17-3：A2A / 个人自动化回环防护 —— `/loop-guard`。
 *
 * 全部端点 ADMIN：不挂 @Roles（那会由 RolesGuard 抛通用 403 而不是本域码），
 * 在方法内用 `assertAdmin` 显式抛 `LOOP_GUARD_FORBIDDEN`（403）。
 * PUT 是写端点，按 write-guard-coverage 的「声明化」要求挂
 * `@WriteGuard("loop-guard", { scope: "authenticated" })`；真正的角色门在
 * assertAdmin 里（登录即可的声明不宽松执行）。
 */
@ApiTags("Loop Guard")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("loop-guard")
export class LoopGuardController {
  constructor(private readonly loopGuard: LoopGuardService) {}

  @Get("config")
  @ApiOperation({
    summary: "读取回环防护配置（ADMIN）",
    description:
      "返回 windowMs / maxTurns / cooldownMs；缺省为 60000 / 6 / 300000。",
  })
  @ApiOkResponse({ type: LoopGuardConfigDto })
  @ApiForbiddenResponse({ description: "非管理员：LOOP_GUARD_FORBIDDEN" })
  async getConfig(@CurrentUser() user: AuthUser): Promise<LoopGuardConfigDto> {
    this.assertAdmin(user);
    return this.loopGuard.getConfig();
  }

  @Put("config")
  @WriteGuard("loop-guard", { scope: "authenticated" })
  @ApiOperation({
    summary: "更新回环防护配置（ADMIN）",
    description:
      "整包写 system_config 的 loop_guard.config；非法配置返回 LOOP_GUARD_INVALID_CONFIG。",
  })
  @ApiOkResponse({ type: LoopGuardConfigDto })
  @ApiBadRequestResponse({ description: "配置非法：LOOP_GUARD_INVALID_CONFIG" })
  @ApiForbiddenResponse({ description: "非管理员：LOOP_GUARD_FORBIDDEN" })
  async updateConfig(
    @CurrentUser() user: AuthUser,
    @Body() body: UpdateLoopGuardConfigDto,
  ): Promise<LoopGuardConfigDto> {
    this.assertAdmin(user);
    return this.loopGuard.updateConfig(body);
  }

  @Get("violations")
  @ApiOperation({
    summary: "列出回环防护命中记录（ADMIN）",
    description:
      "读 audit_logs 中 action=loop_guard.suppressed 的记录，按时间倒序分页。",
  })
  @ApiOkResponse({ type: LoopGuardViolationListDto })
  @ApiForbiddenResponse({ description: "非管理员：LOOP_GUARD_FORBIDDEN" })
  async listViolations(
    @CurrentUser() user: AuthUser,
    @Query() query: ListLoopGuardViolationsQueryDto,
  ): Promise<LoopGuardViolationListDto> {
    this.assertAdmin(user);
    const result: LoopGuardViolationList =
      await this.loopGuard.listViolations(query);
    return result;
  }

  private assertAdmin(user: AuthUser): void {
    if (!user || user.role !== UserRole.ADMIN) {
      throw loopGuardError("LOOP_GUARD_FORBIDDEN");
    }
  }
}
