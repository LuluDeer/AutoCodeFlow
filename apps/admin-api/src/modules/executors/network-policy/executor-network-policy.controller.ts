import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import {
  EffectiveExecutorNetworkPolicyQueryDto,
  ExecutorNetworkPolicyEffectiveDto,
  ExecutorNetworkPolicyListDto,
  ExecutorNetworkPolicyViewDto,
  UpsertExecutorNetworkPolicyDto,
} from "./dto/executor-network-policy.dto";
import { ExecutorNetworkPolicyService } from "./executor-network-policy.service";

/**
 * Wave 16 W16-6 执行器出网策略管理面 —— `/api/executor-network-policies`。
 *
 * 整个控制器 `@Roles(UserRole.ADMIN)`：策略含代理地址、白名单与 CA 配置，属管理面；
 * 读面（列表 / 生效策略预览）与写面（PUT / DELETE）均仅 ADMIN。
 * 所有响应的 `caCert` 均脱敏为占位符，绝不回显完整证书。
 */
@ApiTags("Executor Network Policies")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("executor-network-policies")
export class ExecutorNetworkPolicyController {
  constructor(private readonly policies: ExecutorNetworkPolicyService) {}

  @Get()
  @ApiOperation({
    summary: "列出执行器出网策略（全局基线与按执行器覆写）",
    description:
      "global 置顶，其余按 executorId 升序；caCert 恒脱敏为占位符，不回显完整证书。",
  })
  @ApiOkResponse({ type: ExecutorNetworkPolicyListDto })
  list(): Promise<ExecutorNetworkPolicyListDto> {
    return this.policies.list();
  }

  @Get("effective")
  @ApiOperation({
    summary: "预览执行器生效出网策略与进程环境变量白名单",
    description:
      "executor 覆盖 global；proxyUrl/noProxy/caCert 在 executor 层显式 null 表示清空且不继承 global 敏感值，字段省略才继承。processEnv 仅含允许透出的白名单键。",
  })
  @ApiOkResponse({ type: ExecutorNetworkPolicyEffectiveDto })
  @ApiBadRequestResponse({
    description: "EXECUTOR_NETWORK_POLICY_INVALID_PROXY / INVALID_CERT",
  })
  effective(
    @Query() query: EffectiveExecutorNetworkPolicyQueryDto,
  ): Promise<ExecutorNetworkPolicyEffectiveDto> {
    return this.policies.effective(query.executorId);
  }

  @Put("global")
  @ApiOperation({
    summary: "写入全局执行器出网策略（仅 ADMIN，幂等 upsert）",
    description:
      "proxyUrl 仅 http/https 且禁内嵌凭据；allowHosts 仅具体主机名且禁通配符；caCert ≤64KB。未传字段保留原值，显式 null 清空对应敏感值。",
  })
  @ApiOkResponse({ type: ExecutorNetworkPolicyViewDto })
  @ApiForbiddenResponse({ description: "EXECUTOR_NETWORK_POLICY_FORBIDDEN" })
  @ApiBadRequestResponse({
    description:
      "EXECUTOR_NETWORK_POLICY_INVALID_PROXY / INVALID_CERT / INVALID_HOST / INVALID_NO_PROXY",
  })
  upsertGlobal(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpsertExecutorNetworkPolicyDto,
  ): Promise<ExecutorNetworkPolicyViewDto> {
    return this.policies.upsertGlobal(user, dto);
  }

  @Put("executor/:executorId")
  @ApiOperation({
    summary: "写入按执行器覆写的出网策略（仅 ADMIN，幂等 upsert）",
    description:
      "未传字段继承 global；proxyUrl/noProxy/caCert 显式 null 表示显式清空且不继承 global 的敏感代理或 CA。",
  })
  @ApiOkResponse({ type: ExecutorNetworkPolicyViewDto })
  @ApiForbiddenResponse({ description: "EXECUTOR_NETWORK_POLICY_FORBIDDEN" })
  @ApiBadRequestResponse({
    description:
      "EXECUTOR_NETWORK_POLICY_INVALID_PROXY / INVALID_CERT / INVALID_HOST / INVALID_NO_PROXY",
  })
  upsertExecutor(
    @CurrentUser() user: AuthUser,
    @Param("executorId") executorId: string,
    @Body() dto: UpsertExecutorNetworkPolicyDto,
  ): Promise<ExecutorNetworkPolicyViewDto> {
    return this.policies.upsertExecutor(user, executorId, dto);
  }

  @Delete("executor/:executorId")
  @ApiOperation({
    summary: "删除按执行器覆写的出网策略（仅 ADMIN）",
    description: "删除后该执行器回退到 global 生效策略；覆写不存在返回 404。",
  })
  @ApiOkResponse({
    schema: {
      type: "object",
      properties: { ok: { type: "boolean", enum: [true] } },
      required: ["ok"],
    },
  })
  @ApiForbiddenResponse({ description: "EXECUTOR_NETWORK_POLICY_FORBIDDEN" })
  @ApiNotFoundResponse({ description: "EXECUTOR_NETWORK_POLICY_NOT_FOUND" })
  deleteExecutor(
    @CurrentUser() user: AuthUser,
    @Param("executorId") executorId: string,
  ): Promise<{ ok: true }> {
    return this.policies.deleteExecutor(user, executorId);
  }
}
