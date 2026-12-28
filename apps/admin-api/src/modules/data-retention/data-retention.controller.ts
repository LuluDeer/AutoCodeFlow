import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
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

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import { DataRetentionErrors } from "./data-retention.errors";
import { DataRetentionService } from "./data-retention.service";
import { CreateLegalHoldDto } from "./dto/create-legal-hold.dto";
import {
  LegalHoldViewDto,
  RetentionPolicyViewDto,
  RetentionSweepResultDto,
} from "./dto/retention-view.dto";
import { SweepDto } from "./dto/sweep.dto";
import { UpsertRetentionPolicyDto } from "./dto/upsert-retention-policy.dto";
import { DATA_CLASS_PATTERN } from "./dto/upsert-retention-policy.dto";

/** W16-1：可配置数据保留期 + 法律保留 —— `/api/retention`（仅 ADMIN）。 */
@ApiTags("Data Retention")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("retention")
export class DataRetentionController {
  constructor(private readonly retention: DataRetentionService) {}

  @Get("policies")
  @ApiOperation({
    summary: "列出全部数据保留策略（仅 ADMIN）",
    description: "按 dataClass 升序返回策略；未配置的数据类不出现在结果中。",
  })
  @ApiOkResponse({ type: [RetentionPolicyViewDto] })
  @ApiForbiddenResponse({ description: "DATA_RETENTION_FORBIDDEN" })
  listPolicies(): Promise<RetentionPolicyViewDto[]> {
    return this.retention.listPolicies();
  }

  @Put("policies/:dataClass")
  @ApiOperation({
    summary: "新建或更新指定数据类的保留策略（仅 ADMIN）",
    description:
      "dataClass 须属于受管集合（audit_logs / execution_log_lines / llm_gateway_call_logs / task_executions）；retentionDays 须为正整数。",
  })
  @ApiOkResponse({ type: RetentionPolicyViewDto })
  @ApiForbiddenResponse({ description: "DATA_RETENTION_FORBIDDEN" })
  upsertPolicy(
    @CurrentUser() user: AuthUser,
    @Param("dataClass") dataClass: string,
    @Body() dto: UpsertRetentionPolicyDto,
  ): Promise<RetentionPolicyViewDto> {
    if (!DATA_CLASS_PATTERN.test(dataClass)) {
      DataRetentionErrors.invalidPolicy(`invalid dataClass: ${dataClass}`);
    }
    return this.retention.upsertPolicy(user, dataClass, dto);
  }

  @Get("holds")
  @ApiOperation({
    summary: "列出全部法律保留单（仅 ADMIN）",
    description: "active 优先、创建时间倒序；已解除的历史单保留留痕。",
  })
  @ApiOkResponse({ type: [LegalHoldViewDto] })
  @ApiForbiddenResponse({ description: "DATA_RETENTION_FORBIDDEN" })
  listHolds(): Promise<LegalHoldViewDto[]> {
    return this.retention.listHolds();
  }

  @Post("holds")
  @ApiCreatedResponse({ type: LegalHoldViewDto })
  @ApiOperation({
    summary: "新建法律保留单（仅 ADMIN）",
    description:
      "subjectType 支持 data_class | user | task | employee；生效后 sweep 绝不删除受保护数据。",
  })
  @ApiForbiddenResponse({ description: "DATA_RETENTION_FORBIDDEN" })
  createHold(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateLegalHoldDto,
  ): Promise<LegalHoldViewDto> {
    return this.retention.createHold(user, dto);
  }

  @Post("holds/:id/release")
  @HttpCode(200)
  @ApiOperation({
    summary: "解除法律保留单：active → released（仅 ADMIN）",
    description: "写入 releasedAt；重复解除或已解除的单返回 409。",
  })
  @ApiOkResponse({ type: LegalHoldViewDto })
  @ApiNotFoundResponse({ description: "DATA_RETENTION_NOT_FOUND" })
  @ApiConflictResponse({ description: "DATA_RETENTION_INVALID_STATE" })
  @ApiForbiddenResponse({ description: "DATA_RETENTION_FORBIDDEN" })
  releaseHold(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<LegalHoldViewDto> {
    return this.retention.releaseHold(user, id);
  }

  @Post("sweep")
  @HttpCode(200)
  @ApiOperation({
    summary: "立即按保留策略分批扫描并清理过期数据（仅 ADMIN）",
    description:
      "每类每轮最多 500 行；生效法律保留命中则整类/该行跳过并计数 skippedByHold；dryRun=true 只统计不删除。审计仅记录数据类与计数。",
  })
  @ApiOkResponse({ type: RetentionSweepResultDto })
  @ApiForbiddenResponse({ description: "DATA_RETENTION_FORBIDDEN" })
  sweep(
    @CurrentUser() user: AuthUser,
    @Body() dto: SweepDto,
  ): Promise<RetentionSweepResultDto> {
    return this.retention.sweep(user, dto);
  }
}
