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
import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { CognitiveProfilesService } from "./cognitive-profiles.service";
import {
  CognitiveProfilesViewResponseDto,
  ResolveCognitiveSlotDto,
  ResolvedCognitiveSlotResponseDto,
  UpdateCognitiveProfilesDto,
} from "./dto/cognitive-profiles.dto";

/**
 * 认知角色多模型画像与辅助任务路由管理面（ADMIN-only）。
 *
 * 路由前缀：`ai/cognitive-profiles`（挂全局 `/api` 前缀）：
 * - `GET  /api/ai/cognitive-profiles`         读取当前生效配置、9 槽位说明、安全默认基线与网关别名只读视图
 * - `PUT  /api/ai/cognitive-profiles`         校验并保存组织级槽位映射（含 auto_review 防降级护栏与审计日志）
 * - `POST /api/ai/cognitive-profiles/resolve` Dry-run 槽位解析预览（零落库、零上游调用）
 */
@ApiTags("AI Cognitive Profiles")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("ai/cognitive-profiles")
export class CognitiveProfilesController {
  constructor(private readonly profiles: CognitiveProfilesService) {}

  @Get()
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "读取认知角色与辅助任务模型配置、槽位说明及安全默认基线",
  })
  @ApiOkResponse({
    type: CognitiveProfilesViewResponseDto,
    description:
      "当前配置、SHA-256 指纹、槽位元数据、安全底线默认值与已配置别名视图",
  })
  async getProfiles(): Promise<CognitiveProfilesViewResponseDto> {
    return this.profiles.getAdminView();
  }

  @Put()
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "校验并保存认知角色与辅助任务模型配置（落 system_configs 并写审计日志）",
  })
  @ApiOkResponse({
    type: CognitiveProfilesViewResponseDto,
    description: "保存后的完整配置视图与最新指纹",
  })
  async updateProfiles(
    @Body() dto: UpdateCognitiveProfilesDto,
    @CurrentUser() user?: AuthUser,
    @Req() req?: { ip?: string; headers?: Record<string, unknown> },
  ): Promise<CognitiveProfilesViewResponseDto> {
    return this.profiles.saveConfig(
      {
        defaultAuxiliary: dto.defaultAuxiliary,
        slots: dto.slots,
        resetToDefaults: dto.resetToDefaults,
      },
      {
        userId: user?.id,
        username: user?.username,
        ip: extractClientIp(req),
      },
    );
  }

  @Post("resolve")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Dry-run 演练解析指定槽位的生效路由目标（支持员工覆盖与安全底线验证，不落库）",
  })
  @ApiOkResponse({
    type: ResolvedCognitiveSlotResponseDto,
    description: "生效来源、最终 provider/model、安全底线状态及回落说明",
  })
  async resolveSlot(
    @Body() dto: ResolveCognitiveSlotDto,
  ): Promise<ResolvedCognitiveSlotResponseDto> {
    return this.profiles.resolveSlot(dto.slot, {
      primaryModelRef: dto.primaryModelRef,
      employeeProfileOverrides: dto.employeeProfileOverrides,
      defaultAuxiliaryOverride: dto.defaultAuxiliaryOverride,
    });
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
