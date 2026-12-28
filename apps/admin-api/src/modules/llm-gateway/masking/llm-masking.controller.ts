import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Put,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { Roles } from "../../../common/decorators/roles.decorator";
import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import {
  MaskingPolicyViewDto,
  MaskingPreviewRequestDto,
  MaskingPreviewResponseDto,
  UpdateMaskingPolicyDto,
} from "./llm-masking.dto";
import { LlmMaskingService } from "./llm-masking.service";

/**
 * LLM 网关企业级可逆 PII / 密钥脱敏策略管理面与实时演练沙箱（ADMIN-only）。
 *
 * 路由前缀：`ai/llm-gateway/masking-policy`（挂全局 `/api` 前缀）：
 * - `GET  /api/ai/llm-gateway/masking-policy`         读取当前生效脱敏策略与指纹
 * - `PUT  /api/ai/llm-gateway/masking-policy`         校验并保存脱敏策略（含审计留痕）
 * - `POST /api/ai/llm-gateway/masking-policy/preview` 实时 Try Masking 沙箱（零上游、零落库、零明文日志）
 */
@ApiTags("LLM 网关管理")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("ai/llm-gateway/masking-policy")
export class LlmMaskingController {
  constructor(private readonly masking: LlmMaskingService) {}

  @Get()
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "读取 LLM 网关可逆 PII / 密钥脱敏策略" })
  @ApiOkResponse({
    type: MaskingPolicyViewDto,
    description: "当前生效脱敏策略及规范化 SHA-256 指纹",
  })
  async getPolicy(): Promise<MaskingPolicyViewDto> {
    return this.masking.getPolicy();
  }

  @Put()
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "校验并更新 LLM 网关可逆脱敏策略（写入 system_configs 与审计日志）",
  })
  @ApiOkResponse({
    type: MaskingPolicyViewDto,
    description: "已保存的脱敏策略及新指纹",
  })
  async updatePolicy(
    @Body() dto: UpdateMaskingPolicyDto,
    @CurrentUser() user?: AuthUser,
    @Req() req?: { ip?: string; headers?: Record<string, unknown> },
  ): Promise<MaskingPolicyViewDto> {
    return this.masking.savePolicy(
      {
        enabled: dto.enabled,
        mode: dto.mode,
        categories: dto.categories,
        customGlossary: dto.customGlossary ?? [],
        allowlistPatterns: dto.allowlistPatterns ?? [],
        maxReplacementsPerRequest: dto.maxReplacementsPerRequest,
      },
      {
        userId: user?.id,
        username: user?.username,
        ip: extractClientIp(req),
      },
    );
  }

  @Post("preview")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "实时 Try Masking 演练沙箱（不发上游、不落库、不记录样本文本明文）",
  })
  @ApiOkResponse({
    type: MaskingPreviewResponseDto,
    description: "出站脱敏结果、入站还原结果、类别计数与策略指纹",
  })
  async preview(
    @Body() dto: MaskingPreviewRequestDto,
  ): Promise<MaskingPreviewResponseDto> {
    return this.masking.preview(
      dto.sampleText,
      dto.sampleAssistantReply,
      dto.policyOverride,
    );
  }
}

function extractClientIp(req?: {
  ip?: string;
  headers?: Record<string, unknown>;
}): string | undefined {
  if (!req) return undefined;
  const forwarded = req.headers?.["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim().length > 0) {
    return forwarded.split(",")[0].trim().slice(0, 64);
  }
  if (typeof req.ip === "string" && req.ip.trim().length > 0) {
    return req.ip.trim().slice(0, 64);
  }
  return undefined;
}
