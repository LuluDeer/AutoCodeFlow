import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { WriteGuard } from "../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  AvailableModelsQueryDto,
  AvailableModelsResponseDto,
  ClearSessionModelPreferenceResponseDto,
  SessionModelPreferenceResponseDto,
  SetSessionModelPreferenceDto,
} from "./dto/session-model-preference.dto";
import { SessionModelPreferenceService } from "./session-model-preference.service";

/**
 * W44-15（r78 G3）：会话级模型 / Provider 偏好与受控模型选择器 HTTP 面。
 *
 * 路由（挂全局前缀 `/api`）：
 *  - GET    /api/agent/models/available
 *  - GET    /api/agent/sessions/:sessionId/model-preference
 *  - PUT    /api/agent/sessions/:sessionId/model-preference
 *  - DELETE /api/agent/sessions/:sessionId/model-preference
 *
 * 鉴权说明：
 *  - 读面端点按方法级 `@Roles(ADMIN, USER)` 门控（会话读面额外由服务层执行行级归属校验）；
 *  - 写面端点使用 `@WriteGuard("agent-session-model-preference", { scope: "ownership" })`
 *    （不与 `@Roles` 共存，符合 `write-guard-coverage.spec.ts` 纪律），服务层强制校验会话属主或 ADMIN 并落属主断言证据。
 */
@ApiTags("Agent Model Preferences")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller("agent")
export class SessionModelPreferenceController {
  constructor(private readonly preferences: SessionModelPreferenceService) {}

  @Get("models/available")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "查询当前可用的 AI 模型与标准档位（fast / balanced / reasoning）清单，用于工作台受控模型选择器",
  })
  @ApiOkResponse({
    type: AvailableModelsResponseDto,
    description: "可用模型、标准档位及能力标签清单（不含任何 API Key）",
  })
  listAvailableModels(
    @Query() query: AvailableModelsQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<AvailableModelsResponseDto> {
    return this.preferences.listAvailableModels(user, query?.employeeId);
  }

  @Get("sessions/:sessionId/model-preference")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "读取指定会话当前的模型 / Provider 偏好（无设置时返回默认态）",
  })
  @ApiParam({ name: "sessionId", description: "会话编号（UUID）" })
  @ApiOkResponse({
    type: SessionModelPreferenceResponseDto,
    description: "会话级模型偏好视图（含最近一次自动回落原因留痕）",
  })
  @ApiNotFoundResponse({ description: "会话不存在或无权访问" })
  getPreference(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionModelPreferenceResponseDto> {
    return this.preferences.getPreference(sessionId, user);
  }

  @Put("sessions/:sessionId/model-preference")
  @WriteGuard("agent-session-model-preference", { scope: "ownership" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "设置或更新会话级模型 / Provider 偏好（支持标准档位 alias 或显式 provider + model）",
  })
  @ApiParam({ name: "sessionId", description: "会话编号（UUID）" })
  @ApiOkResponse({
    type: SessionModelPreferenceResponseDto,
    description: "已保存的会话级模型偏好",
  })
  @ApiBadRequestResponse({
    description: "参数非法、别名未配置或所选 provider/model 不在当前可用清单内",
  })
  @ApiNotFoundResponse({ description: "会话不存在或无权修改" })
  setPreference(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Body() dto: SetSessionModelPreferenceDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionModelPreferenceResponseDto> {
    return this.preferences.setPreference(sessionId, dto, user);
  }

  @Delete("sessions/:sessionId/model-preference")
  @WriteGuard("agent-session-model-preference", { scope: "ownership" })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "清除会话级模型偏好，恢复系统默认模型配置（幂等）",
  })
  @ApiParam({ name: "sessionId", description: "会话编号（UUID）" })
  @ApiOkResponse({
    type: ClearSessionModelPreferenceResponseDto,
    description: "清除结果",
  })
  @ApiNotFoundResponse({ description: "会话不存在或无权修改" })
  clearPreference(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<ClearSessionModelPreferenceResponseDto> {
    return this.preferences.clearPreference(sessionId, user);
  }
}
