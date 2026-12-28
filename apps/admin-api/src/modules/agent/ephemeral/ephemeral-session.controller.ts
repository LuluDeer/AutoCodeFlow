import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { SkipTimeout } from "../../../common/decorators/skip-timeout.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import {
  CreateEphemeralSessionDto,
  CreateEphemeralSessionResponseDto,
  EphemeralSessionSnapshotDto,
  PromoteEphemeralSessionResponseDto,
  SendEphemeralMessageDto,
  SendEphemeralMessageResponseDto,
  WipeEphemeralSessionResponseDto,
} from "./dto/ephemeral-session.dto";
import { EphemeralSessionService } from "./ephemeral-session.service";

/**
 * 临时无痕（Incognito / Ephemeral）会话 HTTP 控制器。
 *
 * 路由（挂全局前缀 `/api`）：
 *  - `POST   /api/agent/ephemeral/sessions`
 *  - `GET    /api/agent/ephemeral/sessions/:token`
 *  - `POST   /api/agent/ephemeral/sessions/:token/messages`
 *  - `POST   /api/agent/ephemeral/sessions/:token/promote`
 *  - `DELETE /api/agent/ephemeral/sessions/:token`
 *
 * 鉴权说明：
 *  - 整类使用 `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN, UserRole.USER)`
 *    （不与 `@WriteGuard` 共存）；
 *  - 服务层强制按 `ownerUserId`（整型 `users.id`）执行属主隔离，仅属主本人与 ADMIN
 *    可读/发送/擦除/转正，非属主与过期/不存在统一同形返回 404。
 */
@ApiTags("Agent Ephemeral Sessions")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/ephemeral")
export class EphemeralSessionController {
  constructor(
    private readonly ephemeralSessionService: EphemeralSessionService,
  ) {}

  @Post("sessions")
  @ApiOperation({
    summary: "创建临时无痕（Incognito / Ephemeral）零落库会话",
    description:
      "在进程内存有界环形存储中创建带滑动 TTL（默认 30 分钟，硬上限 2 小时）的无痕会话，" +
      "零数据库会话/步骤写入、禁用长期记忆提取，仅记录纯元数据审计日志。",
  })
  @ApiBody({ type: CreateEphemeralSessionDto, required: false })
  @ApiCreatedResponse({
    type: CreateEphemeralSessionResponseDto,
    description: "新创建的无痕会话句柄与过期时间",
  })
  @ApiBadRequestResponse({
    description: "请求参数非法（ttlMinutes 越界或 modelRef 格式错误）",
  })
  createSession(
    @Body() dto: CreateEphemeralSessionDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<CreateEphemeralSessionResponseDto> {
    return this.ephemeralSessionService.createSession(dto, user ?? null);
  }

  @Get("sessions/:token")
  @ApiOperation({
    summary: "读取无痕会话内存快照（属主或 ADMIN 可见）",
    description:
      "返回当前驻留在内存中的无痕会话标题、过期时间与对话轮次；非属主、已过期或已擦除统一返回 404。",
  })
  @ApiParam({
    name: "token",
    description: "不透明无痕会话令牌（eph_<32 hex>）",
    example: "eph_0123456789abcdef0123456789abcdef",
  })
  @ApiOkResponse({
    type: EphemeralSessionSnapshotDto,
    description: "无痕会话内存快照",
  })
  @ApiNotFoundResponse({
    description: "无痕会话不存在、已过期或当前用户无访问权限",
  })
  getSession(
    @Param("token") token: string,
    @CurrentUser() user?: AuthUser | null,
  ): EphemeralSessionSnapshotDto {
    return this.ephemeralSessionService.getSession(token, user ?? null);
  }

  @Post("sessions/:token/messages")
  @HttpCode(HttpStatus.OK)
  @SkipTimeout()
  @ApiOperation({
    summary: "向无痕会话发送消息（零落库、禁用工具与记忆提取）",
    description:
      "在内存中追加用户消息并调用已配置的 AI 模型生成回复，顺延滑动 TTL；" +
      "不写 agent_sessions / agent_steps / agent_events / memories / 搜索索引。",
  })
  @ApiParam({
    name: "token",
    description: "不透明无痕会话令牌（eph_<32 hex>）",
    example: "eph_0123456789abcdef0123456789abcdef",
  })
  @ApiBody({ type: SendEphemeralMessageDto })
  @ApiOkResponse({
    type: SendEphemeralMessageResponseDto,
    description: "本轮用户消息、助手回复与续期后的过期时间",
  })
  @ApiBadRequestResponse({
    description: "消息内容为空/超长，或已达到单会话最大消息轮次上限",
  })
  @ApiNotFoundResponse({
    description: "无痕会话不存在、已过期或当前用户无访问权限",
  })
  @ApiConflictResponse({
    description: "同一无痕会话已有进行中的生成或转正操作",
  })
  @ApiServiceUnavailableResponse({
    description: "未配置可用 AI 服务或上游调用失败（错误信息已脱敏）",
  })
  sendMessage(
    @Param("token") token: string,
    @Body() dto: SendEphemeralMessageDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<SendEphemeralMessageResponseDto> {
    return this.ephemeralSessionService.sendMessage(token, dto, user ?? null);
  }

  @Post("sessions/:token/promote")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "将无痕会话显式转正为持久化 AgentSession + AgentStep",
    description:
      "在数据库事务中将无痕对话记录（经密钥脱敏后）写入 agent_sessions 与 agent_steps，" +
      "提交成功后立即零化并移除内存无痕令牌，并记录纯元数据审计日志。",
  })
  @ApiParam({
    name: "token",
    description: "不透明无痕会话令牌（eph_<32 hex>）",
    example: "eph_0123456789abcdef0123456789abcdef",
  })
  @ApiOkResponse({
    type: PromoteEphemeralSessionResponseDto,
    description: "持久化会话 ID 与写入步骤数",
  })
  @ApiNotFoundResponse({
    description: "无痕会话不存在、已过期或当前用户无访问权限",
  })
  @ApiConflictResponse({
    description: "无痕会话正在生成回复或转正中",
  })
  promoteSession(
    @Param("token") token: string,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<PromoteEphemeralSessionResponseDto> {
    return this.ephemeralSessionService.promoteSession(token, user ?? null);
  }

  @Delete("sessions/:token")
  @ApiOperation({
    summary: "立即零化并擦除无痕会话",
    description:
      "立即从内存中覆写清空该无痕会话的所有轮次正文并删除令牌，记录纯元数据审计日志。",
  })
  @ApiParam({
    name: "token",
    description: "不透明无痕会话令牌（eph_<32 hex>）",
    example: "eph_0123456789abcdef0123456789abcdef",
  })
  @ApiOkResponse({
    type: WipeEphemeralSessionResponseDto,
    description: "擦除确认结果",
  })
  @ApiNotFoundResponse({
    description: "无痕会话不存在、已过期或当前用户无访问权限",
  })
  wipeSession(
    @Param("token") token: string,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<WipeEphemeralSessionResponseDto> {
    return this.ephemeralSessionService.wipeSession(token, user ?? null);
  }
}
