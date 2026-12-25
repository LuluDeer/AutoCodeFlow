import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import { ForgetBySessionDto } from "./dto/memory-provenance.dto";
import { MemoryProvenanceService } from "./memory-provenance.service";

/**
 * Wave 21（w21-memory-provenance）· 记忆来源血缘 REST 面。
 *
 * - `GET /memory-provenance/:memoryId/origins`：一条记忆的全部来源（登录可读）；
 * - `POST /memory-provenance/forget`：按来源会话预览 / 遗忘（ADMIN 才可写）；
 * - `GET /memory-provenance/exclusions`：已被排除的摄入会话清单（登录可读）。
 *
 * 类级 JwtAuthGuard + RolesGuard，`@Roles(ADMIN, USER)`；POST 用方法级
 * `@Roles(ADMIN)` 覆盖（RolesGuard 的 getAllAndOverride 取 handler 优先）。
 */
@ApiTags("Memory Provenance")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("memory-provenance")
export class MemoryProvenanceController {
  constructor(private readonly provenance: MemoryProvenanceService) {}

  @Get("exclusions")
  @ApiOperation({ summary: "已被记忆摄入排除的会话清单" })
  listExclusions() {
    return this.provenance.listExclusions();
  }

  @Get(":memoryId/origins")
  @ApiOperation({ summary: "一条记忆的来源血缘（全部 origin 行）" })
  listOrigins(
    @Param("memoryId", ParseUuidShapePipe) memoryId: string,
    @CurrentUser() viewer: AuthUser,
  ) {
    return this.provenance.listOrigins(memoryId, viewer);
  }

  @Post("forget")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "按来源会话预览（dryRun）或执行遗忘" })
  forgetBySession(
    @Body() dto: ForgetBySessionDto,
    @CurrentUser() viewer: AuthUser,
  ) {
    return this.provenance.forgetBySession(
      dto.sessionId,
      { dryRun: dto.dryRun === true, reason: dto.reason },
      viewer,
    );
  }
}
