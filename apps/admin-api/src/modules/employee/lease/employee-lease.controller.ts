import {
  Body,
  Controller,
  Delete,
  Headers,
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
  ApiNotFoundResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";

import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  CreateEmployeeResourceLeaseDto,
  EmployeeResourceLeaseResponseDto,
  RenewEmployeeResourceLeaseDto,
} from "./dto/employee-lease.dto";
import { EmployeeLeaseService } from "./employee-lease.service";

/**
 * P2-B · 资源租约 HTTP 面（任务书 §4，ADMIN-only）。
 *
 * 鉴权口径与 `employee-decision.controller.ts` 一致：类级 `JwtAuthGuard` +
 * 类级 `@Roles(UserRole.ADMIN)`。**不挂 `@WriteGuard`**——仓库
 * `write-guard-coverage` / `route-authz-matrix` 禁止同一 handler 同时出现
 * `@Roles` 与 `@WriteGuard`（lead 2026-12-14 裁决）。
 */
@ApiTags("EmployeeResourceLeases")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN)
@Controller("employee-resource-leases")
export class EmployeeLeaseController {
  constructor(private readonly leases: EmployeeLeaseService) {}

  @Post()
  @ApiOperation({
    summary:
      "获取资源租约（同 holder 续租；他人持有 409 RESOURCE_LEASE_CONFLICT）",
  })
  @ApiBadRequestResponse({
    description: "VALIDATION_FAILED：resourceKey/holderRunId/ttlSeconds 非法",
  })
  @ApiConflictResponse({
    description: "RESOURCE_LEASE_CONFLICT：他人持有且未过期",
  })
  @ApiCreatedResponse({ type: EmployeeResourceLeaseResponseDto })
  create(
    @Body() dto: CreateEmployeeResourceLeaseDto,
  ): Promise<EmployeeResourceLeaseResponseDto> {
    return this.leases.acquire(
      dto.resourceKey,
      dto.holderRunId,
      dto.ttlSeconds,
      dto.mode,
    );
  }

  @Post(":id/renew")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "续租（token 不匹配或已过期 409 RESOURCE_LEASE_FENCED）",
  })
  @ApiBadRequestResponse({
    description: "VALIDATION_FAILED：fencingToken/ttlSeconds 非法",
  })
  @ApiNotFoundResponse({
    description: "RESOURCE_LEASE_NOT_FOUND：租约行不存在",
  })
  @ApiConflictResponse({
    description: "RESOURCE_LEASE_FENCED：token 不匹配或已过期",
  })
  @ApiOkResponse({ type: EmployeeResourceLeaseResponseDto })
  renew(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: RenewEmployeeResourceLeaseDto,
  ): Promise<EmployeeResourceLeaseResponseDto> {
    return this.leases.renew(id, dto.fencingToken, dto.ttlSeconds);
  }

  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: "释放租约（header x-fencing-token；重复释放 204 幂等）",
  })
  @ApiBadRequestResponse({
    description: "VALIDATION_FAILED：x-fencing-token 缺失或非法",
  })
  @ApiConflictResponse({ description: "RESOURCE_LEASE_FENCED：token 不匹配" })
  @ApiNoContentResponse({ description: "租约已释放（重复释放幂等）" })
  async remove(
    @Param("id", ParseUuidShapePipe) id: string,
    @Headers("x-fencing-token") fencingToken?: string,
  ): Promise<void> {
    await this.leases.release(id, fencingToken ?? "");
  }
}
