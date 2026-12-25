import { Body, Controller, Get, Post, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { AgentAutoResumeService } from "./agent-auto-resume.service";
import type {
  AutoResumePolicyView,
  AutoResumeScanResult,
} from "./auto-resume.constants";
import type { AutoResumeCandidatesView } from "./agent-auto-resume.service";
import {
  ContinueAllAutoResumeDto,
  DismissAutoResumeDto,
} from "./dto/auto-resume.dto";

/**
 * Wave 19（w19-auto-resume）：会话自动恢复的 HTTP 面。
 *
 * 路由段：`/api/agent/session-auto-resume/*`
 *  - GET  /policy      → 当前 policy/settleMs/concurrency/selectionLimit
 *  - GET  /candidates  → 按当前 policy 的只读候选（不自动续跑）
 *  - POST /scan        → 手动触发一轮扫描（policy=resume 时才真的续跑）
 *  - POST /dismiss     → 人工「不再继续」：把该会话未结算 marker 结算掉
 *  - POST /continue-all→ 人工「继续全部」：对给定（缺省全部）候选续跑
 *
 * 权限沿用既有 agent 面：class 级 JwtAuthGuard + 方法级 @Roles(ADMIN, USER)。
 * 本切片只做角色级门，行级归属（用户自己的会话）留给后续接线时按
 * assertAgentSessionAccess 同口径收紧。
 */
@ApiTags("Agent Session Auto Resume")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("agent/session-auto-resume")
export class AgentAutoResumeController {
  constructor(private readonly service: AgentAutoResumeService) {}

  @Get("policy")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "读取会话自动恢复策略（policy/settleMs/concurrency）",
  })
  @ApiOkResponse({ description: "当前策略快照" })
  getPolicy(): AutoResumePolicyView {
    return this.service.getPolicy();
  }

  @Get("candidates")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "按当前 policy 列出可恢复的会话候选（只读）" })
  @ApiOkResponse({ description: "当前 policy 下的候选列表" })
  async getCandidates(
    @CurrentUser() _user?: AuthUser,
  ): Promise<AutoResumeCandidatesView> {
    return this.service.listCandidates(new Date());
  }

  @Post("scan")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "手动触发一轮会话自动恢复扫描" })
  @ApiOkResponse({ description: "本轮扫描结果：candidates/resumed/skipped" })
  async scan(): Promise<AutoResumeScanResult> {
    return this.service.scan(new Date());
  }

  @Post("dismiss")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "不再继续：把该会话的未结算恢复标记置为已结算" })
  @ApiOkResponse({ description: "实际结算的 marker 数" })
  async dismiss(
    @Body() dto: DismissAutoResumeDto,
  ): Promise<{ ok: boolean; dismissed: number }> {
    const dismissed = await this.service.dismiss(dto.sessionId);
    return { ok: true, dismissed };
  }

  @Post("continue-all")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "继续全部：对给定（缺省当前全部）候选执行自动续跑" })
  @ApiOkResponse({ description: "本轮续跑结果：candidates/resumed/skipped" })
  async continueAll(
    @Body() dto: ContinueAllAutoResumeDto,
  ): Promise<AutoResumeScanResult> {
    return this.service.continueAll(dto?.candidates ?? undefined, new Date());
  }
}
