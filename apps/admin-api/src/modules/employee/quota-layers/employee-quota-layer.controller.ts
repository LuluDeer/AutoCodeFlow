import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../users/entities/user.entity";
import {
  EmployeeQuotaLayerDto,
  EmployeeQuotaLayerListDto,
  EmployeeQuotaLayerListQueryDto,
  UpsertEmployeeQuotaLayerDto,
} from "./dto/employee-quota-layer.dto";
import { EmployeeQuotaLayerService } from "./quota-layers.service";

/**
 * Phase 2 三层配额管理面（任务书 §3）。
 *
 * 全部端点 ADMIN-only：类级 `JwtAuthGuard` + `@Roles(UserRole.ADMIN)`，
 * 不挂 `@WriteGuard`（与 employee-lease / employee-budget 同口径）。
 */
@ApiTags("EmployeeQuotaLayers")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("employee-quota-layers")
export class EmployeeQuotaLayerController {
  constructor(private readonly quotaLayers: EmployeeQuotaLayerService) {}

  @Get()
  @ApiOperation({ summary: "配额层列表（scope / scopeId / 分页）" })
  @ApiOkResponse({ type: EmployeeQuotaLayerListDto })
  list(
    @Query() query: EmployeeQuotaLayerListQueryDto,
  ): Promise<EmployeeQuotaLayerListDto> {
    return this.quotaLayers.list(query);
  }

  @Put(":scope/:scopeId")
  @ApiOperation({
    summary: "新建或更新配额层（省略保持 / 空值清除 / 正整数覆盖）",
  })
  @ApiOkResponse({ type: EmployeeQuotaLayerDto })
  upsert(
    @Param("scope") scope: string,
    @Param("scopeId") scopeId: string,
    @Body() dto: UpsertEmployeeQuotaLayerDto,
  ): Promise<EmployeeQuotaLayerDto> {
    return this.quotaLayers.upsert(scope, scopeId, dto);
  }

  @Delete(":scope/:scopeId")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "删除配额层（不存在 404）" })
  @ApiNoContentResponse({ description: "删除成功" })
  async remove(
    @Param("scope") scope: string,
    @Param("scopeId") scopeId: string,
  ): Promise<void> {
    await this.quotaLayers.remove(scope, scopeId);
  }
}
