import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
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
import { CatalogSyncService } from "./catalog-sync.service";
import {
  BundledCatalogResponseDto,
  CatalogSyncRequestDto,
  CatalogSyncResponseDto,
  SelfServiceLimitsResponseDto,
  TariffPreviewRequestDto,
  TariffPreviewResponseDto,
} from "./dto/catalog-sync.dto";

/**
 * LLM Gateway Model Capability Catalog Auto-Discovery Sync + Off-Peak Tariff
 * Calculator + Self-Service Limits controller.
 *
 * Route prefix: `admin/llm-gateway/catalog` (mounted under global `/api`):
 * - `GET  /api/admin/llm-gateway/catalog/bundled`        Bundled catalog & off-peak templates
 * - `POST /api/admin/llm-gateway/catalog/sync`           Auto-discovery capability sync (ADMIN)
 * - `POST /api/admin/llm-gateway/catalog/tariff-preview` Exact base vs off-peak micro-USD cost preview
 * - `GET  /api/admin/llm-gateway/catalog/my-limits`      Authenticated caller's self-service key limits
 */
@ApiTags("LLM 网关目录同步与分时费率")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("admin/llm-gateway/catalog")
export class CatalogSyncController {
  constructor(private readonly catalogSync: CatalogSyncService) {}

  @Get("bundled")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "读取离线内置模型能力目录、分时费率模板与当前生效时段",
  })
  @ApiOkResponse({
    type: BundledCatalogResponseDto,
    description: "内置模型能力目录与分时折扣模板列表",
  })
  getBundledCatalog(): BundledCatalogResponseDto {
    return this.catalogSync.getBundledCatalog();
  }

  @Post("sync")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "比对已配置模型与内置能力目录并执行预览或落库同步（严格保护 lockedByAdmin 条目）",
  })
  @ApiOkResponse({
    type: CatalogSyncResponseDto,
    description:
      "差异预览或同步结果（含 added / updated / skippedLocked / unmatchedModels）",
  })
  async syncCatalog(
    @Body() dto: CatalogSyncRequestDto,
    @CurrentUser() user?: AuthUser,
    @Req() req?: { ip?: string; headers?: Record<string, unknown> },
  ): Promise<CatalogSyncResponseDto> {
    return this.catalogSync.syncCatalog(dto ?? {}, {
      userId: user?.id,
      username: user?.username,
      ip: extractClientIp(req),
    });
  }

  @Post("tariff-preview")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "计算指定模型与用量在基准与分时错峰窗口下的精确微美元费用预览",
  })
  @ApiOkResponse({
    type: TariffPreviewResponseDto,
    description: "基准与错峰折扣微美元费用明细",
  })
  async previewTariff(
    @Body() dto: TariffPreviewRequestDto,
  ): Promise<TariffPreviewResponseDto> {
    return this.catalogSync.previewTariff(dto);
  }

  @Get("my-limits")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "自助查询当前登录用户本人 API Key 的网关速率、并发与预算限额",
  })
  @ApiOkResponse({
    type: SelfServiceLimitsResponseDto,
    description: "当前用户有效 API Key 网关限额与窗口消费概览",
  })
  async getMyLimits(
    @CurrentUser() user: AuthUser,
  ): Promise<SelfServiceLimitsResponseDto> {
    return this.catalogSync.getMyLimits(user.id);
  }
}

function extractClientIp(req?: {
  ip?: string;
  headers?: Record<string, unknown>;
}): string | undefined {
  return req?.ip?.trim() || undefined;
}
