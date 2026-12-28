import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { EmployeeDigestService } from "./employee-digest.service";
import {
  AccessibleEmployeeListDto,
  CreateSubscriptionDto,
  DigestPageDto,
  DigestViewDto,
  GenerateDigestDto,
  ListDigestsQueryDto,
  SubscriptionListDto,
  SubscriptionViewDto,
  UpdateSubscriptionDto,
} from "./dto/digest.dto";

/**
 * 员工周期汇总（R40-W2）——`/employee-digests`。
 *
 * 类级 `JwtAuthGuard`；ADMIN 全量，普通 USER 仅能查看 / 生成名下持有有效
 * EmployeeGrant 员工的汇总；订阅计划仅创建者本人管理（ADMIN 全部）。归属 /
 * 授权校验全部在 service 内收口，`@WriteGuard(scope='authenticated')` 只是声明。
 * 静态路由（`accessible-employees` / `subscriptions/list` / `generate`）
 * 声明在 `:id` 之前，避免被参数路由吞掉。
 */
@ApiTags("Employee Digests")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("employee-digests")
export class EmployeeDigestController {
  constructor(private readonly svc: EmployeeDigestService) {}

  @Get("accessible-employees")
  @ApiOperation({ summary: "当前用户可访问的员工（汇总 / 订阅选择器用）" })
  @ApiOkResponse({ type: AccessibleEmployeeListDto })
  async accessibleEmployees(
    @CurrentUser() user: AuthUser,
  ): Promise<AccessibleEmployeeListDto> {
    return this.svc.listAccessibleEmployees(user);
  }

  @Get("subscriptions/list")
  @ApiOperation({ summary: "订阅计划列表（USER 仅自己创建的）" })
  @ApiOkResponse({ type: SubscriptionListDto })
  async listSubscriptions(
    @CurrentUser() user: AuthUser,
  ): Promise<SubscriptionListDto> {
    return this.svc.listSubscriptions(user);
  }

  @Get()
  @ApiOperation({ summary: "周期汇总分页列表（按员工 / 周期类型过滤）" })
  @ApiOkResponse({ type: DigestPageDto })
  async list(
    @Query() query: ListDigestsQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<DigestPageDto> {
    return this.svc.listDigests(user, query);
  }

  @Post("generate")
  @WriteGuard("employee-digest-generate", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({ summary: "手动立即生成一条日报 / 周报（同周期幂等更新）" })
  @ApiOkResponse({ type: DigestViewDto })
  async generate(
    @Body() dto: GenerateDigestDto,
    @CurrentUser() user: AuthUser,
  ): Promise<DigestViewDto> {
    return this.svc.generate(user, dto);
  }

  @Get(":id")
  @ApiOperation({ summary: "汇总详情（不可见 / 不存在统一 404）" })
  @ApiOkResponse({ type: DigestViewDto })
  @ApiNotFoundResponse({ description: "EMPLOYEE_DIGEST_NOT_FOUND" })
  async detail(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<DigestViewDto> {
    return this.svc.getDigest(user, id);
  }

  @Post("subscriptions")
  @WriteGuard("employee-digest-subscription", { scope: "authenticated" })
  @ApiOperation({ summary: "新建汇总订阅计划" })
  @ApiOkResponse({ type: SubscriptionViewDto })
  async createSubscription(
    @Body() dto: CreateSubscriptionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SubscriptionViewDto> {
    return this.svc.createSubscription(user, dto);
  }

  @Patch("subscriptions/:id")
  @WriteGuard("employee-digest-subscription", { scope: "authenticated" })
  @ApiOperation({
    summary: "更新订阅计划（启停 / 推送时间 / 周几 / 通知开关）",
  })
  @ApiOkResponse({ type: SubscriptionViewDto })
  async updateSubscription(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateSubscriptionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SubscriptionViewDto> {
    return this.svc.updateSubscription(user, id, dto);
  }

  @Delete("subscriptions/:id")
  @WriteGuard("employee-digest-subscription", { scope: "authenticated" })
  @HttpCode(204)
  @ApiOperation({ summary: "删除订阅计划（创建者本人或 ADMIN）" })
  @ApiNoContentResponse({ description: "删除成功" })
  async removeSubscription(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<void> {
    await this.svc.removeSubscription(user, id);
  }
}
