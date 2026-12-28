import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Logger,
  Param,
  Patch,
  Post,
  Query,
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
import { PersonalAutomationsService } from "./personal-automations.service";
import { PersonalAutomationScheduleService } from "./personal-automation-schedule.service";
import { CreatePersonalAutomationDto } from "./dto/create-personal-automation.dto";
import { UpdatePersonalAutomationDto } from "./dto/update-personal-automation.dto";
import { TogglePersonalAutomationDto } from "./dto/toggle-personal-automation.dto";
import { ListPersonalAutomationRunsQueryDto } from "./dto/list-personal-automation-runs-query.dto";
import {
  PersonalAutomationListDto,
  PersonalAutomationRunListDto,
  PersonalAutomationRunViewDto,
  PersonalAutomationViewDto,
  RotatePersonalAutomationWebhookTokenResultDto,
} from "./dto/personal-automation-view.dto";
import { PersonalAutomationRecipeListDto } from "./dto/personal-automation-recipe.dto";
import { listPersonalAutomationRecipes } from "./personal-automation-recipes.catalog";

/**
 * 个人自动化规则（W7-10）——`/personal-automations`。
 *
 * 全部端点只认 JWT 当前用户：规则与运行记录按 `ownerUserId = String(user.id)`
 * 隔离，非本人访问他人规则 / 运行记录一律 404（不泄露存在性）。
 * 规则写路径成功后 best-effort 即时收敛 cron 计划（失败不影响端点成功语义），
 * 计划读面与手动运行在 `personal-automation-schedules` 控制器。
 */
@ApiTags("Personal Automations")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("personal-automations")
export class PersonalAutomationsController {
  private readonly logger = new Logger(PersonalAutomationsController.name);

  constructor(
    private readonly automations: PersonalAutomationsService,
    private readonly schedules: PersonalAutomationScheduleService,
  ) {}

  @Get()
  @ApiOperation({
    summary: "列出当前用户的个人自动化规则（创建时间倒序）",
    description: "只返回当前 JWT 用户的规则，不接受调用方传入的用户标识。",
  })
  @ApiOkResponse({ type: PersonalAutomationListDto })
  list(@CurrentUser() user: AuthUser): Promise<PersonalAutomationListDto> {
    return this.automations.list(user);
  }

  @Post()
  @WriteGuard("personal-automations", { scope: "authenticated" })
  @ApiOperation({
    summary: "创建个人自动化规则",
    description:
      "校验触发类型 / 动作类型白名单与配置；schedule 要求 5/6 段 cron；每用户最多 50 条。",
  })
  @ApiCreatedResponse({ type: PersonalAutomationViewDto })
  async create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreatePersonalAutomationDto,
  ): Promise<PersonalAutomationViewDto> {
    const view = await this.automations.create(user, dto);
    await this.syncScheduleQuietly(view.id);
    return view;
  }

  // 静态段 `runs` / `recipes` 必须声明在 `:id` 之前，避免被动态段吞掉。
  @Get("recipes")
  @ApiOperation({
    summary: "内置精选个人自动化模板（6 条）",
    description:
      "返回可直接预填触发器 + 动作的精选模板目录（数字员工 / 入站 Webhook / 定时 / 任务），不落库、不按用户隔离。",
  })
  @ApiOkResponse({ type: PersonalAutomationRecipeListDto })
  listRecipes(): PersonalAutomationRecipeListDto {
    return { items: listPersonalAutomationRecipes() };
  }

  @Get("runs")
  @ApiOperation({
    summary: "当前用户全部规则的运行记录（分页，时间倒序）",
    description: "可按 status（ok / failed / skipped）过滤。",
  })
  @ApiOkResponse({ type: PersonalAutomationRunListDto })
  listAllRuns(
    @CurrentUser() user: AuthUser,
    @Query() query: ListPersonalAutomationRunsQueryDto,
  ): Promise<PersonalAutomationRunListDto> {
    return this.automations.listRuns(user, query);
  }

  @Get(":id/runs")
  @ApiOperation({
    summary: "某条本人规则的运行记录（分页，时间倒序）",
    description: "仅规则所有者可读；非本人或不存在一律 404。",
  })
  @ApiOkResponse({ type: PersonalAutomationRunListDto })
  listRuns(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: ListPersonalAutomationRunsQueryDto,
  ): Promise<PersonalAutomationRunListDto> {
    return this.automations.listRunsForAutomation(user, id, query);
  }

  @Get(":id")
  @ApiOperation({ summary: "读取个人自动化规则详情（仅本人）" })
  @ApiOkResponse({ type: PersonalAutomationViewDto })
  get(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<PersonalAutomationViewDto> {
    return this.automations.get(user, id);
  }

  @Patch(":id")
  @WriteGuard("personal-automations", { scope: "authenticated" })
  @ApiOperation({
    summary: "更新个人自动化规则（仅本人）",
    description: "字段缺省保留旧值；生效触发类型 / 动作类型与配置重新校验。",
  })
  @ApiOkResponse({ type: PersonalAutomationViewDto })
  async update(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdatePersonalAutomationDto,
  ): Promise<PersonalAutomationViewDto> {
    const view = await this.automations.update(user, id, dto);
    await this.syncScheduleQuietly(view.id);
    return view;
  }

  @Post(":id/toggle")
  @WriteGuard("personal-automations", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "启用 / 停用个人自动化规则（仅本人）",
    description: "条件写：并发状态变更未命中时返回 409 INVALID_STATE。",
  })
  @ApiOkResponse({ type: PersonalAutomationViewDto })
  async toggle(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: TogglePersonalAutomationDto,
  ): Promise<PersonalAutomationViewDto> {
    const view = await this.automations.toggle(user, id, dto);
    await this.syncScheduleQuietly(view.id);
    return view;
  }

  @Delete(":id")
  @WriteGuard("personal-automations", { scope: "authenticated" })
  @HttpCode(204)
  @ApiOperation({
    summary: "删除个人自动化规则及其运行记录（仅本人）",
  })
  @ApiNoContentResponse({ description: "已删除" })
  async remove(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<void> {
    await this.automations.remove(user, id);
    await this.syncScheduleQuietly(id);
  }

  @Post(":id/run")
  @WriteGuard("personal-automations", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "手动执行一次个人自动化规则（仅本人）",
    description:
      "record 记录 ok 运行；notify 经站内通知服务写入，注入缺失或失败时记录 failed 运行但本端点仍返回 run 结果（不抛 500）。",
  })
  @ApiOkResponse({ type: PersonalAutomationRunViewDto })
  run(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<PersonalAutomationRunViewDto> {
    return this.automations.run(user, id);
  }

  @Post(":id/webhook-token/rotate")
  @WriteGuard("personal-automations", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "生成 / 轮换入站 Webhook 令牌（仅本人）",
    description:
      "生成 32 字节随机令牌，明文仅在本次响应返回一次；库内只存 sha256 哈希与前缀，旧令牌立即失效。",
  })
  @ApiOkResponse({ type: RotatePersonalAutomationWebhookTokenResultDto })
  rotateWebhookToken(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<RotatePersonalAutomationWebhookTokenResultDto> {
    return this.automations.rotateWebhookToken(user, id);
  }

  /**
   * 规则写成功后的计划即时收敛：失败只 warn，不影响端点已成功的结果。
   *
   * 非法 cron 在 `syncForAutomation` 内抛稳定错误码；此处吞掉后下一拍 cron 仍会
   * 按同一校验跳过该规则，不会产生半成品计划。
   */
  private async syncScheduleQuietly(automationId: string): Promise<void> {
    try {
      await this.schedules.syncByAutomationId(automationId);
    } catch (err: unknown) {
      this.logger.warn(
        `personal automation schedule sync skipped for ${automationId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
