import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import type { CapabilityViewer } from "../capability-visibility";
import {
  CapabilityCodeSafetyScanResponseDto,
  CapabilitySurfaceDiffResponseDto,
  CapabilitySurfaceInspectResponseDto,
  DiffCapabilitySurfaceDto,
  ScanCapabilityCodeDto,
} from "./dto/capability-surface.dto";
import { CapabilitySurfaceService } from "./capability-surface.service";

/**
 * Declared Capability Permission Surface, Upgrade Widening Consent Gate &
 * Static Code-Safety Scanner endpoints:
 *
 *  - `POST /api/capabilities/surface/diff`          (ADMIN, USER)
 *  - `POST /api/capabilities/surface/scan`          (ADMIN)
 *  - `GET  /api/capabilities/surface/:key/inspect`  (ADMIN, USER)
 *
 * Static routes are declared before parameterized `:key` routes.
 * Every handler uses explicit `@Roles(...)` (no `@WriteGuard`, no `@Public()`).
 */
@ApiTags("Capabilities")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller("capabilities/surface")
export class CapabilitySurfaceController {
  constructor(private readonly surfaceService: CapabilitySurfaceService) {}

  @Post("diff")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "计算能力升级前后的声明权限面扩权差异，并返回 409 契约就绪的同意闸载荷",
  })
  @ApiOkResponse({ type: CapabilitySurfaceDiffResponseDto })
  @ApiResponse({ status: 400, description: "manifest 形态非法" })
  diff(
    @Body() dto: DiffCapabilitySurfaceDto,
  ): CapabilitySurfaceDiffResponseDto {
    return this.surfaceService.diffManifests({
      previousManifest: dto.previousManifest,
      nextManifest: dto.nextManifest,
      acceptedSurfaceHash: dto.acceptedSurfaceHash,
    });
  }

  @Post("scan")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "对能力源码文件执行线性时间静态代码安全扫描（ADMIN；上限 50 文件 / 512 KiB）",
  })
  @ApiOkResponse({ type: CapabilityCodeSafetyScanResponseDto })
  @ApiResponse({ status: 400, description: "超出文件数或总字节数上限" })
  @ApiResponse({ status: 403, description: "非 ADMIN 无权执行源码安全扫描" })
  scan(
    @Body() dto: ScanCapabilityCodeDto,
  ): CapabilityCodeSafetyScanResponseDto {
    return this.surfaceService.scanCodeSafety(dto.files);
  }

  @Get(":key/inspect")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "读取已注册能力的规范声明权限面及其确定性 SHA-256 指纹",
  })
  @ApiParam({ name: "key", description: "capability key" })
  @ApiOkResponse({ type: CapabilitySurfaceInspectResponseDto })
  @ApiResponse({ status: 404, description: "capability 不存在或不可见" })
  inspect(
    @Param("key") key: string,
    @CurrentUser() user?: RequestUser | null,
  ): Promise<CapabilitySurfaceInspectResponseDto> {
    return this.surfaceService.inspectCapability(key, this.toViewer(user));
  }

  private toViewer(user?: RequestUser | null): CapabilityViewer {
    if (!user) return {};
    if (isApiKeyUser(user)) return { id: user.userId };
    return { id: user.id, username: user.username, role: user.role };
  }
}
