import { Body, Controller, Get, Post, Query, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { AppError } from "../../common/errors/app-error";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import {
  isApiKeyUser,
  type AuthUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import {
  CreateEmployeeDeliveryReplyDto,
  CreateEmployeeDeliveryReplyResponseDto,
  EmployeeDeliveryReplyListDto,
  ListEmployeeDeliveryRepliesQueryDto,
} from "./dto/employee-delivery.dto";
import { EmployeeDeliveryService } from "./employee-delivery.service";

/**
 * Wave 63 · 交付回推控制器（`/api/employee-deliveries`）。
 *
 *  - 类级 `@UseGuards(JwtAuthGuard)` + `@Roles(ADMIN, USER)`（与群聊/圆桌同款）；
 *  - 静态路由（GET /、POST /）声明在参数路由之前；
 *  - API Key 机器主体不开放（人工回推需真人身份，服务层可见性按登录用户判定）。
 */
@ApiTags("Employee Delivery")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("employee-deliveries")
export class EmployeeDeliveryController {
  constructor(private readonly deliveries: EmployeeDeliveryService) {}

  @Get()
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "List delivery replies visible to the caller",
    description:
      "Filters: delegationId / sourceKind / sourceRef / limit (<=50). ADMIN sees all; other users only see replies of delegations they proposed or hold an active grant on.",
  })
  @ApiOkResponse({ type: EmployeeDeliveryReplyListDto })
  list(
    @Query() query: ListEmployeeDeliveryRepliesQueryDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<EmployeeDeliveryReplyListDto> {
    return this.deliveries.list(this.requireHuman(user), query);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "Push a completed delegation's delivery card back to its source conversation",
    description:
      "The delegation must be visible and completed. Idempotent per (delegationId, sourceKind, sourceRef): a duplicate returns duplicated=true and does not insert another group message.",
  })
  @ApiCreatedResponse({ type: CreateEmployeeDeliveryReplyResponseDto })
  @ApiBadRequestResponse({
    description: "Invalid sourceRef for the given sourceKind",
  })
  @ApiNotFoundResponse({ description: "Delegation not found or not visible" })
  @ApiConflictResponse({ description: "Delegation is not completed yet" })
  create(
    @Body() dto: CreateEmployeeDeliveryReplyDto,
    @CurrentUser() user?: RequestUser,
  ): Promise<CreateEmployeeDeliveryReplyResponseDto> {
    return this.deliveries.create(this.requireHuman(user), dto);
  }

  private requireHuman(user: RequestUser | undefined): AuthUser {
    if (!user) {
      throw new AppError("STATUS_UNAUTHORIZED", {
        detail: "Authenticated user is required",
      });
    }
    if (isApiKeyUser(user)) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "API keys cannot use employee delivery replies",
      });
    }
    return user;
  }
}
