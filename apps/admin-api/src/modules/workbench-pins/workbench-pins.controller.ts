import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { WorkbenchPinsService } from "./workbench-pins.service";
import { CreateWorkbenchPinDto } from "./dto/create-workbench-pin.dto";
import { ReorderWorkbenchPinsDto } from "./dto/reorder-workbench-pins.dto";
import {
  WorkbenchPinListDto,
  WorkbenchPinOrderResultDto,
  WorkbenchPinViewDto,
} from "./dto/workbench-pin-view.dto";

/**
 * 个人工作台置顶快捷入口（W5-6）——`/workbench-pins`。
 *
 * 全部端点只认 JWT 当前用户；pin 按当前用户归属聚合，不接受调用方传入的
 * 用户标识查他人数据。管理员 / 普通用户都可管理自己的 pins，服务层强制按
 * `user.id` 过滤隔离，越权读 / 改 / 删他人 pin 一律 404。
 */
@ApiTags("Workbench Pins")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("workbench-pins")
export class WorkbenchPinsController {
  constructor(private readonly pins: WorkbenchPinsService) {}

  @Get()
  @ApiOperation({
    summary: "查询当前用户的置顶快捷入口（按排序序号升序）",
  })
  @ApiOkResponse({ type: WorkbenchPinListDto })
  list(@CurrentUser() user: AuthUser): Promise<WorkbenchPinListDto> {
    return this.pins.list(user);
  }

  @Post()
  @WriteGuard("workbench-pins", { scope: "authenticated" })
  @ApiOperation({
    summary: "新增置顶快捷入口（任务 / 任务模板 / 站内页面）",
    description:
      "校验目标存在且当前用户可见；重复目标幂等返回已有条目；每用户上限 30 条。",
  })
  @ApiCreatedResponse({ type: WorkbenchPinViewDto })
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateWorkbenchPinDto,
  ): Promise<WorkbenchPinViewDto> {
    return this.pins.create(user, dto);
  }

  @Put("order")
  @WriteGuard("workbench-pins", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "批量重排置顶快捷入口",
    description:
      "按提交 id 顺序落排序序号；提交集合必须与当前置顶集合一致且无重复。",
  })
  @ApiOkResponse({ type: WorkbenchPinOrderResultDto })
  reorder(
    @CurrentUser() user: AuthUser,
    @Body() dto: ReorderWorkbenchPinsDto,
  ): Promise<WorkbenchPinOrderResultDto> {
    return this.pins.reorder(user, dto);
  }

  @Delete(":id")
  @WriteGuard("workbench-pins", { scope: "authenticated" })
  @HttpCode(204)
  @ApiOperation({ summary: "取消置顶快捷入口" })
  @ApiNoContentResponse({ description: "已取消置顶" })
  remove(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<void> {
    return this.pins.remove(user, id);
  }
}
