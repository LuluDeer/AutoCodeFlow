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
  ApiOperation,
  ApiOkResponse,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import {
  CreateMemoryDto,
  ListMemoriesQueryDto,
  MemoryPageDto,
  MemoryResponseDto,
} from "./dto/memory.dto";
import { MemoryService, PrivateMemoryRow } from "./memory.service";

function toMemoryDto(row: PrivateMemoryRow): MemoryResponseDto {
  return {
    id: row.id,
    employeeId: row.employeeId,
    scope: row.scope,
    content: row.content,
    sensitivity: row.sensitivity,
    createdAt: row.createdAt,
  };
}

/**
 * 私人记忆管理面（Phase 1 切片 5）。
 *
 * ## 授权形态
 *
 * 所有端点仅要求 JWT（类级 `JwtAuthGuard`）；**没有任何角色门控**——ADMIN
 * 与普通用户走完全相同的代码路径，`owner_user_id` 一律取 `@CurrentUser().id`。
 * 这是 D-41 的硬约束：private 域「仅该 user」，ADMIN 不存在读他人记忆的旁路。
 *
 * - `POST /employees/:id/memories`  `@WriteGuard(authenticated)`：登录即可写
 *   **自己的**记忆，资源归属由服务端注入（DTO 不含 ownerUserId）。
 * - `DELETE /memories/:id` `@WriteGuard(ownership)`：条件 DELETE 的
 *   `owner_user_id` 谓词就是归属校验，成功删除后由 service 落 ownership 证据。
 */
@ApiTags("Memory")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller()
export class MemoryController {
  constructor(private readonly memoryService: MemoryService) {}

  @Get("employees/:id/memories")
  @ApiOperation({
    summary: "当前用户在某员工下的私人记忆（可选 q 搜索、page/pageSize）",
  })
  @ApiOkResponse({ type: MemoryPageDto })
  async list(
    @Param("id", ParseUuidShapePipe) employeeId: string,
    @Query() query: ListMemoriesQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<MemoryPageDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const keyword = typeof query.q === "string" ? query.q.trim() : "";
    const result = keyword
      ? await this.memoryService.searchPrivate(
          employeeId,
          user.id,
          keyword,
          page,
          pageSize,
        )
      : await this.memoryService.listPrivate(
          employeeId,
          user.id,
          page,
          pageSize,
        );
    return {
      data: result.data.map(toMemoryDto),
      total: result.total,
      page,
      pageSize,
    };
  }

  @Post("employees/:id/memories")
  @WriteGuard("memory", { scope: "authenticated" })
  @ApiOperation({ summary: "写一条仅当前用户可见的私人记忆" })
  @ApiCreatedResponse({ type: MemoryResponseDto })
  async create(
    @Param("id", ParseUuidShapePipe) employeeId: string,
    @Body() dto: CreateMemoryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<MemoryResponseDto> {
    // ownerUserId 只来自 JWT 用户，绝不容忍 body/query 传值（DTO 未声明该字段，
    // 全局 forbidNonWhitelisted 会把传入值 400）。
    return toMemoryDto(
      await this.memoryService.rememberPrivate(
        {
          employeeId,
          ownerUserId: user.id,
          content: dto.content,
          sensitivity: dto.sensitivity,
        },
        user,
      ),
    );
  }

  @Delete("memories/:id")
  @WriteGuard("memory", { scope: "ownership" })
  @ApiOperation({ summary: "删除自己的私人记忆（非本人统一 404）" })
  @ApiOkResponse({
    schema: {
      type: "object",
      properties: {
        id: { type: "string" },
        deleted: { type: "boolean" },
      },
    },
  })
  async remove(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<{ id: string; deleted: boolean }> {
    await this.memoryService.deletePrivate(id, user.id, user);
    return { id, deleted: true };
  }
}
