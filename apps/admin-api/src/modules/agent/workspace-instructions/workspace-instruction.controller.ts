import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Put,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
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
  ListWorkspaceInstructionsQueryDto,
  UpsertWorkspaceInstructionDto,
} from "./dto/workspace-instruction.dto";
import { WorkspaceInstructionDoc } from "./entities/workspace-instruction-doc.entity";
import { WorkspaceInstructionService } from "./workspace-instruction.service";

/**
 * Wave 21（w21-workspace-instructions）：工作区指令 HTTP 面。
 *
 * 路由段：`/api/agent/workspace-instructions`
 *  - GET    /      → 列表（可按作用域过滤，登录用户均可读）
 *  - PUT    /      → 新增或更新一条（仅管理员）
 *  - DELETE /:id   → 删除（仅管理员）
 *
 * 权限：class 级 JwtAuthGuard + RolesGuard + Roles(ADMIN, USER)；写方法单独
 * @Roles(UserRole.ADMIN)（RolesGuard 的 getAllAndOverride 以方法级为准）。
 */
@ApiTags("Agent 工作区指令")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("agent/workspace-instructions")
export class WorkspaceInstructionController {
  constructor(private readonly instructions: WorkspaceInstructionService) {}

  @Get()
  @ApiOperation({ summary: "查询工作区指令列表" })
  @ApiOkResponse({ description: "工作区指令列表" })
  list(
    @Query() query: ListWorkspaceInstructionsQueryDto,
  ): Promise<WorkspaceInstructionDoc[]> {
    return this.instructions.list(query.scopeType, query.scopeId);
  }

  @Put()
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "新增或更新一条工作区指令" })
  @ApiOkResponse({ description: "保存后的工作区指令" })
  upsert(
    @Body() dto: UpsertWorkspaceInstructionDto,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<WorkspaceInstructionDoc> {
    return this.instructions.upsert(
      dto.scopeType,
      dto.scopeId,
      dto.path,
      dto.content,
      dto.enabled,
      user,
    );
  }

  @Delete(":id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "删除一条工作区指令" })
  @ApiOkResponse({ description: "删除结果" })
  remove(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: AuthUser | null,
  ): Promise<{ id: string; removed: boolean }> {
    return this.instructions.remove(id, user);
  }
}
