import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import {
  PreflightToolCallBatchDto,
  PreflightToolCallDto,
  ToolSandboxPreflightBatchResponseDto,
  ToolSandboxPreflightResponseDto,
} from "./dto/tool-replay-sandbox.dto";
import {
  TOOL_SANDBOX_RAW_PROTO_KEYS,
  ToolSandboxRawBodyInterceptor,
  type ToolSandboxRawBodyRequest,
} from "./tool-replay-sandbox.interceptor";
import { ToolReplaySandboxService } from "./tool-replay-sandbox.service";

/**
 * Interactive Tool-Call Dry-Run Sandbox & Multi-Layer Policy Pre-Check HTTP API.
 *
 * Route prefix: `/agent/tool-sandbox` (under global `/api` prefix).
 * Both endpoints are strictly zero-side-effect dry-run diagnostics (zero tool
 * execution, zero DB writes), gated solely by `@UseGuards(JwtAuthGuard)` +
 * `@Roles(UserRole.ADMIN, UserRole.USER)` without `@WriteGuard`.
 */
@ApiTags("Agent Tool Replay Sandbox")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@UseInterceptors(ToolSandboxRawBodyInterceptor)
@Controller("agent/tool-sandbox")
export class ToolReplaySandboxController {
  constructor(private readonly sandboxService: ToolReplaySandboxService) {}

  @Post("preflight")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "单条工具调用四层干跑沙箱预检（零执行、零写库）",
    description:
      "依次执行 Layer 1 参数卫生与明文凭据扫描、Layer 2 深度只读 Shell 分类、Layer 3 拒绝优先治理裁决（permission_rules + approval_auto_policy_rules）与 Layer 4 脱敏审计预览。",
  })
  @ApiBody({ type: PreflightToolCallDto })
  @ApiOkResponse({
    type: ToolSandboxPreflightResponseDto,
    description: "四层干跑预检诊断结果（executed=false, dryRunOnly=true）",
  })
  @ApiBadRequestResponse({
    description: "toolName 缺失或请求字段不合法",
  })
  @ApiForbiddenResponse({
    description: "非管理员请求了无权访问的 projectId 或未获授权的 employeeId",
  })
  preflight(
    @Body() dto: PreflightToolCallDto,
    @CurrentUser() user: RequestUser,
    @Req() req?: ToolSandboxRawBodyRequest,
  ): Promise<ToolSandboxPreflightResponseDto> {
    const preDetectedPrototypeKeys = req?.[TOOL_SANDBOX_RAW_PROTO_KEYS]?.single;
    return this.sandboxService.preflight(dto, {
      user,
      ...(preDetectedPrototypeKeys ? { preDetectedPrototypeKeys } : {}),
    });
  }

  @Post("preflight-batch")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "批量工具调用四层干跑沙箱预检（最多 20 条，适合 SOP/计划预审）",
    description:
      "对最多 20 条候选工具调用执行四层零副作用预检，返回逐条结果及拦截/需审批/自动放行/凭据泄露汇总计数。",
  })
  @ApiBody({ type: PreflightToolCallBatchDto })
  @ApiOkResponse({
    type: ToolSandboxPreflightBatchResponseDto,
    description: "批量预检结果与汇总统计（executed=false, dryRunOnly=true）",
  })
  @ApiBadRequestResponse({
    description: "calls 缺失、为空或超过 20 条上限",
  })
  @ApiForbiddenResponse({
    description:
      "非管理员在批量请求中包含无权访问的 projectId 或未获授权的 employeeId",
  })
  preflightBatch(
    @Body() dto: PreflightToolCallBatchDto,
    @CurrentUser() user: RequestUser,
    @Req() req?: ToolSandboxRawBodyRequest,
  ): Promise<ToolSandboxPreflightBatchResponseDto> {
    const preDetectedPrototypeKeysByIndex =
      req?.[TOOL_SANDBOX_RAW_PROTO_KEYS]?.batchByIndex;
    return this.sandboxService.preflightBatch(dto.calls, {
      user,
      ...(preDetectedPrototypeKeysByIndex
        ? { preDetectedPrototypeKeysByIndex }
        : {}),
    });
  }
}
