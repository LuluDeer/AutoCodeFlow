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
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { RunMemoryConsolidateDto } from "./dto/memory-consolidate.dto";
import { MemoryConsolidateService } from "./memory-consolidate.service";

/**
 * Wave 19 · W19-memory-consolidate · 记忆衰减 / 自动整合 / 归档端点。
 *
 * 权限照既有 memory-governance controller：类级 JwtAuthGuard，写端点
 * `@WriteGuard("memory-governance", { scope: "authenticated" })`；
 * GET /status 只要求登录。
 */
@ApiTags("Memory Governance")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("memory-governance/consolidate")
export class MemoryConsolidateController {
  constructor(private readonly service: MemoryConsolidateService) {}

  @Post("run")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("memory-governance", { scope: "authenticated" })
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
