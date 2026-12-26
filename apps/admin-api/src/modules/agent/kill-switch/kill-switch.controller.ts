import { Body, Controller, Get, Post, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { AgentKillSwitchService } from "./agent-kill-switch.service";
import {
  KillSwitchActiveSnapshotDto,
  KillSwitchStateDto,
  ResumeKillSwitchDto,
  SetKillSwitchDto,
} from "./dto/kill-switch.dto";
import { killSwitchError } from "./kill-switch.errors";

/**
 * Wave 19（w19-kill-switch）：Agent 全局紧急停机闸 HTTP 面。
 *
 * 权限：GET 任何登录用户可读（前端顶部横幅「全局已停」要给它看）；
 * POST（含 /resume）仅 ADMIN —— 方法级 @Roles(UserRole.ADMIN) 之外还显式
 * assertAdmin（双保险），非管理员抛 KILL_SWITCH_ADMIN_ONLY（403）。
 *
 * 路由挂在 `agent/kill-switch`（不并入 agent.controller —— 该文件已到
 * size-caps 棘轮顶，新端点按既有惯例独立 controller）。
 */
@ApiTags("Agent")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("agent/kill-switch")
export class KillSwitchController {
  constructor(private readonly killSwitch: AgentKillSwitchService) {}

  @Get()
  @ApiOperation({
    summary: "读取 Agent 全局紧急停机闸状态（任何登录用户）",
    description:
      "返回 global 闸（从未设置过为 null）与项目级闸列表（含已恢复的行）。",
  })
  @ApiOkResponse({ type: KillSwitchStateDto })
  async getState(): Promise<KillSwitchStateDto> {
    return this.killSwitch.getState();
  }

  @Get("active")
  @ApiOperation({
    summary: "读取当前生效的停机闸摘要（管理台顶部红条实时展示）",
    description:
      "走 2s TTL 内存缓存返回当前处于 paused=true 状态的全局与项目级停机闸批量摘要。",
  })
  @ApiOkResponse({ type: KillSwitchActiveSnapshotDto })
  async getActiveSnapshot(): Promise<KillSwitchActiveSnapshotDto> {
    return this.killSwitch.getActiveSnapshot();
  }

  @Post()
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "设置 Agent 全局紧急停机闸（仅 ADMIN）",
    description:
      "body {scope?, scopeId?, paused, reason}。paused=true 拉闸，paused=false 恢复；reason 必填。",
  })
  @ApiOkResponse({ type: KillSwitchStateDto })
  @ApiBadRequestResponse({ description: "参数无效：KILL_SWITCH_INVALID" })
  @ApiForbiddenResponse({ description: "非管理员：KILL_SWITCH_ADMIN_ONLY" })
  async setSwitch(
    @CurrentUser() user: AuthUser,
    @Body() dto: SetKillSwitchDto,
  ): Promise<KillSwitchStateDto> {
    this.assertAdmin(user);
    return this.killSwitch.setSwitch(dto, user);
  }

  @Post("resume")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "恢复 Agent 全局紧急停机闸（仅 ADMIN）",
    description:
      "等价于 POST / 的 paused:false；body {scope?, scopeId?, reason}。",
  })
  @ApiOkResponse({ type: KillSwitchStateDto })
  @ApiBadRequestResponse({ description: "参数无效：KILL_SWITCH_INVALID" })
  @ApiForbiddenResponse({ description: "非管理员：KILL_SWITCH_ADMIN_ONLY" })
  async resume(
    @CurrentUser() user: AuthUser,
    @Body() dto: ResumeKillSwitchDto,
  ): Promise<KillSwitchStateDto> {
    this.assertAdmin(user);
    return this.killSwitch.resume(dto.scope, dto.scopeId, user, dto.reason);
  }

  private assertAdmin(user: AuthUser): void {
    if (!user || user.role !== UserRole.ADMIN) {
      throw killSwitchError("KILL_SWITCH_ADMIN_ONLY");
    }
  }
}
