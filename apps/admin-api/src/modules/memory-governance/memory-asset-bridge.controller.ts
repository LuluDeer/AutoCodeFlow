import {
  Body,
  Controller,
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

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  CreateSessionFeedbackDto,
  ListSessionFeedbackQueryDto,
  PromoteMemoryToKbDto,
  PromoteMemoryToKbResultDto,
  ProposeSopAmendmentDto,
  SessionFeedbackListDto,
  SessionFeedbackReflectResultDto,
  SopAmendmentProposalDto,
} from "./dto/memory-asset-bridge.dto";
import { MemoryAssetBridgeService } from "./memory-asset-bridge.service";

/**
 * W46-7（MA-F4）：会话纠偏反馈入口（普通登录用户自助面）。
 *
 * 与管理面升格控制器独立拆类，严格遵守仓内鉴权矩阵纪律：
 *  - 不挂 `@Roles`，写端点使用 `@WriteGuard("agent-session", { scope: "authenticated" })`，
 *    绝不与 `@Roles` 共存；
 *  - 读端点走 JWT 登录态并在服务层按 viewer 身份隔离（普通用户仅看本人反馈，ADMIN 看全局）。
 */
@ApiTags("Memory Governance")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("memory-governance/session-feedback")
export class SessionFeedbackController {
  constructor(private readonly bridge: MemoryAssetBridgeService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @WriteGuard("agent-session", { scope: "authenticated" })
  @ApiOperation({
    summary: "提交会话纠偏反馈并自动提炼待审经验候选",
    description:
      "记录用户对会话/轮次的反馈与纠偏说明；填写纠偏内容且会话未被按源遗忘排除时，自动生成一条待审经验记忆供管理员审阅。",
  })
  @ApiCreatedResponse({ type: SessionFeedbackReflectResultDto })
  createFeedback(
    @Body() dto: CreateSessionFeedbackDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionFeedbackReflectResultDto> {
    return this.bridge.recordSessionFeedbackAndReflect(
      dto.sessionId,
      {
        turnSeq: dto.turnSeq,
        rating: dto.rating,
        correctionText: dto.correctionText,
        employeeId: dto.employeeId,
      },
      user,
    );
  }

  @Get()
  @ApiOperation({
    summary: "查询会话纠偏反馈列表",
    description:
      "管理员可查看全局或指定会话的纠偏反馈；普通用户仅可查看本人提交的反馈记录。",
  })
  @ApiOkResponse({ type: SessionFeedbackListDto })
  listFeedback(
    @Query() query: ListSessionFeedbackQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionFeedbackListDto> {
    return this.bridge.listSessionFeedback(query, user);
  }
}

/**
 * W46-7（MA-F4）：记忆资产升格与 SOP 修订建议管理面。
 *
 * 类级 `@Roles(UserRole.ADMIN)`：升格为团队知识库文档与生成 SOP 修订建议均属跨员工治理动作，
 * 仅管理员可执行；不挂 `@WriteGuard`（`@Roles` 与 `@WriteGuard` 不共存）。
 */
@ApiTags("Memory Governance")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("memory-governance")
export class MemoryAssetBridgeController {
  constructor(private readonly bridge: MemoryAssetBridgeService) {}

  @Post(":id/promote-to-kb")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "将已审核经验记忆升格为正式知识库文档",
    description:
      "校验记忆处于已批准活跃状态且非私密/敏感未授权升格，创建带 source_memory_ids 血缘的知识库文档并触发分块同步。",
  })
  @ApiOkResponse({ type: PromoteMemoryToKbResultDto })
  promoteToKb(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: PromoteMemoryToKbDto,
    @CurrentUser() user: AuthUser,
  ): Promise<PromoteMemoryToKbResultDto> {
    return this.bridge.promoteMemoryToKb(id, dto, user);
  }

  @Post(":id/propose-sop-amendment")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "基于已审核经验生成 SOP 修订建议预览",
    description:
      "读取目标 SOP 与经验正文，生成结构化修订补丁与 unified diff 预览；绝不自动修改或发布 SOP。",
  })
  @ApiOkResponse({ type: SopAmendmentProposalDto })
  proposeSopAmendment(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: ProposeSopAmendmentDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SopAmendmentProposalDto> {
    return this.bridge.proposeSopAmendmentFromMemory(id, dto, user);
  }
}
