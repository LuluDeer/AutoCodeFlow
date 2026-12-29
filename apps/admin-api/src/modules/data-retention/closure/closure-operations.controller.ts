import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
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
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import { ClosureOperationService } from "./closure-operation.service";
import { AdvanceClosureDto } from "./dto/advance-closure.dto";
import { ClosureOperationViewDto } from "./dto/closure-view.dto";
import { StartClosureDto } from "./dto/start-closure.dto";

/**
 * Wave 60 / R16 净室借鉴：受控数据导出/销毁（closure）操作端点（仅 ADMIN）。
 *
 * 路由挂在既有 `retention` 控制器前缀下（`/api/retention/closures`），与
 * `/api/retention/holds` / `/api/retention/sweep` 同一命名空间。
 */
@ApiTags("Data Retention")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("retention/closures")
export class ClosureOperationsController {
  constructor(private readonly closures: ClosureOperationService) {}

  @Post()
  @ApiOperation({
    summary:
      "启动一次受控数据导出/销毁操作（仅 ADMIN，按 idempotencyKey 幂等）",
    description:
      "subjectType 支持 user（数字 id）/ employee（uuid）/ task（uuid）；同一 idempotencyKey + 相同内容返回同一操作，异内容 400；同主体已有进行中的 delete 操作 409。",
  })
  @ApiCreatedResponse({ type: ClosureOperationViewDto })
  @ApiForbiddenResponse({ description: "DATA_RETENTION_FORBIDDEN" })
  start(
    @CurrentUser() user: AuthUser,
    @Body() dto: StartClosureDto,
  ): Promise<ClosureOperationViewDto> {
    return this.closures.start(user, dto);
  }

  @Get(":id")
  @ApiOperation({
    summary: "读取受控数据导出/销毁操作状态（仅 ADMIN）",
    description: "返回步骤链、下一步、检查点、首份备份引用与完成摘要。",
  })
  @ApiOkResponse({ type: ClosureOperationViewDto })
  @ApiNotFoundResponse({ description: "DATA_RETENTION_NOT_FOUND" })
  @ApiForbiddenResponse({ description: "DATA_RETENTION_FORBIDDEN" })
  get(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<ClosureOperationViewDto> {
    return this.closures.get(user, id);
  }

  @Post(":id/advance")
  @HttpCode(200)
  @ApiOperation({
    summary: "幂等推进一步受控导出/销毁检查点（仅 ADMIN）",
    description:
      "只在下一个尚未完成的步骤上执行（backup → purge → verify → finalize；export 为 backup → collect → finalize）；已完成则原样返回。步骤失败会把该步标未完成，再次调用沿原操作重试。",
  })
  @ApiOkResponse({ type: ClosureOperationViewDto })
  @ApiNotFoundResponse({ description: "DATA_RETENTION_NOT_FOUND" })
  @ApiConflictResponse({ description: "DATA_RETENTION_INVALID_STATE" })
  @ApiForbiddenResponse({ description: "DATA_RETENTION_FORBIDDEN" })
  advance(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: AdvanceClosureDto,
  ): Promise<ClosureOperationViewDto> {
    return this.closures.advance(user, id, dto ?? {});
  }
}
