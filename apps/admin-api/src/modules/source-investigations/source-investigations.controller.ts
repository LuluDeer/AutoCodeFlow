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
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from "@nestjs/swagger";

import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  CreateSourceInvestigationDto,
  ExecuteSourceWritebackDto,
  ExecuteSourceWritebackResponseDto,
  ListSourceInvestigationsQueryDto,
  PreviewSourceWritebackDto,
  ReconcileSourceInvestigationDto,
  ReconcileSourceInvestigationResponseDto,
  ResumeSourceInvestigationDto,
  SourceInvestigationDetailDto,
  SourceInvestigationListResponseDto,
  SourceInvestigationRunViewDto,
  SourceWritebackPreviewDto,
} from "./dto/source-investigations.dto";
import { SourceInvestigationsService } from "./source-investigations.service";

/**
 * External Issue/Alert Source Auto-Investigation, Mid-Run Drift Reconciliation
 * & Governed Writeback Controller (`/api/source-investigations`).
 *
 * Security & route ordering invariants:
 *  - Every route declares explicit method-level `@Roles(...)` alongside
 *    `@UseGuards(JwtAuthGuard)`, with ZERO `@WriteGuard(...)`;
 *  - Static routes (`GET /`, `POST /`) are declared strictly BEFORE all
 *    parameterized `:id` routes;
 *  - Non-ADMIN callers are strictly scoped by creator or `project_members`
 *    membership; `POST /:id/writeback/execute` is ADMIN-only.
 */
@ApiTags("Source Investigations")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Controller("source-investigations")
export class SourceInvestigationsController {
  constructor(private readonly service: SourceInvestigationsService) {}

  // ─── Static Routes (strictly BEFORE parameterized :id routes) ────────────

  @Get()
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "List external issue/alert investigation runs (project/creator scoped for non-ADMIN)",
  })
  @ApiOkResponse({ type: SourceInvestigationListResponseDto })
  listInvestigations(
    @CurrentUser() user: RequestUser,
    @Query() query: ListSourceInvestigationsQueryDto,
  ): Promise<SourceInvestigationListResponseDto> {
    return this.service.listInvestigations(user, query);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "Create and bind an external issue/alert investigation run with initial startFacts",
  })
  @ApiCreatedResponse({ type: SourceInvestigationRunViewDto })
  @ApiBadRequestResponse({ description: "Invalid payload or URL format" })
  @ApiForbiddenResponse({
    description: "Caller is not a member of the specified project",
  })
  createInvestigation(
    @Body() dto: CreateSourceInvestigationDto,
    @CurrentUser() user: RequestUser,
  ): Promise<SourceInvestigationRunViewDto> {
    return this.service.createInvestigation(dto, user);
  }

  // ─── Parameterized :id Routes ────────────────────────────────────────────

  @Get(":id")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "Get investigation run detail including append-only governed writeback logs",
  })
  @ApiParam({
    name: "id",
    format: "uuid",
    description: "Investigation run UUID",
  })
  @ApiOkResponse({ type: SourceInvestigationDetailDto })
  @ApiBadRequestResponse({ description: "Invalid investigation UUID" })
  @ApiNotFoundResponse({
    description: "Investigation run not found or not visible to caller",
  })
  getInvestigationDetail(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: RequestUser,
  ): Promise<SourceInvestigationDetailDto> {
    return this.service.getInvestigationDetail(user, id);
  }

  @Post(":id/reconcile")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "Reconcile current external ticket/alert facts against startFacts and pause on mid-run drift",
  })
  @ApiParam({
    name: "id",
    format: "uuid",
    description: "Investigation run UUID",
  })
  @ApiOkResponse({ type: ReconcileSourceInvestigationResponseDto })
  @ApiBadRequestResponse({
    description: "Invalid UUID or currentFacts payload",
  })
  @ApiNotFoundResponse({
    description: "Investigation run not found or not visible to caller",
  })
  reconcileInvestigation(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: ReconcileSourceInvestigationDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ReconcileSourceInvestigationResponseDto> {
    return this.service.reconcileInvestigation(id, dto, user);
  }

  @Post(":id/resume")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "Resume a drift-paused investigation by refreshing startFacts from latestFacts",
  })
  @ApiParam({
    name: "id",
    format: "uuid",
    description: "Investigation run UUID",
  })
  @ApiOkResponse({ type: SourceInvestigationRunViewDto })
  @ApiBadRequestResponse({
    description: "Invalid UUID or investigation is already closed",
  })
  @ApiNotFoundResponse({
    description: "Investigation run not found or not visible to caller",
  })
  resumeInvestigation(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: ResumeSourceInvestigationDto,
    @CurrentUser() user: RequestUser,
  ): Promise<SourceInvestigationRunViewDto> {
    return this.service.resumeInvestigation(id, dto, user);
  }

  @Post(":id/writeback/preview")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "Generate a zero-external-call secret-redacted writeback preview with SHA-256 digest and secret warnings",
  })
  @ApiParam({
    name: "id",
    format: "uuid",
    description: "Investigation run UUID",
  })
  @ApiOkResponse({ type: SourceWritebackPreviewDto })
  @ApiBadRequestResponse({
    description: "Invalid UUID or empty writeback comment",
  })
  @ApiNotFoundResponse({
    description: "Investigation run not found or not visible to caller",
  })
  previewWriteback(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: PreviewSourceWritebackDto,
    @CurrentUser() user: RequestUser,
  ): Promise<SourceWritebackPreviewDto> {
    return this.service.previewWriteback(id, dto, user);
  }

  @Post(":id/writeback/execute")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary:
      "SSRF-validate targetUrl, execute governed writeback, append writeback log, and transition status (ADMIN only)",
  })
  @ApiParam({
    name: "id",
    format: "uuid",
    description: "Investigation run UUID",
  })
  @ApiOkResponse({ type: ExecuteSourceWritebackResponseDto })
  @ApiBadRequestResponse({
    description: "Invalid payload, empty comment, or SSRF-blocked targetUrl",
  })
  @ApiForbiddenResponse({ description: "Admin role required" })
  @ApiNotFoundResponse({ description: "Investigation run not found" })
  executeWriteback(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: ExecuteSourceWritebackDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ExecuteSourceWritebackResponseDto> {
    return this.service.executeWriteback(id, dto, user);
  }
}
