import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { GuardrailsService } from "./guardrails.service";
import {
  EvaluateOutboundGuardrailDto,
  OutboundGuardrailEvaluateResultDto,
  OutboundGuardrailService,
} from "./outbound-guardrail.service";
import { CreateGuardrailPolicyDto } from "./dto/create-guardrail-policy.dto";
import { UpdateGuardrailPolicyDto } from "./dto/update-guardrail-policy.dto";
import { ListGuardrailPoliciesQueryDto } from "./dto/list-guardrail-policies-query.dto";
import {
  EvaluateGuardrailDto,
  EvaluateStructuredGuardrailDto,
  GuardrailStructuredEvaluateResultDto,
} from "./dto/evaluate-guardrail.dto";
import { ListGuardrailHitsQueryDto } from "./dto/list-guardrail-hits-query.dto";
import {
  GuardrailEvaluateResultDto,
  GuardrailHitListDto,
  GuardrailPolicyListDto,
  GuardrailPolicyViewDto,
} from "./dto/guardrail-view.dto";

/**
 * W7-3：内容安全护栏 —— `/guardrails`。
 *
 * 权限口径：
 *  - 策略读面（列表 / 详情）登录用户可读（测试预览需要看到当前策略）；
 *  - 策略写面（POST / PATCH / DELETE）仅 ADMIN；
 *  - `POST /evaluate` 登录用户可调用测试预览，可能写命中记录，声明
 *    `@WriteGuard("guardrails", { scope: "authenticated" })`；
 *  - `POST /evaluate-structured` 登录用户可调用结构化容器 fail-closed 脱敏预览，
 *    不写命中记录，同样声明 `@WriteGuard("guardrails", { scope: "authenticated" })`；
 *  - `GET /hits` 命中记录仅 ADMIN。
 */
@ApiTags("Guardrails")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("guardrails")
export class GuardrailsController {
  constructor(
    private readonly guardrails: GuardrailsService,
    @Optional()
    private readonly outboundGuardrail: OutboundGuardrailService | null = null,
  ) {}

  @Get("policies")
  @ApiOperation({
    summary: "列出内容安全护栏策略（priority DESC, createdAt ASC）",
    description: "支持 enabled 过滤；登录用户可读。",
  })
  @ApiOkResponse({ type: GuardrailPolicyListDto })
  listPolicies(
    @Query() query: ListGuardrailPoliciesQueryDto,
  ): Promise<GuardrailPolicyListDto> {
    return this.guardrails.listPolicies(query);
  }

  @Post("policies")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "新建护栏策略（管理员）",
    description:
      "name 全局唯一；rules 非空且逐条校验；regex 无法编译返回 400 GUARDRAIL_INVALID_PATTERN。",
  })
  @ApiCreatedResponse({ type: GuardrailPolicyViewDto })
  @ApiBadRequestResponse({
    description: "GUARDRAIL_INVALID_RULE / GUARDRAIL_INVALID_PATTERN",
  })
  @ApiConflictResponse({ description: "GUARDRAIL_DUPLICATE_NAME" })
  createPolicy(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateGuardrailPolicyDto,
  ): Promise<GuardrailPolicyViewDto> {
    return this.guardrails.createPolicy(user, dto);
  }

  @Get("policies/:id")
  @ApiOperation({ summary: "读取护栏策略详情" })
  @ApiOkResponse({ type: GuardrailPolicyViewDto })
  @ApiNotFoundResponse({ description: "GUARDRAIL_NOT_FOUND" })
  getPolicy(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<GuardrailPolicyViewDto> {
    return this.guardrails.getPolicy(id);
  }

  @Patch("policies/:id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "更新护栏策略（管理员）",
    description:
      "字段缺省保留旧值；内置策略仅允许修改 enabled / priority，其余字段返回 409 GUARDRAIL_INVALID_STATE。",
  })
  @ApiOkResponse({ type: GuardrailPolicyViewDto })
  @ApiBadRequestResponse({
    description: "GUARDRAIL_INVALID_RULE / GUARDRAIL_INVALID_PATTERN",
  })
  @ApiNotFoundResponse({ description: "GUARDRAIL_NOT_FOUND" })
  @ApiConflictResponse({
    description: "GUARDRAIL_DUPLICATE_NAME / GUARDRAIL_INVALID_STATE",
  })
  updatePolicy(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateGuardrailPolicyDto,
  ): Promise<GuardrailPolicyViewDto> {
    return this.guardrails.updatePolicy(user, id, dto);
  }

  @Delete("policies/:id")
  @Roles(UserRole.ADMIN)
  @HttpCode(204)
  @ApiOperation({
    summary: "删除护栏策略（管理员）",
    description: "内置策略不可删除，返回 409 GUARDRAIL_INVALID_STATE。",
  })
  @ApiNoContentResponse({ description: "已删除" })
  @ApiNotFoundResponse({ description: "GUARDRAIL_NOT_FOUND" })
  @ApiConflictResponse({ description: "GUARDRAIL_INVALID_STATE" })
  @ApiForbiddenResponse({ description: "非管理员" })
  deletePolicy(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<void> {
    return this.guardrails.deletePolicy(user, id);
  }

  @Post("evaluate")
  @WriteGuard("guardrails", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "测试预览：评估文本是否触发护栏策略",
    description:
      "按启用且方向匹配的策略评估；persist=true 时写入命中记录（默认不落库）。",
  })
  @ApiOkResponse({ type: GuardrailEvaluateResultDto })
  @ApiBadRequestResponse({ description: "GUARDRAIL_INVALID_RULE" })
  evaluate(
    @CurrentUser() user: AuthUser,
    @Body() dto: EvaluateGuardrailDto,
  ): Promise<GuardrailEvaluateResultDto> {
    return this.guardrails.evaluate(user, dto);
  }

  @Post("evaluate-structured")
  @WriteGuard("guardrails", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "测试预览：结构化容器 fail-closed 脱敏",
    description:
      "对 env / headers / args / dsn / unknown 容器按敏感键全量替换、DSN userinfo 密码段替换，再用启用策略评估非敏感叶子；不写命中记录，敏感键原文不进 hits.excerpt。",
  })
  @ApiOkResponse({ type: GuardrailStructuredEvaluateResultDto })
  @ApiBadRequestResponse({ description: "GUARDRAIL_INVALID_RULE" })
  evaluateStructured(
    @Body() dto: EvaluateStructuredGuardrailDto,
  ): Promise<GuardrailStructuredEvaluateResultDto> {
    return this.guardrails.evaluateStructured(
      dto.kind,
      dto.record,
      dto.direction,
    );
  }

  @Post("evaluate-outbound")
  @WriteGuard("guardrails", { scope: "authenticated" })
  @HttpCode(200)
  @ApiOperation({
    summary: "测试预览：评估模型终稿或外发通知在出站护栏下的拦截/脱敏效果",
    description:
      "按启用且方向为 output / both 的护栏策略评估终稿（final_reply）或对外通知（external_notify）；" +
      "block 返回安全替代文案，redact/mask 返回脱敏文本，warn/audit 放行；persist=true 时写入 guardrail_hits（默认不落库）。",
  })
  @ApiOkResponse({ type: OutboundGuardrailEvaluateResultDto })
  @ApiBadRequestResponse({ description: "GUARDRAIL_INVALID_RULE" })
  evaluateOutbound(
    @CurrentUser() user: AuthUser,
    @Body() dto: EvaluateOutboundGuardrailDto,
  ): Promise<OutboundGuardrailEvaluateResultDto> {
    const service =
      this.outboundGuardrail ?? new OutboundGuardrailService(this.guardrails);
    return service.evaluatePreview(user, dto);
  }

  @Get("hits")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "分页列出护栏命中记录（管理员）",
    description: "支持按策略、方向、动作与时间范围过滤，时间倒序。",
  })
  @ApiOkResponse({ type: GuardrailHitListDto })
  listHits(
    @Query() query: ListGuardrailHitsQueryDto,
  ): Promise<GuardrailHitListDto> {
    return this.guardrails.listHits(query);
  }
}
