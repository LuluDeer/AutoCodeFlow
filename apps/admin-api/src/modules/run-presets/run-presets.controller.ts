import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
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
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import {
  RunPresetsService,
  type RunPresetRunResult,
  type RunPresetView,
} from "./run-presets.service";
import {
  AdhocRunDto,
  CreateRunPresetDto,
  ListRunPresetsQueryDto,
  RunPresetRunDto,
  UpdateRunPresetDto,
} from "./dto/run-preset.dto";
import {
  RunPresetListResponseDto,
  RunPresetResponseDto,
  RunPresetRunResponseDto,
  RunPresetSchemaTemplateResponseDto,
} from "./dto/run-preset-response.dto";

/**
 * W4-3：SOP / 任务模板参数化表单与团队共享运行预设 —— `/api/run-presets`。
 *
 * ## 鉴权口径
 * 全部端点走全局 `JwtAuthGuard`（登录用户）；读面 team 预设全员可见、private 仅属主；
 * 写面改 / 删仅属主或 ADMIN；触发执行对可见预设开放，真实工单 / 任务由既有
 * SOP 指派 / 模板实例化公开服务落库。
 */
@ApiTags("Run Presets")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("run-presets")
export class RunPresetsController {
  constructor(private readonly svc: RunPresetsService) {}

  @Get("schema-template")
  @ApiOperation({
    summary: "按目标扫描占位符生成初始参数模式（一键带出表单）",
  })
  @ApiOkResponse({
    type: RunPresetSchemaTemplateResponseDto,
    description: "初始参数模式与目标名称",
  })
  async schemaTemplate(
    @Query("targetKind") targetKind: "sop" | "task_template",
    @Query("targetId") targetId: string,
  ): Promise<{
    targetKind: string;
    targetId: string;
    targetName: string;
    paramsSchema: unknown[];
  }> {
    return this.svc.schemaTemplate(targetKind, targetId);
  }

  @Get()
  @ApiOperation({
    summary: "列出当前用户可见的运行预设（团队共享 + 本人私有）",
  })
  @ApiOkResponse({
    type: RunPresetListResponseDto,
    description: "预设分页列表",
  })
  async list(
    @Query() query: ListRunPresetsQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<{
    items: RunPresetView[];
    total: number;
    page: number;
    pageSize: number;
  }> {
    return this.svc.list(user, query);
  }

  @Post()
  @WriteGuard("run-preset", { scope: "authenticated" })
  @ApiOperation({ summary: "保存运行预设（私有或团队共享）" })
  @ApiCreatedResponse({
    type: RunPresetResponseDto,
    description: "已保存的预设",
  })
  async create(
    @Body() dto: CreateRunPresetDto,
    @CurrentUser() user: AuthUser,
  ): Promise<RunPresetView> {
    return this.svc.create(user, dto);
  }

  @Get(":id")
  @ApiOperation({ summary: "读取预设详情" })
  @ApiOkResponse({ type: RunPresetResponseDto, description: "预设详情" })
  @ApiNotFoundResponse({
    description: "RUN_PRESET_NOT_FOUND（不存在 / 不可见，同形）",
  })
  async detail(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<RunPresetView> {
    return this.svc.detail(user, id);
  }

  @Patch(":id")
  @WriteGuard("run-preset", { scope: "ownership" })
  @ApiOperation({ summary: "更新预设（仅属主或管理员）" })
  @ApiOkResponse({ type: RunPresetResponseDto, description: "更新后的预设" })
  async update(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateRunPresetDto,
    @CurrentUser() user: AuthUser,
  ): Promise<RunPresetView> {
    return this.svc.update(user, id, dto);
  }

  @Delete(":id")
  @WriteGuard("run-preset", { scope: "ownership" })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "删除预设（仅属主或管理员）" })
  @ApiNoContentResponse({ description: "预设已删除" })
  async remove(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<void> {
    await this.svc.remove(user, id);
  }

  @Post("run")
  @WriteGuard("run-preset", { scope: "authenticated" })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: "用临时参数模式一次性触发（不落库预设）" })
  @ApiCreatedResponse({
    type: RunPresetRunResponseDto,
    description: "真实工单 / 任务标识",
  })
  async runAdhoc(
    @Body() dto: AdhocRunDto,
    @CurrentUser() user: AuthUser,
  ): Promise<RunPresetRunResult> {
    return this.svc.runAdhoc(user, dto);
  }

  @Post(":id/run")
  @WriteGuard("run-preset", { scope: "authenticated" })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: "用已保存预设触发一次真实工单 / 任务" })
  @ApiCreatedResponse({
    type: RunPresetRunResponseDto,
    description: "真实工单 / 任务标识",
  })
  async runById(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: RunPresetRunDto,
    @CurrentUser() user: AuthUser,
  ): Promise<RunPresetRunResult> {
    return this.svc.runById(user, id, dto);
  }
}
