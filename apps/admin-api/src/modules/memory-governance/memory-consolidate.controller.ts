import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";

import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { UserRole } from "../users/entities/user.entity";
import { RunMemoryConsolidateDto } from "./dto/memory-consolidate.dto";
import { MemoryConsolidateService } from "./memory-consolidate.service";

/**
 * Wave 19 · W19-memory-consolidate · 记忆衰减 / 自动整合 / 归档端点。
 *
 * ## 授权形态（W39-1 收权，与 `MemoryGovernanceController` 同口径）
 *
 * 类级 `@Roles(UserRole.ADMIN)`：`POST /run` 会按阈值批量降权、归档、合并任意
 * 员工的记忆，`GET /status` 回的是全局阈值与上次运行结果——两者都是运营视角，
 * 没有普通用户自助语义，不留「仅登录」的读端点。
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
  constructor(private readonly service: MemoryConsolidateService) {}

  @Post("run")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "运行记忆衰减、自动整合与归档",
    description:
      "确定性执行 decay → 低 vitality 归档 → 超 maxActiveAtoms 近重复合并 → 低 confidence 闲置 GC；dryRun 为真时只预览不写库。",
  })
  run(@Body() dto: RunMemoryConsolidateDto) {
    return this.service.consolidate({ dryRun: dto?.dryRun === true });
  }

  @Get("status")
  @ApiOperation({
    summary: "记忆整合配置与上次结果",
    description: "返回当前生效阈值配置与本实例上一次 consolidate 的结果。",
  })
  getStatus() {
    return this.service.getStatus();
  }
}
