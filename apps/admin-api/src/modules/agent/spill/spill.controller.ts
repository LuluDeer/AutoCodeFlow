import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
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
  AgentSpillReadResponseDto,
  AgentSpillSaveResponseDto,
  CreateAgentSpillDto,
  ReadAgentSpillQueryDto,
} from "./dto/spill.dto";
import { AgentSpillService } from "./spill.service";
import { buildSpillLocator, type SpillSliceResult } from "./spill.util";

/**
 * Wave 21（w21-spill）：大工具结果溢写存储的 REST 面。
 *
 * 权限：class 级 JwtAuthGuard + Roles(ADMIN, USER)；数据归属在 service 层按
 * `assertAgentSessionAccess` 口径校验（ADMIN 全量，USER 仅本人创建的会话；
 * 非本人与不存在同形 404，不泄露存在性）。
 */
@ApiTags("Agent Spill")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/spill")
export class AgentSpillController {
  constructor(private readonly spill: AgentSpillService) {}

  @Post()
  @ApiOperation({ summary: "保存一段大工具结果（未超阈值返回 spilled=false）" })
  @ApiCreatedResponse({ type: AgentSpillSaveResponseDto })
  async save(
    @Body() dto: CreateAgentSpillDto,
    @CurrentUser() user: AuthUser,
  ): Promise<AgentSpillSaveResponseDto> {
    const saved = await this.spill.saveText(
      dto.sessionId,
      {
        toolCallId: dto.toolCallId,
        toolName: dto.toolName,
        content: dto.content,
      },
      user,
    );
    if (!saved) return { spilled: false };
    return { spilled: true, ...saved };
  }

  @Get(":id")
  @ApiOperation({ summary: "按溢写记录编号分页读取全文（支持 grep 子串筛行）" })
  @ApiOkResponse({ type: AgentSpillReadResponseDto })
  read(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: ReadAgentSpillQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SpillSliceResult> {
    return this.spill.readByLocator(
      buildSpillLocator(id),
      { offset: query.offset, limit: query.limit, grep: query.grep },
      user,
    );
  }

  @Delete(":id")
  @ApiOperation({ summary: "删除一条溢写记录及其文件" })
  @ApiOkResponse({ description: "已删除" })
  async remove(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<{ id: string; deleted: boolean }> {
    await this.spill.deleteById(id, user);
    return { id, deleted: true };
  }
}
