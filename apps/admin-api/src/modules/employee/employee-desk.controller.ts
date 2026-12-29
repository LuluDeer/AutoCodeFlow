import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Optional,
  Param,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import type { Response } from "express";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { EmployeeDeskService } from "./employee-desk.service";
import { EmployeeDeskReadService } from "./employee-desk-read.service";
import { EmployeeDeskDayService } from "./employee-desk-day.service";
import { EmployeeDayDto } from "./dto/employee-day.dto";
import {
  EmployeeDeskMemoriesQueryDto,
  EmployeeDeskMemoryListDto,
  EmployeeDeskSessionArtifactListDto,
  EmployeeDeskSessionArtifactsQueryDto,
} from "./dto/employee-desk-read.dto";
import { EmployeeGrantRequestService } from "./employee-grant-request.service";
import { EmployeeTaskBoardService } from "./employee-task-board.service";
import { EmployeeFavoriteResponseDto } from "./dto/employee-favorite.dto";
import {
  EmployeeTaskBoardItemDto,
  EmployeeTaskBoardListDto,
  EmployeeTaskBoardQueryDto,
  EmployeeTaskBoardUpsertRequestDto,
} from "./dto/employee-task-board.dto";
import {
  EmployeeDeskListDto,
  EmployeeDeskListQueryDto,
  EmployeeDeskSessionListDto,
  EmployeeDeskSessionStartedDto,
  EmployeeDeskStartSessionRequestDto,
  EmployeeDeskSessionsQueryDto,
} from "./dto/employee-desk.dto";
import {
  EmployeeDirectoryListDto,
  EmployeeDirectoryQueryDto,
  EmployeeGrantRequestCancelDto,
  EmployeeGrantRequestCancelResponseDto,
  EmployeeGrantRequestCreateDto,
  EmployeeGrantRequestMineListDto,
  EmployeeGrantRequestMineQueryDto,
  EmployeeGrantRequestResponseDto,
} from "./dto/employee-grant-request.dto";

/**
 * 员工工位 v1（切片 A）：使用者面向的「我的员工」入口。
 *
 * 路由前缀 `/api/employee-desk`（全局前缀 `api`）。不用 `/employees/desk` 是
 * 为避开 `EmployeeController` 的 `@Get(":id")` 路由吞噬（§2.2 说明）。
 *
 * 鉴权口径与 employee.controller.ts 一致：类级 JwtAuthGuard；`@Roles(ADMIN, USER)`；
 * 经 `@CurrentUser()` 注入当前用户。不自造 guard。
 */
@ApiTags("EmployeeDesk")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("employee-desk")
export class EmployeeDeskController {
  constructor(
    private readonly desk: EmployeeDeskService,
    @Optional()
    private readonly grantRequests?: EmployeeGrantRequestService,
    @Optional()
    private readonly taskBoard?: EmployeeTaskBoardService,
    @Optional()
    private readonly deskRead?: EmployeeDeskReadService,
    @Optional()
    private readonly day?: EmployeeDeskDayService,
  ) {}

  @Get()
  @ApiOperation({ summary: "我的可用员工列表" })
  @ApiOkResponse({ type: EmployeeDeskListDto })
  listDesk(
    @Query() query: EmployeeDeskListQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.desk.listDesk(user, {
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Get("directory")
  @ApiOperation({ summary: "已发布员工目录（含我的申请/授权状态）" })
  @ApiOkResponse({ type: EmployeeDirectoryListDto })
  listDirectory(
    @Query() query: EmployeeDirectoryQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.desk.listDirectory(user, {
      page: query.page,
      pageSize: query.pageSize,
      q: query.q,
    });
  }

  @Put(":employeeId/favorite")
  @ApiOperation({ summary: "收藏员工（幂等）" })
  @ApiOkResponse({ type: EmployeeFavoriteResponseDto })
  favorite(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.desk.favorite(employeeId, user);
  }

  @Delete(":employeeId/favorite")
  @ApiOperation({ summary: "取消收藏员工（幂等）" })
  @ApiOkResponse({ type: EmployeeFavoriteResponseDto })
  unfavorite(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.desk.unfavorite(employeeId, user);
  }

  @Get("access-requests")
  @ApiOperation({ summary: "我的员工授权申请列表" })
  @ApiOkResponse({ type: EmployeeGrantRequestMineListDto })
  listMyAccessRequests(
    @Query() query: EmployeeGrantRequestMineQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.grantRequests!.listMine(user, {
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Post("access-requests/:requestId/cancel")
  @HttpCode(200)
  @ApiOperation({ summary: "撤销本人待审批的授权申请（仅 pending）" })
  @ApiOkResponse({ type: EmployeeGrantRequestCancelResponseDto })
  cancelAccessRequest(
    @Param("requestId", ParseUuidShapePipe) requestId: string,
    @Body() dto: EmployeeGrantRequestCancelDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.grantRequests!.cancel(requestId, dto, user);
  }

  @Post(":employeeId/access-requests")
  @ApiOperation({ summary: "申请开通员工授权" })
  @ApiCreatedResponse({ type: EmployeeGrantRequestResponseDto })
  createAccessRequest(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Body() dto: EmployeeGrantRequestCreateDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.grantRequests!.create(employeeId, dto, user);
  }

  @Post(":employeeId/sessions")
  @ApiOperation({ summary: "以员工身份发起会话" })
  @ApiCreatedResponse({ type: EmployeeDeskSessionStartedDto })
  startSession(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Body() dto: EmployeeDeskStartSessionRequestDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.desk.startSession(employeeId, dto, user);
  }

  @Get(":employeeId/sessions")
  @ApiOperation({ summary: "我的该员工会话历史" })
  @ApiOkResponse({ type: EmployeeDeskSessionListDto })
  listHistory(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Query() query: EmployeeDeskSessionsQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.desk.listHistory(employeeId, user, {
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Get(":employeeId/memories")
  @ApiOperation({
    summary: "本人可见的员工记忆（四域聚合只读面，可按 scope 收窄）",
  })
  @ApiOkResponse({ type: EmployeeDeskMemoryListDto })
  listMemories(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Query() query: EmployeeDeskMemoriesQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.deskRead!.listMemories(employeeId, user, query);
  }

  @Get("sessions/:sessionId/artifacts")
  @ApiOperation({ summary: "本人员工会话的产物列表（只读）" })
  @ApiOkResponse({ type: EmployeeDeskSessionArtifactListDto })
  listSessionArtifacts(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Query() query: EmployeeDeskSessionArtifactsQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.deskRead!.listSessionArtifacts(sessionId, user, {
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Get(":employeeId/task-board")
  @ApiOperation({ summary: "员工工作事实列表" })
  @ApiOkResponse({ type: EmployeeTaskBoardListDto })
  listTaskBoard(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Query() query: EmployeeTaskBoardQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.taskBoard!.list(employeeId, user, {
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  @Get(":employeeId/task-board/:entityType/:entityId")
  @ApiOperation({ summary: "读取单条员工工作事实" })
  @ApiOkResponse({ type: EmployeeTaskBoardItemDto })
  getTaskBoardEntity(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Param("entityType") entityType: string,
    @Param("entityId") entityId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.taskBoard!.getOne(employeeId, entityType, entityId, user);
  }

  @Put(":employeeId/task-board/:entityType/:entityId")
  @ApiOperation({ summary: "新建或更新员工工作事实（乐观锁）" })
  @ApiOkResponse({
    type: EmployeeTaskBoardItemDto,
    description: "更新成功（200；version 在原值上 +1）",
  })
  @ApiCreatedResponse({
    type: EmployeeTaskBoardItemDto,
    description: "新建成功（201；version=1）",
  })
  async upsertTaskBoard(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Param("entityType") entityType: string,
    @Param("entityId") entityId: string,
    @Body() dto: EmployeeTaskBoardUpsertRequestDto,
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) res?: Response,
  ) {
    const result = await this.taskBoard!.upsert(
      employeeId,
      entityType,
      entityId,
      dto,
      user,
    );
    // 契约 §2.1 验收①：新建返回 201；更新返回 200（Nest PUT 默认）。
    if (result.created) res?.status(201);
    return result.row;
  }

  @Get(":employeeId/day")
  @ApiOperation({
    summary: "员工的一天：在岗 / 工作项 / 待审批 / 交付 / 能力健康 / 成本聚合",
  })
  @ApiOkResponse({ type: EmployeeDayDto })
  getDay(
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.day!.getDay(employeeId, user);
  }
}
