import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";

import { AppError } from "../../common/errors/app-error";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  ListMemoryConsolidationRevisionsQueryDto,
  RunMemoryConsolidateDto,
} from "./dto/memory-consolidate.dto";
import { MemoryConsolidateService } from "./memory-consolidate.service";
import {
  MemoryConsolidationRevisionService,
  type MemoryConsolidationRollbackActor,
} from "./memory-consolidation-revision.service";

function extractActor(
  user?: RequestUser | null,
): MemoryConsolidationRollbackActor {
  if (!user) return { userId: null, username: null };
  if (isApiKeyUser(user)) {
    return {
      userId: typeof user.userId === "number" ? user.userId : null,
      username: user.keyPrefix ? `apikey:${user.keyPrefix}` : null,
    };
  }
  return {
    userId: typeof user.id === "number" ? user.id : null,
    username: typeof user.username === "string" ? user.username : null,
  };
}

/**
 * Wave 19 · W19-memory-consolidate · 记忆衰减 / 自动整合 / 归档与版本修订回滚端点。
 *
 * ## 授权形态（W39-1 收权，与 `MemoryGovernanceController` 同口径）
 *
 * 类级 `@Roles(UserRole.ADMIN)`：`POST /run` 会按阈值批量降权、归档、合并任意
 * 员工的记忆，`GET /status` / `GET /revisions` / `GET /revisions/:id/diff`
 * 回的是全局阈值、历史修订与记忆内容预览，`POST /revisions/:id/rollback` 会原子
 * 恢复跨员工记忆行——全部是管理员运营视角，不留「仅登录」的读端点。
 *
 * 角色门控与写声明**不共存**（`route-authz-matrix` 判据 (2)），故不再挂
 * `@WriteGuard`。
 */
@ApiTags("Memory Governance")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("memory-governance/consolidate")
export class MemoryConsolidateController {
  constructor(
    private readonly service: MemoryConsolidateService,
    @Optional()
    private readonly revisionService?: MemoryConsolidationRevisionService,
  ) {}

  @Post("run")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "运行记忆衰减、自动整合与归档",
    description:
      "确定性执行 decay → 低 vitality 归档 → 超 maxActiveAtoms 近重复合并 → 低 confidence 闲置 GC；dryRun 为真时只预览不写库，非 dryRun 自动记录可回滚修订。",
  })
  run(@Body() dto: RunMemoryConsolidateDto, @CurrentUser() user?: RequestUser) {
    const dryRun = dto?.dryRun === true;
    if (!user) {
      return this.service.consolidate({ dryRun });
    }
    const actor = extractActor(user);
    return this.service.consolidate({
      dryRun,
      triggerMode: "manual",
      actorUserId: actor.userId,
      actorUsername: actor.username,
    });
  }

  @Get("status")
  @ApiOperation({
    summary: "记忆整合配置与上次结果",
    description: "返回当前生效阈值配置与本实例上一次 consolidate 的结果。",
  })
  getStatus() {
    return this.service.getStatus();
  }

  @Get("revisions")
  @ApiOperation({
    summary: "分页查询记忆整合修订历史",
    description:
      "按 revisionSeq 倒序返回持久化整合修订列表（摘要、触发来源、操作人、受影响条数与回滚状态）。",
  })
  listRevisions(@Query() query: ListMemoryConsolidationRevisionsQueryDto) {
    return this.getRevisionService().listRevisions(query);
  }

  @Get("revisions/:id/diff")
  @ApiOperation({
    summary: "查看单次整合修订的变更前/后 Diff",
    description:
      "按 merged / decayed / archived / gc 四类分组返回受影响记忆的变更前后快照。",
  })
  getRevisionDiff(@Param("id", ParseUuidShapePipe) id: string) {
    return this.getRevisionService().getRevisionDiff(id);
  }

  @Post("revisions/:id/rollback")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "事务内原子回滚单次整合修订",
    description:
      "将本修订涉及的所有记忆行原子恢复至变更前状态，并标记回滚时间与操作人；已回滚的修订重复调用返回 409 Conflict。",
  })
  rollbackRevision(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user?: RequestUser,
  ) {
    return this.getRevisionService().rollbackRevision(id, extractActor(user));
  }

  private getRevisionService(): MemoryConsolidationRevisionService {
    if (!this.revisionService) {
      throw new AppError("STATUS_SERVICE_UNAVAILABLE", {
        detail: "Memory consolidation revision service is not configured",
      });
    }
    return this.revisionService;
  }
}
