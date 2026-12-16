import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import { BusinessObjectService } from "./business-object.service";
import {
  BusinessObjectListDto,
  BusinessObjectListQueryDto,
  BusinessObjectResponseDto,
  CreateBusinessObjectDto,
  UpdateBusinessObjectDto,
} from "./dto/business-object.dto";

/**
 * P2-A · 业务对象 API（任务书 §3.1，ADMIN-only）。
 *
 * P2 不开放业务用户写面：读/写都只给 ADMIN；对象级 ACL 消费放到 P3。
 * 写面用类级 `@Roles(ADMIN)` 收口，不叠加 `@WriteGuard`——仓库
 * `route-authz-matrix` / `write-guard-coverage` 明确禁止两者共存。
 */
@ApiTags("BusinessObject")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller()
export class BusinessObjectController {
  constructor(private readonly objects: BusinessObjectService) {}

  @Post("business-objects")
  @ApiOperation({ summary: "创建业务对象（objectType + externalRef 唯一）" })
  @ApiCreatedResponse({ type: BusinessObjectResponseDto })
  @ApiConflictResponse({
    description: "BUSINESS_OBJECT_ALREADY_EXISTS：同类型 externalRef 已存在",
  })
  create(
    @Body() dto: CreateBusinessObjectDto,
  ): Promise<BusinessObjectResponseDto> {
    return this.objects.create(dto);
  }

  @Get("business-objects")
  @ApiOperation({
    summary: "业务对象列表（objectType / externalRef / ownerUserId，分页）",
  })
  @ApiOkResponse({ type: BusinessObjectListDto })
  list(
    @Query() query: BusinessObjectListQueryDto,
  ): Promise<BusinessObjectListDto> {
    return this.objects.list(query);
  }

  @Get("business-objects/:id")
  @ApiOperation({ summary: "业务对象详情" })
  @ApiOkResponse({ type: BusinessObjectResponseDto })
  @ApiNotFoundResponse({ description: "BUSINESS_OBJECT_NOT_FOUND" })
  get(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<BusinessObjectResponseDto> {
    return this.objects.get(id);
  }

  @Patch("business-objects/:id")
  @ApiOperation({
    summary: "乐观锁更新业务对象（expectedVersion 必填，成功 version+1）",
  })
  @ApiOkResponse({ type: BusinessObjectResponseDto })
  @ApiNotFoundResponse({ description: "BUSINESS_OBJECT_NOT_FOUND" })
  @ApiConflictResponse({
    description:
      "BUSINESS_OBJECT_VERSION_CONFLICT：条件更新 0 行（params.currentVersion）",
  })
  update(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateBusinessObjectDto,
  ): Promise<BusinessObjectResponseDto> {
    return this.objects.update(id, dto);
  }
}
