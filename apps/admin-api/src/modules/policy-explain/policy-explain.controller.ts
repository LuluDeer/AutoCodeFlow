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
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { UserRole } from "../users/entities/user.entity";
import {
  PolicyExplainRequestDto,
  PolicyExplainResponseDto,
  PolicyLayerCatalogResponseDto,
} from "./dto/policy-explain.dto";
import { PolicyExplainService } from "./policy-explain.service";

/**
 * 统一多层策略溯源诊断（Policy Explain）HTTP 控制器。
 *
 * 路由（挂全局前缀 `/api`）：
 *  - `GET  /api/governance/policy-explain/layers` —— 返回按运行时优先级排列的 7 层治理目录与冲突裁决说明
 *  - `POST /api/governance/policy-explain`        —— 100% 只读零副作用的多层策略溯源模拟与修复指引
 *
 * 鉴权口径：
 *  - 全部端点受 `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN)` 保护（严格对齐
 *    `@Roles` 与 `@WriteGuard` 不共存规则）。
 */
@ApiTags("Governance Policy Explain")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("governance/policy-explain")
export class PolicyExplainController {
  constructor(private readonly policyExplainService: PolicyExplainService) {}

  @Get("layers")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "查询多层治理策略优先级目录与当前服务装配状态（管理员）",
    description:
      "按运行时严格优先级（1→7）返回 Kill-Switch、硬边界、工具权限与员工审批策略、沙箱策略交集、执行器出网策略、内容护栏与持久化审批票据目录及冲突裁决规则。",
  })
  @ApiOkResponse({
    type: PolicyLayerCatalogResponseDto,
    description: "有序治理层目录与冲突裁决说明",
  })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  getLayers(): PolicyLayerCatalogResponseDto {
    return this.policyExplainService.getLayerCatalog();
  }

  @Post()
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "统一多层策略溯源诊断（只读零副作用，管理员）",
    description:
      "在不执行工具、不写入数据库、不消耗审批次数的前提下，贯穿 7 层治理防线评估指定会话/员工/项目/执行器/工具/命令/路径/主机/输出文本，返回最终裁决、决定层、全链路轨迹与管理后台修复指引。",
  })
  @ApiBody({ type: PolicyExplainRequestDto, required: false })
  @ApiOkResponse({
    type: PolicyExplainResponseDto,
    description: "多层策略溯源诊断报告",
  })
  @ApiBadRequestResponse({ description: "请求参数校验失败" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  explain(
    @Body() dto?: PolicyExplainRequestDto,
  ): Promise<PolicyExplainResponseDto> {
    return this.policyExplainService.explain(dto ?? {});
  }
}
