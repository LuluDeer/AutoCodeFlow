import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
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
  CreateIncidentWarRoomDto,
  CreateIncidentWarRoomEventDto,
  IncidentPostmortemExportDto,
  IncidentWarRoomDetailDto,
  IncidentWarRoomEventDto,
  IncidentWarRoomListResponseDto,
  ListIncidentWarRoomsQueryDto,
  UpdateIncidentWarRoomDto,
} from "./dto/incident-war-room.dto";
import { IncidentWarRoomService } from "./incident-war-room.service";

/**
 * Incident War-Room & Auto-Postmortem REST Controller (`/api/incident-war-room`).
 *
 * Security & routing invariants:
 *  - Guarded by `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN, UserRole.USER)`;
 *    never combines `@Roles` and `@WriteGuard` on the same route;
 *  - Static routes (`GET /`, `POST /`) are declared strictly BEFORE `:id` routes;
 *  - Every `:id` parameter passes through `ParseUuidShapePipe`;
 *  - Service layer enforces per-war-room visibility (ADMIN / creator / lead /
 *    project membership) and mutation ownership (ADMIN / creator / lead).
 */
@ApiTags("Incident War Room")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("incident-war-room")
export class IncidentWarRoomController {
  constructor(private readonly warRooms: IncidentWarRoomService) {}

  // ─── Static Routes (strictly BEFORE :id routes) ───────────────────────────

  @Get()
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "List visible incident war rooms",
    description:
      "Optionally filters by status, severity, projectId, and limit. Non-ADMIN callers see war rooms they created, lead, or belong to via project membership.",
  })
  @ApiOkResponse({ type: IncidentWarRoomListResponseDto })
  @ApiBadRequestResponse({ description: "Invalid filter parameters" })
  listWarRooms(
    @Query() query: ListIncidentWarRoomsQueryDto,
    @CurrentUser() user: RequestUser,
  ): Promise<IncidentWarRoomListResponseDto> {
    return this.warRooms.listWarRooms(user, query);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Open a new incident war room",
    description:
      "Creates an operational incident war room linking executions, agent sessions, orchestration runs, SOPs, and participating digital employees; logs an initial opening timeline event and audit entry.",
  })
  @ApiCreatedResponse({ type: IncidentWarRoomDetailDto })
  @ApiBadRequestResponse({ description: "Invalid war-room payload" })
  @ApiForbiddenResponse({
    description: "Caller is not a member of the specified project",
  })
  createWarRoom(
    @Body() dto: CreateIncidentWarRoomDto,
    @CurrentUser() user: RequestUser,
  ): Promise<IncidentWarRoomDetailDto> {
    return this.warRooms.createWarRoom(user, dto);
  }

  // ─── Parameterized :id Routes ─────────────────────────────────────────────

  @Get(":id")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Get incident war-room detail and chronological timeline events",
  })
  @ApiParam({ name: "id", format: "uuid", description: "War room UUID" })
  @ApiOkResponse({ type: IncidentWarRoomDetailDto })
  @ApiNotFoundResponse({
    description: "Incident war room not found or caller lacks access",
  })
  getWarRoomDetail(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: RequestUser,
  ): Promise<IncidentWarRoomDetailDto> {
    return this.warRooms.getWarRoomDetail(user, id);
  }

  @Patch(":id")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Update an incident war room (ADMIN, creator, or lead)",
    description:
      "Applies targeted column updates for severity, status, summary, linked resources, and remediation action items; auto-stamps resolvedAt and appends a status_change timeline event on lifecycle transitions.",
  })
  @ApiParam({ name: "id", format: "uuid", description: "War room UUID" })
  @ApiOkResponse({ type: IncidentWarRoomDetailDto })
  @ApiBadRequestResponse({ description: "Invalid update payload" })
  @ApiForbiddenResponse({
    description:
      "Only ADMIN, incident creator, or lead can update this war room",
  })
  @ApiNotFoundResponse({
    description: "Incident war room not found or caller lacks access",
  })
  updateWarRoom(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateIncidentWarRoomDto,
    @CurrentUser() user: RequestUser,
  ): Promise<IncidentWarRoomDetailDto> {
    return this.warRooms.updateWarRoom(user, id, dto);
  }

  @Post(":id/events")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Append a chronological timeline event to an incident war room",
    description:
      "Records triage, mitigation, approval, decision, alert, status_change, or operational note events with secret redaction.",
  })
  @ApiParam({ name: "id", format: "uuid", description: "War room UUID" })
  @ApiCreatedResponse({ type: IncidentWarRoomEventDto })
  @ApiBadRequestResponse({ description: "Invalid event payload" })
  @ApiNotFoundResponse({
    description: "Incident war room not found or caller lacks access",
  })
  appendEvent(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: CreateIncidentWarRoomEventDto,
    @CurrentUser() user: RequestUser,
  ): Promise<IncidentWarRoomEventDto> {
    return this.warRooms.appendEvent(user, id, dto);
  }

  @Post(":id/postmortem")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Generate deterministic Auto-Postmortem Markdown & JSON export",
    description:
      "Synthesizes incident header, operational duration, linked resources, chronological timeline table, and remediation action items checklist with 64-char SHA-256 contentSha256 and secret redaction.",
  })
  @ApiParam({ name: "id", format: "uuid", description: "War room UUID" })
  @ApiOkResponse({ type: IncidentPostmortemExportDto })
  @ApiNotFoundResponse({
    description: "Incident war room not found or caller lacks access",
  })
  generatePostmortem(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: RequestUser,
  ): Promise<IncidentPostmortemExportDto> {
    return this.warRooms.generatePostmortem(user, id);
  }
}
