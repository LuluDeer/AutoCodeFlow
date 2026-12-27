import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Logger,
  Optional,
  Param,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import {
  ApiBearerAuth,
  ApiBody,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from "@nestjs/swagger";
import {
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";
import type { Request } from "express";
import { Public } from "../../common/decorators/public.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { verifyWebhookSignature } from "../../common/utils/webhook-hmac.util";
import { UserRole } from "../users/entities/user.entity";
import type { ChannelInboundPipelinePolicy } from "./channel-inbound-pipeline.util";
import { ImIntakeDto, ImIntakeResultDto } from "./dto/im-intake.dto";
import { RevokeImIdentityBindingResponseDto } from "./dto/im-pairing.dto";
import { ImWebhookBodyDto } from "./dto/im-webhook.dto";
import { ImIdentityViewDto } from "./dto/im-identity-view.dto";
import { ImInjectionScanResultDto } from "./dto/scan-result.dto";
import { ScanTextDto } from "./dto/scan-text.dto";
import { VerifyBindDto } from "./dto/verify-bind.dto";
import {
  CHANNEL_ROUTE_MODES,
  CHANNEL_ROUTE_PLATFORMS,
  type ChannelRouteMode,
} from "./entities/channel-route-rule.entity";
import { ImIdentity } from "./entities/im-identity.entity";
import type { ImInjectionScanResult } from "./injection-guard";
import { ImIdentityService } from "./im-identity.service";
import {
  ImIntakeService,
  type ImIntakeChannelInput,
  type ImIntakeServiceResult,
  type ImPipelineDryRunInput,
  type ImPipelineDryRunResult,
} from "./im-intake.service";
import {
  buildChallengeResponse,
  extractImMessage,
  isChallengeRequest,
  type ImWebhookQuery,
} from "./im-webhook.adapter";

/**
 * POST /api/im-identity/pipeline/dry-run 请求体（仅 ADMIN）。
 * 支持传入平台原始 payload（飞书/企微/钉钉/Slack）或直接传结构化消息字段，
 * 零副作用评估 6 段入站管道、注入扫描与路由命中。
 */
export class ImPipelineDryRunRequestDto implements ImPipelineDryRunInput {
  @ApiProperty({
    enum: CHANNEL_ROUTE_PLATFORMS,
    example: CHANNEL_ROUTE_PLATFORMS[0],
    description: "目标 IM 平台（feishu / wecom / dingtalk / slack）",
  })
  @IsString()
  @IsIn([...CHANNEL_ROUTE_PLATFORMS])
  platform: string;

  @ApiPropertyOptional({
    description:
      "可选：平台原始 Webhook JSON 载荷（传入后先运行 challenge 识别与平台提取器）",
    type: "object",
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  rawPayload?: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      "可选：模拟 Webhook 查询参数（如 { echostr } / { challenge }）",
    type: "object",
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  query?: Record<string, unknown>;

  @ApiPropertyOptional({
    maxLength: 128,
    description: "可选：直接指定发送方 ID（未提供 rawPayload 时必填）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  senderId?: string;

  @ApiPropertyOptional({
    maxLength: 2000,
    description: "可选：直接指定消息正文（未提供 rawPayload 时必填）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  message?: string;

  @ApiPropertyOptional({ maxLength: 160, description: "可选：群聊/频道 ID" })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  chatId?: string;

  @ApiPropertyOptional({ maxLength: 160, description: "可选：线程 ID" })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  threadId?: string;

  @ApiPropertyOptional({ maxLength: 160, description: "可选：消息 ID" })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  messageId?: string;

  @ApiPropertyOptional({ description: "可选：模拟机器人自身回环标记" })
  @IsOptional()
  @IsBoolean()
  isBotSelf?: boolean;

  @ApiPropertyOptional({ description: "可选：是否为群聊/频道消息" })
  @IsOptional()
  @IsBoolean()
  isGroupChat?: boolean;

  @ApiPropertyOptional({ description: "可选：平台原生 @机器人 标记" })
  @IsOptional()
  @IsBoolean()
  mentionedBot?: boolean;

  @ApiPropertyOptional({ description: "可选：平台原生 @所有人 标记" })
  @IsOptional()
  @IsBoolean()
  mentionedAll?: boolean;

  @ApiPropertyOptional({
    description:
      "可选：模拟发送方是否已完成身份验签绑定（false 可预演 unverified_external 锁定）",
  })
  @IsOptional()
  @IsBoolean()
  identityVerified?: boolean;

  @ApiPropertyOptional({
    description:
      "可选：是否只读查询真实 im_identities 绑定表（零写、不签发配对码）",
  })
  @IsOptional()
  @IsBoolean()
  lookupIdentity?: boolean;

  @ApiPropertyOptional({
    enum: CHANNEL_ROUTE_MODES,
    description: "可选：期望路由模式（preview_only / employee_chat）",
  })
  @IsOptional()
  @IsString()
  @IsIn([...CHANNEL_ROUTE_MODES])
  requestedMode?: ChannelRouteMode;

  @ApiPropertyOptional({
    description:
      "可选：本次预演临时覆写的入站管道策略（唤醒前缀/限流阈值/信任锁定）",
    type: "object",
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  policy?: ChannelInboundPipelinePolicy;
}

/** POST /api/im-identity/pipeline/dry-run 200 响应投影（OpenAPI 具名 schema）。 */
export class ImPipelineDryRunResponseDto {
  @ApiProperty({
    example: "none",
    description: "恒定 none，保证纯只读零副作用",
  })
  sideEffects: "none";

  @ApiProperty({
    enum: ["challenge", "extract_failed", "message"],
    description: "预演命中的处理分支",
  })
  mode: "challenge" | "extract_failed" | "message";

  @ApiProperty({ enum: CHANNEL_ROUTE_PLATFORMS })
  platform: string;

  @ApiProperty({ description: "所有阶段（含注入扫描）是否最终放行" })
  allowed: boolean;

  @ApiProperty({ description: "最终动作代码" })
  action: string;

  @ApiPropertyOptional({ description: "拦截或丢弃原因说明" })
  reason?: string;

  @ApiPropertyOptional({
    description: "challenge 分支回显串（非法时为 null）",
    nullable: true,
  })
  challengeEcho?: string | null;

  @ApiPropertyOptional({
    description: "提取后的结构化 IM 消息摘要",
    type: "object",
    additionalProperties: true,
    nullable: true,
  })
  extracted: Record<string, unknown> | null;

  @ApiPropertyOptional({
    description: "6 段管道完整轨迹、围栏结果、信任分级与限流快照",
    type: "object",
    additionalProperties: true,
    nullable: true,
  })
  pipeline: Record<string, unknown> | null;

  @ApiPropertyOptional({
    description: "prompt-injection 扫描结果",
    type: ImInjectionScanResultDto,
    nullable: true,
  })
  scan: ImInjectionScanResultDto | null;

  @ApiPropertyOptional({
    description: "只读路由规则预演命中结果",
    type: "object",
    additionalProperties: true,
    nullable: true,
  })
  routeMatch: Record<string, unknown> | null;
}

/**
 * IM webhook 验签失败的统一出口：与 task / application / alerts webhook 的
 * `authFail` 同口径——所有失败分支抛同一个 401 码，具体原因只进服务端日志，
 * 避免响应差异泄露签名头/时间戳/平台信息。
 */
const imWebhookAuthFail = (): AppError =>
  new AppError(ErrorCode.APP_WEBHOOK_AUTH_FAILED);

/**
 * N6：IM 入口的只读管理面 + 最小绑定面（全部走全局 JwtAuthGuard）。
 *
 *  GET  /api/im-identity                 列表（ADMIN）
 *  POST /api/im-identity/verify-bind     验签名并绑定（ADMIN，写端点靠 @Roles 门控）
 *  POST /api/im-identity/scan               群聊消息注入自检（ADMIN，纯校验不落库）
 *  POST /api/im-identity/intake             N6 Intake 编排（ADMIN，只预览不落库）
 *  POST /api/im-identity/pipeline/dry-run   IM 入站管道全阶段只读预演（ADMIN，零副作用）
 *  POST /api/im-identity/webhook/:platform  N6 IM 平台入站（机器面，HMAC 验签替代 JWT）
 *
 * 管理面写端点只用 @Roles(ADMIN)，不叠加 @WriteGuard（route-authz-matrix 禁止两者共存）。
 * webhook 是唯一的机器入站例外：@Public + @WriteGuard("im-identity", {scope:"public"})。
 * 签名头名沿用 webhook-hmac.util 的 WEBHOOK_SIGNATURE_HEADER /
 * WEBHOOK_TIMESTAMP_HEADER（Express 已小写化 header key）。
 */
@ApiTags("IM Identity")
@ApiBearerAuth("JWT")
@Controller("im-identity")
export class ImIdentityController {
  private readonly logger = new Logger(ImIdentityController.name);

  constructor(
    private readonly svc: ImIdentityService,
    private readonly intakeSvc: ImIntakeService,
    // @Optional 仅为兼容直接 new 的极简单测；生产由全局 ConfigModule 注入。
    // 缺席 ⇒ secret 为空 ⇒ 验签 fail-closed（绝不把「无密钥」当成放行）。
    @Optional() private readonly config?: ConfigService,
  ) {}

  @Get()
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "列出 IM 身份绑定（ADMIN）" })
  @ApiOkResponse({ type: [ImIdentityViewDto] })
  list(): Promise<ImIdentity[]> {
    return this.svc.list();
  }

  @Delete("bindings/:id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "即时撤销已绑定的 IM 身份映射（ADMIN）",
    description:
      "硬删 `im_identities` 绑定行并记录审计日志；撤销后该外部 IM 发送方立即失效，再次入站需重新配对或验签绑定。",
  })
  @ApiParam({ name: "id", format: "uuid", description: "IM 身份绑定 UUID" })
  @ApiOkResponse({ type: RevokeImIdentityBindingResponseDto })
  @ApiNotFoundResponse({ description: "IM 身份绑定不存在" })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  revokeBinding(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: { id: number; username: string },
  ): Promise<RevokeImIdentityBindingResponseDto> {
    return this.svc.revokeBinding(id, user);
  }

  @Post("verify-bind")
  @HttpCode(200)
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "校验网关发送方签名并绑定平台用户（ADMIN）" })
  @ApiOkResponse({ type: ImIdentityViewDto })
  verifyBind(
    @Body() dto: VerifyBindDto,
    @Headers("x-hub-signature-256") signature?: string,
    @Headers("x-autocodeflow-timestamp") timestamp?: string,
    @Req() req?: Request & { rawBody?: Buffer },
    @CurrentUser() user?: { id: number; username: string },
  ): Promise<ImIdentity> {
    return this.svc.verifyAndBind(
      dto,
      { signature, timestamp, rawBody: req?.rawBody },
      user,
    );
  }

  @Post("scan")
  @HttpCode(200)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "群聊 @bot 消息 prompt-injection 自检（ADMIN，纯校验）",
  })
  @ApiOkResponse({ type: ImInjectionScanResultDto })
  scan(@Body() dto: ScanTextDto): ImInjectionScanResult {
    return this.svc.scan(dto.text);
  }

  @Post("intake")
  @HttpCode(200)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "IM 消息入站编排：入站管道→注入扫描→身份校验→ProjectRole→方案卡预览（ADMIN，只预览不落库）",
  })
  @ApiOkResponse({ type: ImIntakeResultDto })
  intake(@Body() dto: ImIntakeDto): Promise<ImIntakeServiceResult> {
    return this.intakeSvc.intake(dto);
  }

  /**
   * 管理员入站管道全链路只读预演：
   * 支持对飞书 / 企微 / 钉钉 / Slack 任意合成载荷演练 challenge、平台提取、自回环/@all/群聊唤醒、
   * 通道信任分级锁定、滑动窗口限流快照、`<untrusted-source>` 围栏与注入扫描，零副作用。
   * 仅用 `@Roles(UserRole.ADMIN)`，绝不叠加 `@WriteGuard`。
   */
  @Post("pipeline/dry-run")
  @HttpCode(200)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "IM 入站管道全阶段只读预演（ADMIN，零副作用：不消耗限流桶、不签发配对码、不派发会话）",
    description:
      "接受飞书 / 企微 / 钉钉 / Slack 原始 Webhook payload 或直接消息字段，完整展示每段门控裁决、信任分级锁定、围栏净化与注入扫描结果。",
  })
  @ApiOkResponse({ type: ImPipelineDryRunResponseDto })
  @ApiForbiddenResponse({ description: "仅管理员可访问" })
  dryRunPipeline(
    @Body() dto: ImPipelineDryRunRequestDto,
  ): Promise<ImPipelineDryRunResult> {
    return this.intakeSvc.dryRunPipeline(dto);
  }

  /**
   * N6 · IM 平台机器入站 webhook（企微 / 飞书 / 钉钉 / Slack）。
   *
   * **验签即身份**：本端点不加 @Roles(ADMIN)——IM 平台拿不到用户会话，加了
   * 会直接 401；身份由 verifyWebhookSignature 对 rawBody + 签名头 + 时间戳头
   * 做 HMAC（±5min）校验替代。验签之后，管道门控 / 注入扫描 / sender→平台 user 绑定 /
   * ProjectRole 判定全部交给 intakeSvc.intake，本层只做消息→ImIntakeChannelInput 装配，
   * 并将 chatId / threadId / messageId / isBotSelf 等通道上下文无损透传。
   * 与上面的 ADMIN 手动 `POST intake` 并存，不替换。
   */
  @Public()
  @WriteGuard("im-identity", {
    scope: "public",
    reason:
      "IM 平台机器入站，凭 HMAC 验签替代 JWT 身份；其后 intake 做 sender→平台 user 绑定校验",
  })
  @Post("webhook/:platform")
  @HttpCode(200)
  @ApiOperation({
    summary:
      "IM 平台 webhook 入站：验签→challenge 回显→管道与方案卡编排（机器入站，验签即身份）",
    description:
      "签名头 X-Hub-Signature-256 与时间戳头 X-AutoCodeFlow-Timestamp 必带，验签失败统一 401；challenge 回显（含 Slack url_verification）也在验签之后。平台只取 URL 路径参数，body 自报平台一律忽略。",
  })
  @ApiParam({
    name: "platform",
    enum: CHANNEL_ROUTE_PLATFORMS,
    description:
      "IM 平台（feishu / wecom / dingtalk / slack），由平台调用方在 URL 路径上声明",
  })
  @ApiBody({
    type: ImWebhookBodyDto,
    description:
      "企微 / 飞书 / 钉钉 / Slack 原始 payload；只消费受信任提取字段",
  })
  @ApiOkResponse({
    type: ImIntakeResultDto,
    description: "正常消息返回方案卡预览；challenge 分支回显纯文本校验串",
  })
  webhook(
    @Param("platform") platform: string,
    @Query() query: ImWebhookQuery,
    @Body() body: unknown,
    @Headers("x-hub-signature-256") signature?: string,
    @Headers("x-autocodeflow-timestamp") timestamp?: string,
    @Req() req?: Request & { rawBody?: Buffer },
  ): Promise<ImIntakeServiceResult> | string {
    // ① 验签优先且不可绕过：challenge 也在验签之后，避免未验签回显被滥用。
    // secret 缺失与签名失败走同一个 authFail，不向调用方透露任何细节。
    const secret = this.config?.get<string>("IM_SIGNING_SECRET") ?? "";
    const failure = verifyWebhookSignature(
      { rawBody: req?.rawBody, signature, timestamp },
      secret,
    );
    if (!secret || failure) {
      this.logger.warn(
        `IM webhook: signature verification failed (${
          failure ?? "secret_not_configured"
        }) platform=${platform}`,
      );
      throw imWebhookAuthFail();
    }

    // ② challenge 只回显、不进 intake（兼容企微 echostr / 飞书 challenge / Slack url_verification）。
    if (isChallengeRequest(query, body)) {
      const echo = buildChallengeResponse(query, body);
      if (echo === null) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "IM challenge 回显串缺失或非法",
        });
      }
      return echo;
    }

    // ③ 平台来源只认路径参数：body 自报的 platform / imSenderId 一律不采信。
    if (!(CHANNEL_ROUTE_PLATFORMS as readonly string[]).includes(platform)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "不支持的 IM 平台",
      });
    }

    // ④ 消息提取 → 装配 ImIntakeChannelInput（无损透传 chatId/threadId/messageId/isBotSelf 等）→ intake。
    const message = extractImMessage(platform, body);
    if (!message) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "IM 消息 payload 无法提取 senderId 或正文",
      });
    }
    const dto: ImIntakeChannelInput = {
      platform: message.platform,
      imSenderId: message.senderId,
      message: message.text,
      cadence: "monthly",
      ...(message.chatId !== undefined ? { chatId: message.chatId } : {}),
      ...(message.threadId !== undefined ? { threadId: message.threadId } : {}),
      ...(message.messageId !== undefined
        ? { messageId: message.messageId }
        : {}),
      ...(message.isBotSelf !== undefined
        ? { isBotSelf: message.isBotSelf }
        : {}),
      ...(message.isGroupChat !== undefined
        ? { isGroupChat: message.isGroupChat }
        : {}),
      ...(message.mentionedBot !== undefined
        ? { mentionedBot: message.mentionedBot }
        : {}),
      ...(message.mentionedAll !== undefined
        ? { mentionedAll: message.mentionedAll }
        : {}),
      ...(message.senderDisplay !== undefined
        ? { senderDisplay: message.senderDisplay }
        : {}),
    };
    return this.intakeSvc.intake(dto);
  }
}
