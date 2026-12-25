import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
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

import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { Roles } from "../../../common/decorators/roles.decorator";
import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import { SessionArchiveService } from "./session-archive.service";
import {
  CreateEmployeeSessionArchiveDto,
  EmployeeSessionArchiveDto,
  EmployeeSessionArchiveListDto,
  ListEmployeeSessionArchivesQueryDto,
} from "./dto/session-archive.dto";

/**
 * P1.5 · 会话归档读写入口。
 *
 * 类级 JwtAuthGuard + @Roles(ADMIN, USER)：任何登录用户都可归档自己的线程、
 * 读自己的归档；ADMIN 越过属主约束。细粒度归属判定全部在 service（不存在
 * 与无权统一 404），controller 不自行判权、不造新 guard。
 */
@ApiTags("EmployeeSessionArchive")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("employee-session-archives")
export class SessionArchiveController {
  constructor(private readonly archives: SessionArchiveService) {}

  @Post()
  @ApiOperation({ summary: "归档一个数字员工会话线程（一个线程只归档一次）" })
  @ApiCreatedResponse({ type: EmployeeSessionArchiveDto })
  create(
    @Body() dto: CreateEmployeeSessionArchiveDto,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeSessionArchiveDto> {
    return this.archives.create(dto, user);
  }

  @Get()
  @ApiOperation({
    summary: "归档列表（仅本人；ADMIN 可全量，按 employeeId 过滤）",
  })
  @ApiOkResponse({ type: EmployeeSessionArchiveListDto })
  list(
    @Query() query: ListEmployeeSessionArchivesQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeSessionArchiveListDto> {
    return this.archives.list(query, user);
  }

  @Get(":id")
  @ApiOperation({ summary: "归档详情（仅 owner / ADMIN，其他 404）" })
  @ApiOkResponse({ type: EmployeeSessionArchiveDto })
  findOne(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeSessionArchiveDto> {
    return this.archives.findOne(id, user);
  }

  @Delete(":id")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "取消归档（删除归档记录，线程恢复为未归档）" })
  @ApiOkResponse({ type: EmployeeSessionArchiveDto })
  remove(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<EmployeeSessionArchiveDto> {
    return this.archives.remove(id, user);
  }
}
