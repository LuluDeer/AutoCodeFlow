import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Public } from "../../common/decorators/public.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  ListSandboxAuditEventsQueryDto,
  ReportSandboxAuditEventDto,
  SandboxAuditEventListDto,
  SandboxAuditEventViewDto,
} from "./dto/sandbox-audit-event.dto";
import {
  CreateSandboxPolicyDto,
  EffectiveSandboxPolicyDto,
  ListSandboxPoliciesQueryDto,
  ResolveSandboxPolicyDto,
  SandboxPolicyListDto,
  SandboxPolicyViewDto,
  UpdateSandboxPolicyDto,
} from "./dto/sandbox-policy.dto";
import { SandboxPolicyAuthHelper } from "./sandbox-policy-auth.helper";
import { SandboxPolicyService } from "./sandbox-policy.service";

/**
 * W45-9（r78 K3）：沙箱姿态策略化与执行器沙箱审计回传面 —— `/api/sandbox-policies`。
 *
 * 授权口径（严格对齐 `write-guard-coverage.spec.ts` 与 `route-authz-matrix.spec.ts`）：
 *  - 策略 CRUD、策略合成预览与审计流水查询均采用 `@Roles(UserRole.ADMIN)`（由全局
 *    `JwtAuthGuard` + `RolesGuard` 强制，遵循 `@Roles` 与 `@WriteGuard` 不共存规则）；
 *  - `POST /api/sandbox-policies/audit-events` 为执行器/内部调用回传面，声明
 *    `@Public()` + `@WriteGuard("sandbox-audit-events", { scope: "token", reason })`，
 *    由 `SandboxPolicyAuthHelper` 在方法入口做 fail-closed 鉴权（执行器共享令牌 /
 *    执行器独立令牌 / 管理员有效 access JWT 三选一，未通过一律 401）。
 */
@ApiTags("Sandbox Policies")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("sandbox-policies")
export class SandboxPolicyController {
  constructor(
    private readonly service: SandboxPolicyService,
    private readonly authHelper: SandboxPolicyAuthHelper,
  ) {}

  @Get()
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "分页查询沙箱姿态策略列表（ADMIN）",
    description:
      "支持按 scopeType / scopeId / mode / networkMode / enabled / keyword 筛选，按更新时间倒序返回。",
  })
  @ApiOkResponse({ type: SandboxPolicyListDto })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  listPolicies(
    @Query() query: ListSandboxPoliciesQueryDto,
  ): Promise<SandboxPolicyListDto> {
    return this.service.listPolicies(query);
  }

  @Post()
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: "创建沙箱姿态策略（ADMIN）",
    description:
      "支持 global / project / employee / capability 四级粒度；路径禁含 .. 穿越，主机白名单禁裸 * 与协议前缀。",
  })
  @ApiCreatedResponse({ type: SandboxPolicyViewDto })
  @ApiBadRequestResponse({
    description:
      "SANDBOX_POLICY_INVALID_SCOPE / INVALID_PATH / INVALID_COMMAND / INVALID_HOST / INVALID_LIMIT",
  })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  createPolicy(
    @Body() dto: CreateSandboxPolicyDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SandboxPolicyViewDto> {
    return this.service.createPolicy(dto, user);
  }

  @Post("resolve")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "预览项目 + 员工 + 能力组合下的最终合成沙箱策略（ADMIN）",
    description:
      "按 capability > employee > project > global 优先级合成最严交集策略（mode 取最严、failClosed 取 OR、读写路径取目录感知交集、拒绝命令取并集、网络模式取更严且白名单主机取交集、资源上限取最小值），返回带 SHA-256 指纹的策略快照。",
  })
  @ApiOkResponse({ type: EffectiveSandboxPolicyDto })
  @ApiBadRequestResponse({ description: "SANDBOX_POLICY_INVALID_INPUT" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  resolveEffectivePolicy(
    @Body() dto: ResolveSandboxPolicyDto,
  ): Promise<EffectiveSandboxPolicyDto> {
    return this.service.resolveEffectivePolicy(dto);
  }

  @Get("audit-events")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "分页查询沙箱拦截与生效审计流水（含汇总计数，ADMIN）",
    description:
      "支持按 eventKind / action / executorId / employeeId / executionId / sessionId / policyId / keyword / since / until 筛选，并返回筛选范围内的按 action 与 eventKind 汇总计数。",
  })
  @ApiOkResponse({ type: SandboxAuditEventListDto })
  @ApiBadRequestResponse({ description: "SANDBOX_POLICY_INVALID_INPUT" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  listAuditEvents(
    @Query() query: ListSandboxAuditEventsQueryDto,
  ): Promise<SandboxAuditEventListDto> {
    return this.service.listAuditEvents(query);
  }

  @Public()
  @WriteGuard("sandbox-audit-events", {
    scope: "token",
    reason:
      "执行器或内部管理面上报沙箱拦截/生效审计事件：通过执行器共享令牌 / 独立执行器令牌（Authorization Bearer 或 X-Executor-Token）或管理员有效 access JWT 鉴权后落库",
  })
  @Post("audit-events")
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: "上报执行器沙箱拦截/越界/生效审计事件（执行器令牌或管理员 JWT）",
    description:
      "供执行器运行时或内部管理面回传沙箱事件，落库 `sandbox_audit_events` 并返回 201；未提供有效凭据一律 fail-closed 返回 401 INVALID_EXECUTOR_TOKEN。",
  })
  @ApiHeader({
    name: "x-executor-token",
    required: false,
    description: "可选执行器令牌头（与 Authorization: Bearer <token> 等价）",
  })
  @ApiCreatedResponse({ type: SandboxAuditEventViewDto })
  @ApiBadRequestResponse({ description: "SANDBOX_AUDIT_EVENT_INVALID" })
  @ApiUnauthorizedResponse({ description: "INVALID_EXECUTOR_TOKEN" })
  async reportAuditEvent(
    @Body() dto: ReportSandboxAuditEventDto,
    @Headers("authorization") authorization?: string,
    @Headers("x-executor-token") executorTokenHeader?: string,
  ): Promise<SandboxAuditEventViewDto> {
    const caller = await this.authHelper.verifyAuditReporter({
      authorization,
      executorTokenHeader,
      executorId: dto.executorId,
    });
    return this.service.reportAuditEvent(dto, caller);
  }

  @Get(":id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "读取单条沙箱姿态策略详情（ADMIN）" })
  @ApiOkResponse({ type: SandboxPolicyViewDto })
  @ApiNotFoundResponse({ description: "SANDBOX_POLICY_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  getPolicy(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<SandboxPolicyViewDto> {
    return this.service.getPolicy(id);
  }

  @Patch(":id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "更新沙箱姿态策略（ADMIN）",
    description:
      "未传字段保持原值；支持切换作用域与更新文件/命令/网络/资源配额配置。",
  })
  @ApiOkResponse({ type: SandboxPolicyViewDto })
  @ApiNotFoundResponse({ description: "SANDBOX_POLICY_NOT_FOUND" })
  @ApiBadRequestResponse({
    description:
      "SANDBOX_POLICY_INVALID_SCOPE / INVALID_PATH / INVALID_COMMAND / INVALID_HOST / INVALID_LIMIT",
  })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  updatePolicy(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateSandboxPolicyDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SandboxPolicyViewDto> {
    return this.service.updatePolicy(id, dto, user);
  }

  @Delete(":id")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: "删除沙箱姿态策略（ADMIN）",
    description: "删除策略本身，不影响历史 `sandbox_audit_events` 审计证据。",
  })
  @ApiNoContentResponse({ description: "策略已删除" })
  @ApiNotFoundResponse({ description: "SANDBOX_POLICY_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  deletePolicy(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<void> {
    return this.service.deletePolicy(id, user);
  }
}
