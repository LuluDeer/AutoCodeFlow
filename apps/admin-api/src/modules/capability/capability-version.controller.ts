import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  CapabilityVersionService,
  type CapabilityVersionActor,
} from "./capability-version.service";
import {
  CapabilityRollbackResultDto,
  CapabilityVersionListDto,
  CapabilityVersionViewDto,
  ListCapabilityVersionsQueryDto,
  PublishCapabilityVersionDto,
  RollbackCapabilityDto,
  YankCapabilityVersionDto,
} from "./dto/capability-version.dto";

/**
 * R39 / 技能市场 P0-2：发布物版本历史端点（管理台，全部走全局 JwtAuthGuard）。
 *
 *  GET  /api/capabilities/:id/versions                     版本历史（JWT 可读；缺省只看在架版本）
 *  POST /api/capabilities/:id/publish                      发布当前声明为不可变版本（ADMIN）
 *  POST /api/capabilities/:id/versions/:version/yank       撤下某版本（ADMIN，已撤再撤幂等）
 *  POST /api/capabilities/:id/rollback                     回滚到某个历史版本（ADMIN）
 *
 * 写端点一律 @Roles(ADMIN)：发布/撤下/回滚是"改所有人正在用的东西"，不是配置自己的
 * 副本（那件事是 P0-4 的安装，走安装端点，与这里的分工刻意分明）。
 * 读端点走既有 JWT 可读口径（不加 @Roles、不加 @WriteGuard）——route-authz-matrix
 * 会把它归到 `jwt` 形态，禁止同一 handler 上 @Roles 与 @WriteGuard 共存。
 *
 * 路由形态与既有 CapabilityController 不冲突：`:key`/`resolve`/`:key/dump` 的段数
 * 与本控制器的 `:id/versions`、`:id/publish`、`:id/rollback` 均不同。
 */
@ApiTags("Capabilities")
@ApiBearerAuth("JWT")
@Controller("capabilities")
export class CapabilityVersionController {
  constructor(private readonly svc: CapabilityVersionService) {}

  @Get(":id/versions")
  @ApiOperation({
    summary:
      "列出某能力的版本历史（缺省只看在架版本；includeYanked=true 含已撤）",
  })
  @ApiParam({ name: "id", description: "capability UUID" })
  @ApiQuery({
    name: "includeYanked",
    required: false,
    type: Boolean,
    description: "是否包含已撤下的版本（true/1 视为开启）",
  })
  @ApiOkResponse({
    type: CapabilityVersionListDto,
    description:
      "版本行列表（{ items, total }，按 publishedAt DESC, id DESC）；不含 manifest 全文",
  })
  @ApiResponse({ status: 404, description: "能力不存在" })
  list(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: ListCapabilityVersionsQueryDto,
  ): Promise<CapabilityVersionListDto> {
    return this.svc.list(id, query?.includeYanked === true);
  }

  /**
   * 发布：把能力**当前**的 manifest/scope/source 冻结成一行不可变版本。
   *
   * 201 是"新建了一行版本"，不是"更新了能力行"；同 (capabilityId, version) 再发
   * 一次是 409 CAPABILITY_VERSION_EXISTS（不可原地覆盖），修订必须发新号。
   */
  @Post(":id/publish")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "发布当前声明为不可变版本（ADMIN）" })
  @ApiParam({ name: "id", description: "capability UUID" })
  @ApiResponse({
    status: 201,
    description: "新发布的版本行（contentHash 由服务端按内容现算）",
    type: CapabilityVersionViewDto,
  })
  @ApiResponse({
    status: 409,
    description:
      "该能力下同一版本号已发布（不可原地覆盖）；或发布指针被并发推进（重试即可）",
  })
  @ApiResponse({ status: 404, description: "能力不存在" })
  publish(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: PublishCapabilityVersionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<CapabilityVersionViewDto> {
    return this.svc.publish(id, dto, this.actor(user));
  }

  /**
   * 撤下：软撤，行保留。已撤的再撤是**幂等 200**（返回原行），不是 409。
   */
  @Post(":id/versions/:version/yank")
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  @ApiOperation({ summary: "撤下某个已发布版本（ADMIN；已撤再撤幂等返回）" })
  @ApiParam({ name: "id", description: "capability UUID" })
  @ApiParam({ name: "version", description: "版本号（如 1.2.0）" })
  @ApiOkResponse({
    type: CapabilityVersionViewDto,
    description:
      "撤下后的版本行（yankedAt 非空）；撤的是当前发布版时指针已移到最近未撤版本或置 NULL",
  })
  @ApiResponse({ status: 404, description: "能力或该版本不存在" })
  yank(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("version") version: string,
    @Body() dto: YankCapabilityVersionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<CapabilityVersionViewDto> {
    return this.svc.yank(id, version, dto, this.actor(user));
  }

  /**
   * 回滚：一条 UPDATE 把目标版本那份快照整份写回能力行（六列同时换）。
   *
   * 404 = 没有这个版本；409 CAPABILITY_VERSION_YANKED = 目标已撤；
   * 409 CAPABILITY_ROLLBACK_CONFLICT = 读后写前内容被别人改过（重试）。
   */
  @Post(":id/rollback")
  @Roles(UserRole.ADMIN)
  @HttpCode(200)
  @ApiOperation({ summary: "回滚到某个历史版本（ADMIN；原子单条 UPDATE）" })
  @ApiParam({ name: "id", description: "capability UUID" })
  @ApiOkResponse({
    type: CapabilityRollbackResultDto,
    description: "回滚后的能力当前行 + 被回滚到的版本行",
  })
  @ApiResponse({ status: 404, description: "能力或目标版本不存在" })
  @ApiResponse({
    status: 409,
    description:
      "目标版本已撤下（CAPABILITY_VERSION_YANKED）或内容已被并发改动（CAPABILITY_ROLLBACK_CONFLICT）",
  })
  rollback(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: RollbackCapabilityDto,
    @CurrentUser() user: AuthUser,
  ): Promise<CapabilityRollbackResultDto> {
    return this.svc.rollback(id, dto, this.actor(user));
  }

  private actor(user: AuthUser): CapabilityVersionActor {
    return { id: user.id, username: user.username };
  }
}
