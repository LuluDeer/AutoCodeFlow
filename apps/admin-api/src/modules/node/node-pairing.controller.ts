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
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import {
  ApproveNodePairingDto,
  ApproveNodeSurfaceDto,
  CreateNodePairingRequestDto,
  DeclareNodeSurfaceDto,
  ListNodePairingRequestsQueryDto,
  NodeCommandSurfaceResponseDto,
  NodePairingApproveResponseDto,
  NodePairingRequestViewDto,
  NodePairingSubmitResponseDto,
  RejectNodePairingDto,
} from "./dto/node-pairing.dto";
import { NodePairingService } from "./node-pairing.service";

/**
 * 个人节点两阶段配对审批与命令面零漂移治理控制器（路由前缀 `/api/nodes`）。
 *
 * ## 路由注册顺序（硬约束）
 * 本控制器在 `NodeModule` 中注册于 `NodeController` **之前**，且控制器内部所有静态路径
 * `pairing-requests` 全部声明在 `:id/...` 动态路径之前，确保 `/nodes/pairing-requests`
 * 永远不会被任何 `:id` 参数路由遮蔽。
 *
 * ## 鉴权口径
 * - 类级 `@UseGuards(JwtAuthGuard)`，不开放任何 `@Public()` 端点；
 * - 写端点统一声明 `@WriteGuard(..., { scope: "authenticated" })`（与 `NodeController`
 *   的 register / heartbeat / offline 保持完全一致口径，不与 `@Roles` 并挂），
 *   真正的属主 / ADMIN 校验在 `NodePairingService` 的查询与条件写谓词中强制执行
 *   （非属主非管理员统一回 422 `RELATED_RESOURCE_NOT_FOUND`，不泄露他人设备或申请存在性）。
 */
@ApiTags("Node Governance")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("nodes")
export class NodePairingController {
  constructor(private readonly pairingService: NodePairingService) {}

  // ── 静态路径：pairing-requests（必须在所有 :id 路由之前）──────────────────

  @Get("pairing-requests")
  @ApiOperation({
    summary: "查询节点设备配对请求（普通用户仅本人，ADMIN 查看全部）",
  })
  @ApiOkResponse({ type: [NodePairingRequestViewDto] })
  async listPairingRequests(
    @Query() query: ListNodePairingRequestsQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<NodePairingRequestViewDto[]> {
    return this.pairingService.listPairingRequests(user, query);
  }

  @Post("pairing-requests")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("node-pairing", { scope: "authenticated" })
  @ApiOperation({
    summary:
      "提交或滑动续期设备配对请求（5 分钟滑动 TTL；公钥摘要变化自动取代前序 pending）",
  })
  @ApiBadRequestResponse({
    description: "VALIDATION_FAILED：设备参数、公钥摘要或命令名非法",
  })
  @ApiOkResponse({ type: NodePairingSubmitResponseDto })
  async submitPairingRequest(
    @Body() dto: CreateNodePairingRequestDto,
    @CurrentUser() user: AuthUser,
  ): Promise<NodePairingSubmitResponseDto> {
    return this.pairingService.submitPairingRequest(user, dto);
  }

  @Post("pairing-requests/:id/approve")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("node-pairing", { scope: "authenticated" })
  @ApiOperation({
    summary: "审批通过设备配对申请并固化初始放行命令子集（属主本人或 ADMIN）",
  })
  @ApiBadRequestResponse({
    description: "VALIDATION_FAILED：申请已过期、状态不可审批或命令子集非法",
  })
  @ApiConflictResponse({
    description: "RESOURCE_EXISTS：设备指纹已归属其他用户",
  })
  @ApiUnprocessableEntityResponse({
    description: "RELATED_RESOURCE_NOT_FOUND：配对申请不存在或无权访问",
  })
  @ApiOkResponse({ type: NodePairingApproveResponseDto })
  async approvePairingRequest(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: ApproveNodePairingDto,
    @CurrentUser() user: AuthUser,
  ): Promise<NodePairingApproveResponseDto> {
    return this.pairingService.approvePairingRequest(id, user, dto);
  }

  @Post("pairing-requests/:id/reject")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("node-pairing", { scope: "authenticated" })
  @ApiOperation({ summary: "拒绝设备配对申请（属主本人或 ADMIN）" })
  @ApiBadRequestResponse({
    description: "VALIDATION_FAILED：申请已过期或状态不可拒绝",
  })
  @ApiUnprocessableEntityResponse({
    description: "RELATED_RESOURCE_NOT_FOUND：配对申请不存在或无权访问",
  })
  @ApiOkResponse({ type: NodePairingRequestViewDto })
  async rejectPairingRequest(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: RejectNodePairingDto,
    @CurrentUser() user: AuthUser,
  ): Promise<NodePairingRequestViewDto> {
    return this.pairingService.rejectPairingRequest(id, user, dto);
  }

  // ── 动态路径：:id 节点命令面治理 ──────────────────────────────────────────

  @Get(":id/surface")
  @ApiOperation({
    summary: "查看节点命令面与三方交集生效命令（属主本人或 ADMIN）",
  })
  @ApiUnprocessableEntityResponse({
    description: "RELATED_RESOURCE_NOT_FOUND：节点不存在或无权访问",
  })
  @ApiOkResponse({ type: NodeCommandSurfaceResponseDto })
  async getCommandSurface(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<NodeCommandSurfaceResponseDto> {
    return this.pairingService.getCommandSurface(id, user);
  }

  @Post(":id/declare-surface")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("node-surface", { scope: "authenticated" })
  @ApiOperation({
    summary:
      "上报桌面升级后的完整命令面（仅新增命令进入 pending，已批命令不中断）",
  })
  @ApiBadRequestResponse({
    description: "VALIDATION_FAILED：命令名非法或节点状态不允许申报",
  })
  @ApiUnprocessableEntityResponse({
    description: "RELATED_RESOURCE_NOT_FOUND：节点不存在或无权访问",
  })
  @ApiOkResponse({ type: NodeCommandSurfaceResponseDto })
  async declareCommandSurface(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: DeclareNodeSurfaceDto,
    @CurrentUser() user: AuthUser,
  ): Promise<NodeCommandSurfaceResponseDto> {
    return this.pairingService.declareCommandSurface(id, user, dto);
  }

  @Post(":id/approve-surface")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("node-surface", { scope: "authenticated" })
  @ApiOperation({
    summary:
      "审批/拒绝待决命令子集或回收已批命令，并返回严格三方交集 effectiveCommands（属主本人或 ADMIN）",
  })
  @ApiBadRequestResponse({
    description: "VALIDATION_FAILED：命令决策冲突、包含未声明命令或节点已吊销",
  })
  @ApiUnprocessableEntityResponse({
    description: "RELATED_RESOURCE_NOT_FOUND：节点不存在或无权访问",
  })
  @ApiOkResponse({ type: NodeCommandSurfaceResponseDto })
  async approveCommandSurface(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: ApproveNodeSurfaceDto,
    @CurrentUser() user: AuthUser,
  ): Promise<NodeCommandSurfaceResponseDto> {
    return this.pairingService.approveCommandSurface(id, user, dto);
  }
}
