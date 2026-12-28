import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { WriteGuard } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { AgentAutoResumeService } from "./agent-auto-resume.service";
import type {
  AutoResumeBatchDismissResult,
  AutoResumePolicyView,
  AutoResumeScanResult,
} from "./auto-resume.constants";
import type { AutoResumeCandidatesView } from "./agent-auto-resume.service";
import {
  ContinueAllAutoResumeDto,
  ContinueBatchAutoResumeDto,
  ContinueBatchAutoResumeResponseDto,
  DismissAutoResumeDto,
  DismissBatchAutoResumeDto,
  DismissBatchAutoResumeResponseDto,
} from "./dto/auto-resume.dto";

/**
 * Wave 19（w19-auto-resume）+ W45-3：会话自动恢复的 HTTP 面。
 *
 * 路由段：`/api/agent/session-auto-resume/*`
 *  - GET  /policy         → 当前 policy/unsettledPolicy/settleMs/settleWindowMs/concurrency/selectionLimit
 *  - GET  /candidates     → 按当前 policy 与稳定态的只读候选（不自动续跑，自动过滤子代理）
 *  - POST /scan           → 手动触发一轮扫描（稳定态 + policy=resume 时才真的续跑）
 *  - POST /dismiss        → 人工「不再继续」：把该会话未结算 marker 结算掉
 *  - POST /continue-all   → 人工「继续全部」：对给定（缺省全部）候选续跑
 *  - POST /continue-batch → 前端恢复提示条一键批量继续（@WriteGuard authenticated）
 *  - POST /dismiss-batch  → 前端恢复提示条一键批量放弃（@WriteGuard authenticated）
 *
 * 既有端点沿用方法级 @Roles(ADMIN, USER)；新增批量端点使用 @WriteGuard(scope='authenticated')
 * 与 class 级 JwtAuthGuard 配合，满足全仓写面守卫不共存纪律。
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
    summary:
      "读取会话自动恢复策略（policy/unsettledPolicy/settleMs/settleWindowMs/concurrency）",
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
    @CurrentUser() user?: AuthUser,
  ): Promise<AutoResumeCandidatesView> {
    return this.service.listCandidates(new Date(), { viewer: user });
  }

  @Post("scan")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "手动触发一轮会话自动恢复扫描" })
  @ApiOkResponse({ description: "本轮扫描结果：candidates/resumed/skipped" })
  async scan(@CurrentUser() user?: AuthUser): Promise<AutoResumeScanResult> {
    return this.service.scan(new Date(), { viewer: user });
  }

  @Post("dismiss")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "不再继续：把该会话的未结算恢复标记置为已结算" })
  @ApiOkResponse({ description: "实际结算的 marker 数" })
  async dismiss(
    @Body() dto: DismissAutoResumeDto,
    @CurrentUser() user?: AuthUser,
  ): Promise<{ ok: boolean; dismissed: number }> {
    const dismissed = await this.service.dismiss(
      dto.sessionId,
      new Date(),
      user,
    );
    return { ok: true, dismissed };
  }

  @Post("continue-all")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "继续全部：对给定（缺省当前全部）候选执行自动续跑" })
  @ApiOkResponse({ description: "本轮续跑结果：candidates/resumed/skipped" })
  async continueAll(
    @Body() dto: ContinueAllAutoResumeDto,
    @CurrentUser() user?: AuthUser,
  ): Promise<AutoResumeScanResult> {
    return this.service.continueAll(
      dto?.candidates ?? undefined,
      new Date(),
      user,
    );
  }

  @Post("continue-batch")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("agent-session-auto-resume", { scope: "authenticated" })
  @ApiOperation({
    summary: "批量继续：按会话 ID 或候选列表一键批量续跑（供恢复提示条调用）",
  })
  @ApiOkResponse({
    description: "批量续跑结果：candidates/resumed/skipped",
    type: ContinueBatchAutoResumeResponseDto,
  })
  async continueBatch(
    @Body() dto: ContinueBatchAutoResumeDto,
    @CurrentUser() user?: AuthUser,
  ): Promise<AutoResumeScanResult> {
    return this.service.continueBatch(
      {
        sessionIds: dto?.sessionIds,
        candidates: dto?.candidates,
      },
      new Date(),
      user,
    );
  }

  @Post("dismiss-batch")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("agent-session-auto-resume", { scope: "authenticated" })
  @ApiOperation({
    summary:
      "批量放弃：按会话 ID 列表（省略则放弃全部候选）一键批量结算恢复标记",
  })
  @ApiOkResponse({
    description: "批量结算结果",
    type: DismissBatchAutoResumeResponseDto,
  })
  async dismissBatch(
    @Body() dto: DismissBatchAutoResumeDto,
    @CurrentUser() user?: AuthUser,
  ): Promise<AutoResumeBatchDismissResult> {
    return this.service.dismissBatch(dto?.sessionIds, new Date(), user);
  }
}
