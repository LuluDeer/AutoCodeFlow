import { Body, Controller, HttpCode, Post, UseGuards } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { ChunkInspectorService } from "./chunk-inspector.service";
import {
  InspectKbRetrievalDto,
  InspectKbRetrievalResultDto,
} from "./dto/chunk-inspector.dto";

/**
 * 交互式 RAG 分块与重排检视控制器（`POST /api/kb-retrieval/inspect`）。
 *
 * 鉴权与权限收口：
 * - 路由层由全局 `JwtAuthGuard` + `RolesGuard` 放行 `ADMIN` / `USER`；
 * - 服务层严格执行与 `KbRetrievalService` 同源的文档可见性与项目成员 RBAC 过滤；
 * - 非管理员访问 `confidential` 敏感级文档时自动脱敏遮罩片段，绝不泄露机密原文。
 */
@ApiTags("KB Retrieval")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("kb-retrieval")
export class ChunkInspectorController {
  constructor(private readonly inspector: ChunkInspectorService) {}

  @Post("inspect")
  @HttpCode(200)
  @ApiOperation({
    summary: "交互式检视知识库分块检索与重排得分明细",
    description:
      "返回归一化分词、向量/词法融合或词法回退模式、候选分块命中词、各维度得分（vectorScore / lexicalScore / freshnessMultiplier / sensitivityMultiplier）及机密脱敏状态。",
  })
  @ApiOkResponse({ type: InspectKbRetrievalResultDto })
  @ApiBadRequestResponse({ description: "KB_RETRIEVAL_INVALID_QUERY" })
  inspect(
    @CurrentUser() user: AuthUser,
    @Body() dto: InspectKbRetrievalDto,
  ): Promise<InspectKbRetrievalResultDto> {
    return this.inspector.inspect(user, dto);
  }
}
