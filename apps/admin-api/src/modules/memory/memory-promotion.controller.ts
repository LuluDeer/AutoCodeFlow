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
import { PageQueryDto } from "../../common/dto/pagination.dto";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { UserRole } from "../users/entities/user.entity";
import {
  ListMemoryPromotionsQueryDto,
  MemoryPromotionApproveResponseDto,
  MemoryPromotionDecisionDto,
  MemoryPromotionListDto,
  MemoryPromotionRejectResponseDto,
  MemoryPromotionRequestResponseDto,
  PromoteMemoryDto,
  TeamMemoryPageDto,
  TeamMemoryResponseDto,
} from "./dto/memory-promotion.dto";
import {
  MemoryPromotionService,
  PromotionRow,
} from "./memory-promotion.service";
import { MemoryService, TeamMemoryRow } from "./memory.service";

function toTeamMemoryDto(row: TeamMemoryRow): TeamMemoryResponseDto {
  return {
    id: row.id,
    employeeId: row.employeeId,
    scope: row.scope,
    content: row.content,
    sensitivity: row.sensitivity,
    createdAt: row.createdAt,
    promotedFrom: row.promotedFrom,
  };
}

function toPromotionDto(row: PromotionRow): MemoryPromotionRequestResponseDto {
  return {
    id: row.id,
    memoryId: row.memoryId,
    employeeId: row.employeeId,
    requesterUserId: row.requesterUserId,
    teamId: row.teamId,
    status: row.status,
    reason: row.reason,
    decisionNote: row.decisionNote,
    decidedAt: row.decidedAt,
    decidedBy: row.decidedBy,
    promotedMemoryId: row.promotedMemoryId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * 团队记忆升格面（R355 §2.1 A-2/A-3）。
 *
 * 独立 controller 而不是塞进 `MemoryController`：后者是 D-41 private 域
 * 「仅本人、无角色旁路」的既有契约，其路由/审计断言按三个 handler 穷举；
 * 本控制器把团队读面（ADMIN 或 grant）与 ADMIN 审批面分开表达，避免把
 * private 域的授权模型说成「混用」。
 *
 * 全局 JwtAuthGuard + RolesGuard 已由 AppModule 注册；ADMIN 端点用 @Roles
 * 声明，写端点用 @WriteGuard 显式登记授权形态。
 */
@ApiTags("Memory")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller()
export class MemoryPromotionController {
  constructor(
    private readonly memoryService: MemoryService,
    private readonly promotionService: MemoryPromotionService,
  ) {}

  @Get("employees/:id/memories/team")
  @ApiOperation({
    summary: "团队记忆列表（ADMIN 或该员工 active grant 持有者）",
  })
  @ApiOkResponse({ type: TeamMemoryPageDto })
  async listTeam(
    @Param("id", ParseUuidShapePipe) employeeId: string,
    @Query() query: PageQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<TeamMemoryPageDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const result = await this.memoryService.listTeam(
      employeeId,
      user.id,
      user.role === UserRole.ADMIN,
      page,
      pageSize,
    );
    return {
      data: result.data.map(toTeamMemoryDto),
      total: result.total,
      page,
      pageSize,
    };
  }

  @Post("employees/:id/memories/:memoryId/promote")
  @WriteGuard("memory", { scope: "authenticated" })
  @ApiOperation({ summary: "申请把自己的私人记忆升格为团队记忆" })
  @ApiCreatedResponse({ type: MemoryPromotionRequestResponseDto })
  async promote(
    @Param("id", ParseUuidShapePipe) employeeId: string,
    @Param("memoryId", ParseUuidShapePipe) memoryId: string,
    @Body() dto: PromoteMemoryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<MemoryPromotionRequestResponseDto> {
    return toPromotionDto(
      await this.promotionService.requestPromotion(
        employeeId,
        memoryId,
        user,
        dto.reason,
      ),
    );
  }

  @Get("employees/:id/memory-promotions")
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "ADMIN 查看某员工的升格申请队列" })
  @ApiOkResponse({ type: MemoryPromotionListDto })
  async listPromotions(
    @Param("id", ParseUuidShapePipe) employeeId: string,
    @Query() query: ListMemoryPromotionsQueryDto,
  ): Promise<MemoryPromotionListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const result = await this.promotionService.listPromotions(
      employeeId,
      query.status,
      page,
      pageSize,
    );
    return {
      data: result.data.map((row) => ({
        ...toPromotionDto(row),
        requesterUsername: row.requesterUsername,
        memoryContent: row.memoryContent,
        memorySensitivity: row.memorySensitivity,
      })),
      total: result.total,
      page,
      pageSize,
    };
  }

  @Post("employees/:id/memory-promotions/:requestId/approve")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "ADMIN 批准升格并生成团队记忆" })
  @ApiOkResponse({ type: MemoryPromotionApproveResponseDto })
  async approve(
    @Param("id", ParseUuidShapePipe) employeeId: string,
    @Param("requestId", ParseUuidShapePipe) requestId: string,
    @Body() dto: MemoryPromotionDecisionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<MemoryPromotionApproveResponseDto> {
    return this.promotionService.approve(
      employeeId,
      requestId,
      user,
      dto.decisionNote,
    );
  }

  @Post("employees/:id/memory-promotions/:requestId/reject")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "ADMIN 拒绝升格申请（不生成团队记忆）" })
  @ApiOkResponse({ type: MemoryPromotionRejectResponseDto })
  async reject(
    @Param("id", ParseUuidShapePipe) employeeId: string,
    @Param("requestId", ParseUuidShapePipe) requestId: string,
    @Body() dto: MemoryPromotionDecisionDto,
    @CurrentUser() user: AuthUser,
  ): Promise<MemoryPromotionRejectResponseDto> {
    return this.promotionService.reject(
      employeeId,
      requestId,
      user,
      dto.decisionNote,
    );
  }
}
