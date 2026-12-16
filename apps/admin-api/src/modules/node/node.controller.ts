import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  BindNodeExecutorDto,
  NodeHeartbeatDto,
  RegisterPersonalNodeDto,
} from "./dto/node.dto";
import { NodeResponseDto, toNodeDto } from "./dto/node-response.dto";
import { NodeService } from "./node.service";

/**
 * Phase 1 切片 4a：节点（设备 / 工位）管理面。路由前缀 `/api/nodes`。
 *
 * 鉴权口径与 employee.controller.ts 一致：类级 `JwtAuthGuard`；用户面端点
 * 任意已登录用户，管理面写端点 `@Roles(UserRole.ADMIN)`。不自造 guard。
 *
 * 写面声明说明：
 *  - register / heartbeat / offline 的授权形态是「已登录 + service 内归属校验」：
 *    `@WriteGuard('node', { scope: 'authenticated' })` 表示守卫层只要求 JWT，
 *    真正的 owner 校验在条件写 `WHERE owner_user_id = :userId` 里（heartbeat / offline
 *    的 0 行统一 422，不泄露归属）。本仓
 *    A2-B 的 `ownership` scope 是「service 落 `recordOwnershipAssertion` 证据」
 *    的运行时强制面，其端点清单在 `write-guard-coverage.spec.ts` 钉死；本切片
 *    不扩那个面，故按 `authenticated` 显式登记。
 *  - orphaned / revoke 是管理员动作，直接 `@Roles(UserRole.ADMIN)`。
 */
@ApiTags("Node")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller("nodes")
export class NodeController {
  constructor(private readonly nodeService: NodeService) {}

  @Post("register")
  @WriteGuard("node", { scope: "authenticated" })
  @ApiOperation({
    summary: "注册 personal 节点（设备指纹幂等；同 owner 复用并轮换设备令牌）",
  })
  @ApiBadRequestResponse({
    description: "VALIDATION_FAILED：设备/节点参数非法",
  })
  @ApiCreatedResponse({ type: NodeResponseDto })
  async register(
    @Body() dto: RegisterPersonalNodeDto,
    @CurrentUser() user: AuthUser,
  ): Promise<NodeResponseDto> {
    return toNodeDto(await this.nodeService.registerPersonal(user.id, dto));
  }

  @Post(":id/heartbeat")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("node", { scope: "authenticated" })
  @ApiOperation({ summary: "节点心跳（仅 owner；online/offline 可续命）" })
  @ApiUnprocessableEntityResponse({
    description: "RELATED_RESOURCE_NOT_FOUND：节点不存在",
  })
  @ApiOkResponse({ type: NodeResponseDto })
  async heartbeat(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: NodeHeartbeatDto,
    @CurrentUser() user: AuthUser,
  ): Promise<NodeResponseDto> {
    return toNodeDto(
      await this.nodeService.heartbeat(id, user.id, dto?.clientVersion),
    );
  }

  @Post(":id/offline")
  @HttpCode(HttpStatus.OK)
  @WriteGuard("node", { scope: "authenticated" })
  @ApiOperation({
    summary:
      "节点主动下线（仅 owner；online→offline 幂等，不改归属与心跳时间）",
  })
  @ApiUnprocessableEntityResponse({
    description: "RELATED_RESOURCE_NOT_FOUND：节点不存在",
  })
  @ApiOkResponse({ type: NodeResponseDto })
  async markOffline(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<NodeResponseDto> {
    return toNodeDto(await this.nodeService.markOfflineForOwner(id, user.id));
  }

  @Post(":id/executor")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "把 personal 节点绑定到执行器（ADMIN；同一执行器只允许一个节点）",
  })
  @ApiBadRequestResponse({ description: "VALIDATION_FAILED：绑定参数非法" })
  @ApiConflictResponse({
    description: "RESOURCE_EXISTS：节点或执行器已被占用",
  })
  @ApiUnprocessableEntityResponse({
    description: "RELATED_RESOURCE_NOT_FOUND：节点或执行器不存在",
  })
  @ApiOkResponse({ type: NodeResponseDto })
  async bindExecutor(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: BindNodeExecutorDto,
    @CurrentUser() user: AuthUser,
  ): Promise<NodeResponseDto> {
    return toNodeDto(
      await this.nodeService.bindExecutor(id, dto.executorId, user),
    );
  }

  @Delete(":id/executor")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "解绑 personal 节点的执行器（ADMIN；幂等）" })
  @ApiUnprocessableEntityResponse({
    description: "RELATED_RESOURCE_NOT_FOUND：节点或执行器不存在",
  })
  @ApiOkResponse({ type: NodeResponseDto })
  async unbindExecutor(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<NodeResponseDto> {
    return toNodeDto(await this.nodeService.unbindExecutor(id, user));
  }

  @Get("mine")
  @ApiOperation({ summary: "当前用户的节点列表（含历史状态）" })
  @ApiOkResponse({ type: [NodeResponseDto] })
  async listMine(@CurrentUser() user: AuthUser): Promise<NodeResponseDto[]> {
    const nodes = await this.nodeService.listMine(user.id);
    return nodes.map(toNodeDto);
  }

  @Get()
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: "全部节点列表（ADMIN）" })
  @ApiOkResponse({ type: [NodeResponseDto] })
  async listAll(): Promise<NodeResponseDto[]> {
    const nodes = await this.nodeService.listAll();
    return nodes.map(toNodeDto);
  }

  @Post(":id/orphaned")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "标记节点 orphaned（ADMIN；停止派发新任务）" })
  @ApiUnprocessableEntityResponse({
    description: "RELATED_RESOURCE_NOT_FOUND：节点不存在",
  })
  @ApiOkResponse({ type: NodeResponseDto })
  async markOrphaned(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<NodeResponseDto> {
    return toNodeDto(await this.nodeService.markOrphaned(id));
  }

  @Post(":id/revoke")
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "吊销节点（ADMIN；revoked 不可恢复）" })
  @ApiUnprocessableEntityResponse({
    description: "RELATED_RESOURCE_NOT_FOUND：节点不存在",
  })
  @ApiOkResponse({ type: NodeResponseDto })
  async revoke(
    @Param("id", ParseUuidShapePipe) id: string,
  ): Promise<NodeResponseDto> {
    return toNodeDto(await this.nodeService.revoke(id));
  }
}
