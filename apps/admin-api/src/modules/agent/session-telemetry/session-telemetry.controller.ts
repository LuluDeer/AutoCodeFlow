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
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  RecordSessionTelemetryDto,
  SessionTelemetryPreviewDto,
  SessionTelemetryRecordResponseDto,
  SessionTelemetrySettingsDto,
  SetSessionTelemetrySharingDto,
} from "./dto/session-telemetry.dto";
import { SessionTelemetryService } from "./session-telemetry.service";

/**
 * Wave 20（w20-session-telemetry）：会话遥测的 REST 面。
 *
 * - `POST record`：登录用户本人会话或管理员（service 内 `assertAgentSessionAccess`）。
 * - `GET settings`：登录用户可读当前共享级别。
 * - `PUT sharing`：仅管理员可改。
 * - `GET preview/:sessionId`：登录用户本人会话或管理员，返回脱敏后预览。
 */
@ApiTags("Agent Session Telemetry")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/session-telemetry")
export class SessionTelemetryController {
  constructor(private readonly telemetry: SessionTelemetryService) {}

  @Post("record")
  @HttpCode(200)
  @ApiOperation({ summary: "记录一条会话遥测事件（服务端脱敏后写入）" })
  @ApiOkResponse({ type: SessionTelemetryRecordResponseDto })
  record(
    @Body() dto: RecordSessionTelemetryDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<SessionTelemetryRecordResponseDto> {
    return this.telemetry.record(
      dto.sessionId,
      { kind: dto.kind, payload: dto.payload, occurredAt: dto.occurredAt },
      user,
    );
  }

  @Get("settings")
  @ApiOperation({ summary: "读取会话遥测的共享级别与字节上限" })
  @ApiOkResponse({ type: SessionTelemetrySettingsDto })
  getSettings(): SessionTelemetrySettingsDto {
    return this.telemetry.getSettings();
  }

  @Put("sharing")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "设置会话遥测共享级别（仅管理员）" })
  @ApiOkResponse({ type: SessionTelemetrySettingsDto })
  @ApiBadRequestResponse({ description: "共享级别取值无效" })
  setSharing(
    @Body() dto: SetSessionTelemetrySharingDto,
  ): SessionTelemetrySettingsDto {
    return this.telemetry.setSharing(dto.sharing);
  }

  @Get("preview/:sessionId")
  @ApiOperation({ summary: "预览某会话的脱敏遥测事件" })
  @ApiOkResponse({ type: SessionTelemetryPreviewDto })
  preview(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<SessionTelemetryPreviewDto> {
    return this.telemetry.preview(sessionId, user);
  }
}
