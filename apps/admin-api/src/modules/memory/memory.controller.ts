import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiOkResponse,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { UserRole } from "../users/entities/user.entity";
import {
  CreateExperienceDto,
  CreateRoleMemoryDto,
  CreateTaskMemoryDto,
  CreateMemoryDto,
  ExperiencePageDto,
  ExperienceResponseDto,
  ListExperiencesQueryDto,
  ListMemoriesQueryDto,
  ListRoleMemoriesQueryDto,
  ListTaskMemoriesQueryDto,
  MemoryPageDto,
  MemoryResponseDto,
  UpdatePrivateMemoryDto,
} from "./dto/memory.dto";
import { MemoryEpisodeService, type ExperienceRow } from "./episode.service";
import { MemoryReadRow, MemoryService } from "./memory.service";

function toMemoryDto(row: MemoryReadRow): MemoryResponseDto {
  return {
    id: row.id,
    employeeId: row.employeeId,
    scope: row.scope,
    content: row.content,
    sensitivity: row.sensitivity,
    createdAt: row.createdAt,
    ttlAt: row.ttlAt ?? null,
  };
}

function toExperienceDto(row: ExperienceRow): ExperienceResponseDto {
  return {
    id: row.id,
    employeeId: row.employeeId,
    content: row.content,
    outcome: row.outcome,
    tags: row.tags,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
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
  constructor(
    private readonly memoryService: MemoryService,
    private readonly episodeService: MemoryEpisodeService,
  ) {}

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

  /* ───────────────────── Phase 2：role / task 两域 ───────────────────── */

  @Get("employees/:id/memories/role")
  @ApiOperation({
    summary:
      "岗位共享记忆列表（ADMIN 或 active grant；可选 q 搜索、page/pageSize）",
  })
  @ApiOkResponse({ type: MemoryPageDto })
  async listRole(
    @Param("id", ParseUuidShapePipe) employeeId: string,
    @Query() query: ListRoleMemoriesQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<MemoryPageDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const keyword = typeof query.q === "string" ? query.q.trim() : "";
    const isAdmin = user.role === UserRole.ADMIN;
    const result = keyword
      ? await this.memoryService.searchRole(
          employeeId,
          user.id,
          isAdmin,
          keyword,
          page,
          pageSize,
        )
      : await this.memoryService.listRole(
          employeeId,
          user.id,
          isAdmin,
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

  @Post("employees/:id/memories/role")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "ADMIN 写一条岗位共享记忆（仅 public/internal）" })
  @ApiCreatedResponse({ type: MemoryResponseDto })
  async createRole(
    @Param("id", ParseUuidShapePipe) employeeId: string,
    @Body() dto: CreateRoleMemoryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<MemoryResponseDto> {
    // ADMIN 门控由 @Roles(UserRole.ADMIN) 在 JwtAuthGuard 之后执行；本端点
    // 刻意不挂 @WriteGuard（角色声明与写声明不共存），与升格管理面同款。
    return toMemoryDto(
      await this.memoryService.createRole(
        {
          employeeId,
          content: dto.content,
          sensitivity: dto.sensitivity,
        },
        user,
      ),
    );
  }

  @Get("employees/:id/memories/task")
  @ApiOperation({
    summary: "当前用户本人线程的任务记忆（threadId?/q?，TTL 过期不可见）",
  })
  @ApiOkResponse({ type: MemoryPageDto })
  async listTask(
    @Param("id", ParseUuidShapePipe) employeeId: string,
    @Query() query: ListTaskMemoriesQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<MemoryPageDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const keyword = typeof query.q === "string" ? query.q.trim() : "";
    const threadId =
      typeof query.threadId === "string" && query.threadId
        ? query.threadId
        : undefined;
    const result = keyword
      ? await this.memoryService.searchTasks(
          employeeId,
          user.id,
          keyword,
          page,
          pageSize,
          threadId,
        )
      : await this.memoryService.listTasks(
          employeeId,
          user.id,
          page,
          pageSize,
          threadId,
        );
    return {
      data: result.data.map(toMemoryDto),
      total: result.total,
      page,
      pageSize,
    };
  }

  @Post("employees/:id/memories/task")
  @WriteGuard("memory", { scope: "authenticated" })
  @ApiOperation({ summary: "写一条线程级 TTL 任务记忆（仅本人线程）" })
  @ApiCreatedResponse({ type: MemoryResponseDto })
  async createTask(
    @Param("id", ParseUuidShapePipe) employeeId: string,
    @Body() dto: CreateTaskMemoryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<MemoryResponseDto> {
    // threadId 只从 body 取，归属在 service 用 JWT user.id 校验；
    // 调用方无法注入 user_id / owner_user_id（DTO 未声明，forbidNonWhitelisted 400）。
    return toMemoryDto(
      await this.memoryService.createTask(
        {
          employeeId,
          userId: user.id,
          isAdmin: user.role === UserRole.ADMIN,
          threadId: dto.threadId,
          content: dto.content,
          sensitivity: dto.sensitivity,
          ttlSeconds: dto.ttlSeconds,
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

  /* ───────────────────── R40-S3：私人记忆编辑 / 经验条目 ───────────────────── */

  @Patch("memories/:id")
  @WriteGuard("memory", { scope: "ownership" })
  @ApiOperation({ summary: "修改本人私人记忆（非本人 / 非 private 统一 404）" })
  @ApiParam({ name: "id", format: "uuid" })
  @ApiOkResponse({ type: MemoryResponseDto })
  @ApiNotFoundResponse({ description: "记忆不存在或无权修改" })
  async updatePrivate(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdatePrivateMemoryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<MemoryResponseDto> {
    const row = await this.memoryService.updatePrivate(id, user.id, dto, user);
    return {
      id: row.id,
      employeeId: row.employeeId,
      scope: row.scope,
      content: row.content,
      sensitivity: row.sensitivity,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      kind: row.kind,
      outcome: row.outcome,
      tags: row.tags,
      ttlAt: null,
    };
  }

  @Get("memory/experiences")
  @ApiOperation({
    summary:
      "经验条目分页检索（ADMIN 或 active grant；q/outcome/tags 可选收窄）",
  })
  @ApiOkResponse({ type: ExperiencePageDto })
  async listExperiences(
    @Query() query: ListExperiencesQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<ExperiencePageDto> {
    const page = await this.episodeService.listExperiences(
      query.employeeId,
      user.id,
      user.role === UserRole.ADMIN,
      { q: query.q, outcome: query.outcome, tags: query.tags },
      query.page,
      query.pageSize,
    );
    return {
      data: page.data.map(toExperienceDto),
      total: page.total,
      page: page.page,
      pageSize: page.pageSize,
    };
  }

  @Post("memory/experiences")
  @WriteGuard("memory", { scope: "authenticated" })
  @ApiOperation({ summary: "手动沉淀一条经验条目（ADMIN 或 active grant）" })
  @ApiCreatedResponse({ type: ExperienceResponseDto })
  @ApiForbiddenResponse({ description: "无该员工写权限" })
  async createExperience(
    @Body() dto: CreateExperienceDto,
    @CurrentUser() user: AuthUser,
  ): Promise<ExperienceResponseDto> {
    const row = await this.episodeService.createExperience(
      {
        employeeId: dto.employeeId,
        content: dto.content,
        tags: dto.tags,
        outcome: dto.outcome,
      },
      user,
    );
    return toExperienceDto(row);
  }
}
