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
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../users/entities/user.entity";
import {
  EgressFirewallPresetsResponseDto,
  InspectEgressPayloadDto,
  InspectEgressPayloadResponseDto,
  TestEgressPolicyDto,
  TestEgressPolicyResponseDto,
} from "./dto/egress-firewall.dto";
import { EgressFirewallService } from "./egress-firewall.service";

/**
 * 出站白名单治理与工具调用 DLP 外泄防火墙控制器 —— `/api/guardrails/egress-firewall`。
 *
 * 鉴权与路由规范：
 *  - 类级 `@UseGuards(JwtAuthGuard)` + 方法级显式 `@Roles(UserRole.ADMIN, UserRole.USER)`；
 *  - 严禁与 `@WriteGuard` 共用；
 *  - 全为静态路由（无参数路由阴影冲突），且所有检查接口均为零副作用 dry-run。
 */
@ApiTags("Guardrails Egress Firewall")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("guardrails/egress-firewall")
export class EgressFirewallController {
  constructor(private readonly egressFirewallService: EgressFirewallService) {}

  @Get("presets")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "获取内置企业出站白名单与 DLP 外泄防火墙策略基线及规则说明",
    description:
      "返回 strict_zero_egress、enterprise_saas_allowlist、dev_git_and_registry 三组企业策略预设、SSRF/DLP 规则说明与扫描边界上限。",
  })
  @ApiOkResponse({ type: EgressFirewallPresetsResponseDto })
  getPresets(): EgressFirewallPresetsResponseDto {
    return this.egressFirewallService.getPresets();
  }

  @Post("inspect")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "零副作用检查出站请求目标域与载荷外泄风险（SSRF + DLP）",
    description:
      "校验目标 URL 协议、内嵌凭据、云元数据/私网 SSRF 与拒绝优先域名规则，并对请求头、查询串与正文执行 <= 256 KiB 线性 DLP 扫描，输出风险评分、四档决策与脱敏预览（绝不回显明文密钥）。",
  })
  @ApiOkResponse({ type: InspectEgressPayloadResponseDto })
  @ApiBadRequestResponse({ description: "出站检查参数不合法" })
  inspect(
    @Body() dto: InspectEgressPayloadDto,
  ): InspectEgressPayloadResponseDto {
    return this.egressFirewallService.inspect(dto);
  }

  @Post("test-policy")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "批量模拟评估最多 25 条候选出站 URL 对自定义/预设策略的命中结果",
    description:
      "按拒绝优先原则批量评估 allowDomains / denyDomains / allowPrivateNetwork 规则集，标出 deny-overrides-allow 冲突、云元数据无条件拦截与 SSRF 阻断统计。",
  })
  @ApiOkResponse({ type: TestEgressPolicyResponseDto })
  @ApiBadRequestResponse({ description: "批量策略测试参数不合法" })
  testPolicy(@Body() dto: TestEgressPolicyDto): TestEgressPolicyResponseDto {
    return this.egressFirewallService.testPolicy(dto);
  }
}
