import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Put,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { UserRole } from "../users/entities/user.entity";
import { AiFallbackService } from "./ai-fallback.service";
import {
  AiFallbackAdminViewDto,
  SaveAiFallbackDto,
} from "./dto/ai-fallback.dto";

/**
 * R40-S12：用途级 Provider 备选链 / 冷却状态管理。
 *
 * 与 `PUT /ai/routes` 同姿态：读面回显备选拓扑，写面能改出站目标（失败时的备选
 * 端点）——两者都 ADMIN-only，方法级 `@Roles(ADMIN)`，全局 RolesGuard 读取。
 */
@ApiTags("AI Config")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("ai/fallbacks")
export class AiFallbackController {
  constructor(private readonly fallbackService: AiFallbackService) {}

  @Get()
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "获取各用途备选链 + 各 provider 当前冷却状态" })
  @ApiOkResponse({ type: AiFallbackAdminViewDto })
  async list(): Promise<AiFallbackAdminViewDto> {
    return this.fallbackService.listAdminView();
  }

  @Put()
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "保存某用途的有序备选 provider 链（空数组 = 清空）",
  })
  @ApiOkResponse({ type: AiFallbackAdminViewDto })
  async save(@Body() dto: SaveAiFallbackDto): Promise<AiFallbackAdminViewDto> {
    await this.fallbackService.saveFallbacks(dto.purpose, dto.fallbacks);
    return this.fallbackService.listAdminView();
  }
}
