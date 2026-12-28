import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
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
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../users/entities/user.entity";
import {
  AgentStepTagDto,
  CreateSavedViewDto,
  DeleteSavedViewResponseDto,
  DeleteStepTagResponseDto,
  ListSavedViewsQueryDto,
  SavedFilterViewDto,
  SavedFilterViewListResponseDto,
  SearchStepTagsQueryDto,
  SearchStepTagsResponseDto,
  SessionStepTagsResponseDto,
  UpdateSavedViewDto,
  UpsertStepTagDto,
} from "./dto/saved-views.dto";
import { SavedViewsService } from "./saved-views.service";

/**
 * Server-persisted saved filter views & step-level evidence tagging controller
 * (`/api/saved-views`).
 *
 * AuthZ & routing discipline:
 *  - Guarded by `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN, UserRole.USER)`
 *    on every endpoint (never combined with `@WriteGuard`);
 *  - All static routes (`GET ""`, `POST ""`, `GET "step-tags/search"`) and nested
 *    `step-tags/sessions/...` routes are declared strictly BEFORE parameterized
 *    `:id` routes (`PATCH ":id"`, `DELETE ":id"`).
 */
@ApiTags("Saved Views")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("saved-views")
export class SavedViewsController {
  constructor(private readonly savedViews: SavedViewsService) {}

  // ─── Static & Nested Prefix Routes (strictly BEFORE :id routes) ────────────

  @Get()
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "List caller's private saved views and visible team saved views",
    description:
      "Optionally filters by surface, projectId, or scope; sorted by pinned DESC, sortOrder ASC, updatedAt DESC.",
  })
  @ApiOkResponse({ type: SavedFilterViewListResponseDto })
  @ApiBadRequestResponse({ description: "Invalid query filter parameters" })
  listSavedViews(
    @Query() query: ListSavedViewsQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SavedFilterViewListResponseDto> {
    return this.savedViews.listSavedViews(user, query);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Create a private or team saved filter view",
    description:
      "Enforces max 50 views per user per surface, requires ADMIN or project membership for team scope, and sanitizes name/filtersJson/sortJson.",
  })
  @ApiCreatedResponse({ type: SavedFilterViewDto })
  @ApiBadRequestResponse({
    description: "Invalid payload or per-surface limit exceeded",
  })
  @ApiForbiddenResponse({
    description: "Caller lacks permission to create a team view",
  })
  createSavedView(
    @Body() dto: CreateSavedViewDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SavedFilterViewDto> {
    return this.savedViews.createSavedView(user, dto);
  }

  @Get("step-tags/search")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Search caller's tagged evidence steps across readable sessions",
    description:
      "Returns matching step tags plus aggregated tagCatalog counts across all sessions readable by the caller.",
  })
  @ApiOkResponse({ type: SearchStepTagsResponseDto })
  @ApiBadRequestResponse({ description: "Invalid search query parameters" })
  searchStepTags(
    @Query() query: SearchStepTagsQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SearchStepTagsResponseDto> {
    return this.savedViews.searchStepTags(user, query);
  }

  @Get("step-tags/sessions/:sessionId")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "List caller's evidence tags for a specific Agent session",
  })
  @ApiParam({ name: "sessionId", description: "Agent session UUID" })
  @ApiOkResponse({ type: SessionStepTagsResponseDto })
  @ApiNotFoundResponse({
    description: "Agent session does not exist or caller lacks read access",
  })
  listSessionStepTags(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @CurrentUser() user: AuthUser,
  ): Promise<SessionStepTagsResponseDto> {
    return this.savedViews.listSessionStepTags(user, sessionId);
  }

  @Put("step-tags/sessions/:sessionId/steps/:stepSeq")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Upsert a step-level evidence tag on an Agent session step",
    description:
      "Verifies session read access, deduplicates on (sessionId, stepSeq, userId, tag), enforces max 10 tags per step, and scrubs secrets from note.",
  })
  @ApiParam({ name: "sessionId", description: "Agent session UUID" })
  @ApiParam({
    name: "stepSeq",
    description: "1-based step sequence number inside the session",
  })
  @ApiOkResponse({ type: AgentStepTagDto })
  @ApiBadRequestResponse({
    description:
      "Invalid stepSeq/tag/color/note or max 10 tags per step reached",
  })
  @ApiNotFoundResponse({
    description: "Agent session does not exist or caller lacks read access",
  })
  upsertStepTag(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Param("stepSeq", ParseIntPipe) stepSeq: number,
    @Body() dto: UpsertStepTagDto,
    @CurrentUser() user: AuthUser,
  ): Promise<AgentStepTagDto> {
    return this.savedViews.upsertStepTag(user, sessionId, stepSeq, dto);
  }

  @Delete("step-tags/sessions/:sessionId/steps/:stepSeq/:tag")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Delete caller's evidence tag from an Agent session step",
  })
  @ApiParam({ name: "sessionId", description: "Agent session UUID" })
  @ApiParam({
    name: "stepSeq",
    description: "1-based step sequence number inside the session",
  })
  @ApiParam({ name: "tag", description: "URL-encoded tag label to remove" })
  @ApiOkResponse({ type: DeleteStepTagResponseDto })
  @ApiNotFoundResponse({
    description: "Session inaccessible or step tag not found",
  })
  deleteStepTag(
    @Param("sessionId", ParseUuidShapePipe) sessionId: string,
    @Param("stepSeq", ParseIntPipe) stepSeq: number,
    @Param("tag") tag: string,
    @CurrentUser() user: AuthUser,
  ): Promise<DeleteStepTagResponseDto> {
    return this.savedViews.deleteStepTag(user, sessionId, stepSeq, tag);
  }

  // ─── Parameterized :id Routes (strictly AFTER static/prefix routes) ────────

  @Patch(":id")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Update a saved filter view (owner or ADMIN only)",
  })
  @ApiParam({ name: "id", description: "Saved filter view UUID" })
  @ApiOkResponse({ type: SavedFilterViewDto })
  @ApiBadRequestResponse({ description: "Invalid update payload" })
  @ApiForbiddenResponse({
    description: "Caller is not the owner/ADMIN or lacks team view permission",
  })
  @ApiNotFoundResponse({
    description: "Saved view does not exist or is not accessible",
  })
  updateSavedView(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateSavedViewDto,
    @CurrentUser() user: AuthUser,
  ): Promise<SavedFilterViewDto> {
    return this.savedViews.updateSavedView(user, id, dto);
  }

  @Delete(":id")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Delete a saved filter view (owner or ADMIN only)",
  })
  @ApiParam({ name: "id", description: "Saved filter view UUID" })
  @ApiOkResponse({ type: DeleteSavedViewResponseDto })
  @ApiForbiddenResponse({
    description: "Caller is not the owner or an administrator",
  })
  @ApiNotFoundResponse({
    description: "Saved view does not exist or is not accessible",
  })
  deleteSavedView(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<DeleteSavedViewResponseDto> {
    return this.savedViews.deleteSavedView(user, id);
  }
}
