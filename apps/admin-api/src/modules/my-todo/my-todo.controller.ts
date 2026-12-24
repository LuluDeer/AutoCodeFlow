import { Body, Controller, Get, Post, Query, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from "@nestjs/swagger";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { ListMyTodoQueryDto } from "./dto/list-my-todo.dto";
import { RunCredentialRemindersDto } from "./dto/run-reminders.dto";
import {
  CredentialReminderScanResultDto,
  MyTodoListResultDto,
} from "./dto/my-todo-response.dto";
import { DEFAULT_LIMIT } from "./my-todo.constants";
import { MyTodoService } from "./my-todo.service";

/**
 * 「我的待办」聚合中心（W4-2）——`/me/todo`。
 *
 * 全部端点只认 JWT 当前用户；待办数据按当前用户归属聚合，不接受调用方传入的
 * 用户标识查他人数据。手动触发凭据临期扫描收口为 ADMIN。
 */
@ApiTags("My Todo")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("me/todo")
export class MyTodoController {
  constructor(private readonly service: MyTodoService) {}

  @Get()
  @ApiOperation({
    summary:
      "聚合当前用户各类待办（审批 / 委派 / 任务 / 临期凭据 / 订阅死信 / 移交确认）",
  })
  @ApiQuery({
    name: "kind",
    required: false,
    type: String,
    description: "按分类过滤；逗号分隔或重复传参",
  })
  @ApiQuery({
    name: "limit",
    required: false,
    type: Number,
    description: "返回条数，缺省 50，上限 100",
  })
  @ApiQuery({
    name: "offset",
    required: false,
    type: Number,
    description: "直接偏移条数（与 page 二选一）",
  })
  @ApiQuery({
    name: "page",
    required: false,
    type: Number,
    description: "页号，从 1 起（与 offset 二选一）",
  })
  @ApiOkResponse({ type: MyTodoListResultDto, description: "待办聚合列表" })
  listTodo(@CurrentUser() user: AuthUser, @Query() query: ListMyTodoQueryDto) {
    const kinds = MyTodoService.parseKinds(query.kind);
    const limit = query.limit ?? DEFAULT_LIMIT;
    const offset = query.offset ?? (query.page ? (query.page - 1) * limit : 0);
    return this.service.listTodo(user, { kinds, limit, offset });
  }

  @Post("credential-reminders/run")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "手动触发凭据临期提醒扫描（仅 ADMIN，供排障 / 验收）",
  })
  @ApiOkResponse({
    type: CredentialReminderScanResultDto,
    description: "扫描结果：命中 / 已提醒 / 去重跳过条数",
  })
  runCredentialReminders(@Body() body: RunCredentialRemindersDto) {
    return this.service.runCredentialReminderScan(new Date(), {
      dryRun: body?.dryRun === true,
    });
  }
}
