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
  ApiConflictResponse,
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
  ConcludeRoundtableDto,
  ConcludeRoundtableResponseDto,
  CreateRoundtableRoomDto,
  DelegateRoundtableActionItemDto,
  DelegateRoundtableActionItemResponseDto,
  ListRoundtableRoomsQueryDto,
  PostRoundtableEmployeeMessageDto,
  PostRoundtableMessageDto,
  PostRoundtableMessageResponseDto,
  PreviewRoundtableRecipientsDto,
  RoundtableEmployeeMessageResponseDto,
  RoundtableMinutesReadResponseDto,
  RoundtableRecipientPreviewResponseDto,
  RoundtableParticipantDto,
  RoundtableRoomDetailDto,
  RoundtableRoomListResponseDto,
  UpdateRoundtableSeatDto,
} from "./dto/roundtable.dto";
import { RoundtableService } from "./roundtable.service";

/**
 * Multi-Employee Structured Roundtable & Collaborative Decision Room REST
 * Controller (`/api/roundtables`).
 *
 * Security & routing invariants:
 *  - Guarded by `@UseGuards(JwtAuthGuard)` + `@Roles(UserRole.ADMIN, UserRole.USER)`;
 *    never combines `@Roles` and `@WriteGuard` on the same route;
 *  - Static routes (`GET /`, `POST /`) are declared strictly BEFORE `:id` routes;
 *  - Every `:id` parameter passes through `ParseUuidShapePipe`;
 *  - Service layer enforces per-room visibility (ADMIN / creator / `project_members`)
 *    and conclusion/archive ownership (ADMIN / creator);
 *  - Private memory isolation: specialist turns read ONLY the shared room transcript.
 */
@ApiTags("Employee Roundtables")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("roundtables")
export class RoundtableController {
  constructor(private readonly roundtables: RoundtableService) {}

  // ─── Static Routes (strictly BEFORE :id routes) ───────────────────────────

  @Get()
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "List visible technical roundtable decision rooms",
    description:
      "Filters optionally by status, projectId, moderatorMode, and limit. Non-ADMIN callers see rooms they created or belong to via project membership.",
  })
  @ApiOkResponse({ type: RoundtableRoomListResponseDto })
  @ApiBadRequestResponse({ description: "Invalid filter parameters" })
  listRooms(
    @Query() query: ListRoundtableRoomsQueryDto,
    @CurrentUser() user: RequestUser,
  ): Promise<RoundtableRoomListResponseDto> {
    return this.roundtables.listRooms(user, query);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Create a new multi-digital-employee roundtable room",
    description:
      "Seats 2..6 unique digital employees with explicit role labels, configures moderator routing mode and bounded maxRounds, posts the opening moderator brief, and logs roundtable.create.",
  })
  @ApiCreatedResponse({ type: RoundtableRoomDetailDto })
  @ApiBadRequestResponse({ description: "Invalid roundtable payload" })
  @ApiForbiddenResponse({
    description: "Caller is not a member of the specified project",
  })
  createRoom(
    @Body() dto: CreateRoundtableRoomDto,
    @CurrentUser() user: RequestUser,
  ): Promise<RoundtableRoomDetailDto> {
    return this.roundtables.createRoom(user, dto);
  }

  // ─── Parameterized :id Routes ─────────────────────────────────────────────

  @Get(":id")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "Get roundtable detail with participants, dispatch telemetry, turns, and minutes",
  })
  @ApiParam({ name: "id", format: "uuid", description: "Roundtable room UUID" })
  @ApiOkResponse({ type: RoundtableRoomDetailDto })
  @ApiNotFoundResponse({
    description: "Roundtable room not found or caller lacks access",
  })
  getRoomDetail(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: RequestUser,
  ): Promise<RoundtableRoomDetailDto> {
    return this.roundtables.getRoomDetail(user, id);
  }

  @Get(":id/minutes")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "Read persisted Decision Minutes or synthesize a live scrubbed preview",
  })
  @ApiParam({ name: "id", format: "uuid", description: "Roundtable room UUID" })
  @ApiOkResponse({ type: RoundtableMinutesReadResponseDto })
  @ApiNotFoundResponse({
    description: "Roundtable room not found or caller lacks access",
  })
  getMinutes(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: RequestUser,
  ): Promise<RoundtableMinutesReadResponseDto> {
    return this.roundtables.getMinutes(user, id);
  }

  @Post(":id/recipients/preview")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Read-only recipient preview for a prospective roundtable message",
    description:
      "Projects the seated participants into a wake roster and returns who would be woken by the same selectWakeRecipients predicate used on write paths. No rows are written and no turn is dispatched. Incomplete rosters (unknown member ids / empty roster) return incomplete=true and omit activeIds.",
  })
  @ApiParam({ name: "id", format: "uuid", description: "Roundtable room UUID" })
  @ApiOkResponse({ type: RoundtableRecipientPreviewResponseDto })
  @ApiBadRequestResponse({ description: "Invalid preview payload" })
  @ApiNotFoundResponse({
    description: "Roundtable room not found or caller lacks access",
  })
  previewRecipients(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: PreviewRoundtableRecipientsDto,
    @CurrentUser() user: RequestUser,
  ): Promise<RoundtableRecipientPreviewResponseDto> {
    return this.roundtables.previewRecipients(user, id, dto ?? {});
  }

  @Patch(":id/participants/:employeeId")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Update a roundtable seat's listening / notification level",
    description:
      "R16 seat persistence: sets listen_mode (passive|active) and/or notification_level (all|important|none) for one seated digital employee. Requires ADMIN or room creator. At least one field is required.",
  })
  @ApiParam({ name: "id", format: "uuid", description: "Roundtable room UUID" })
  @ApiParam({
    name: "employeeId",
    format: "uuid",
    description: "Seated employee UUID",
  })
  @ApiOkResponse({ type: RoundtableParticipantDto })
  @ApiBadRequestResponse({
    description: "Invalid seat settings or empty patch",
  })
  @ApiNotFoundResponse({
    description:
      "Roundtable room / participant not found or caller lacks access",
  })
  @ApiForbiddenResponse({
    description: "Only ADMIN or the roundtable creator can update seats",
  })
  updateSeat(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("employeeId", ParseUuidShapePipe) employeeId: string,
    @Body() dto: UpdateRoundtableSeatDto,
    @CurrentUser() user: RequestUser,
  ): Promise<RoundtableParticipantDto> {
    return this.roundtables.updateSeat(user, id, employeeId, dto ?? {});
  }

  @Post(":id/employee-messages")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Post a digital employee group message (recipients-required)",
    description:
      "R16 write-side rule: digital-employee group messages must declare toMemberIds explicitly ([] = notice-only, no wake). Missing recipients, self-wake and unknown recipients are rejected. Wake ids are computed by the same selectWakeRecipients predicate as the preview endpoint.",
  })
  @ApiParam({ name: "id", format: "uuid", description: "Roundtable room UUID" })
  @ApiOkResponse({ type: RoundtableEmployeeMessageResponseDto })
  @ApiBadRequestResponse({
    description:
      "Invalid payload, missing recipients, self-wake or unknown recipient",
  })
  @ApiNotFoundResponse({
    description: "Roundtable room not found or caller lacks access",
  })
  @ApiForbiddenResponse({
    description: "Only seated digital employees can post employee messages",
  })
  @ApiConflictResponse({
    description: "Roundtable room is not active",
  })
  postEmployeeMessage(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: PostRoundtableEmployeeMessageDto,
    @CurrentUser() user: RequestUser,
  ): Promise<RoundtableEmployeeMessageResponseDto> {
    return this.roundtables.postEmployeeMessage(user, id, dto);
  }

  @Post(":id/messages")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Post a human prompt and dispatch targeted digital employee turns",
    description:
      "Scrubs message content, resolves dispatch targets via moderatorMode/@mentions, updates participant dispatch statuses & latencies, appends specialist turns strictly from the shared transcript, and enforces maxRounds.",
  })
  @ApiParam({ name: "id", format: "uuid", description: "Roundtable room UUID" })
  @ApiOkResponse({ type: PostRoundtableMessageResponseDto })
  @ApiBadRequestResponse({ description: "Invalid message payload" })
  @ApiNotFoundResponse({
    description: "Roundtable room not found or caller lacks access",
  })
  @ApiConflictResponse({
    description:
      "Roundtable is already concluded/archived or hit maxRounds cap",
  })
  postMessage(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: PostRoundtableMessageDto,
    @CurrentUser() user: RequestUser,
  ): Promise<PostRoundtableMessageResponseDto> {
    return this.roundtables.postMessage(user, id, dto);
  }

  @Post(":id/conclude")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Conclude roundtable and persist deterministic Decision Minutes",
    description:
      "Restricted to ADMIN or room creator. Synthesizes scrubbed structured Decision Minutes with SHA-256 digest, persists minutes_json & minutes_sha256, transitions status to concluded, and logs roundtable.conclude.",
  })
  @ApiParam({ name: "id", format: "uuid", description: "Roundtable room UUID" })
  @ApiOkResponse({ type: ConcludeRoundtableResponseDto })
  @ApiForbiddenResponse({
    description: "Only ADMIN or room creator can conclude this roundtable",
  })
  @ApiNotFoundResponse({
    description: "Roundtable room not found or caller lacks access",
  })
  @ApiConflictResponse({
    description: "Roundtable is already concluded or archived",
  })
  concludeRoom(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: ConcludeRoundtableDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ConcludeRoundtableResponseDto> {
    return this.roundtables.concludeRoom(user, id, dto ?? {});
  }

  @Post(":id/conclusions/:conclusionId/action-items/:itemId/delegate")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "Convert a concluded roundtable action item into a pending delegation (idempotent)",
    description:
      "Requires a persisted Decision Minutes action item with ownerEmployeeId. Creates (or returns the existing) pending delegation via EmployeeDelegationService.propose; repeated calls return the same delegation id. The pending→accept human acceptance gate is preserved.",
  })
  @ApiParam({ name: "id", format: "uuid", description: "Roundtable room UUID" })
  @ApiParam({
    name: "conclusionId",
    description:
      "Persisted Decision Minutes content SHA-256 (64-char lowercase hex)",
  })
  @ApiParam({
    name: "itemId",
    description: "Decision Minutes action item id (for example act-1)",
  })
  @ApiOkResponse({ type: DelegateRoundtableActionItemResponseDto })
  @ApiNotFoundResponse({
    description:
      "Roundtable room or action item not found, or caller lacks access",
  })
  @ApiConflictResponse({
    description:
      "Roundtable not concluded, conclusionId mismatch, or delegation service unavailable",
  })
  delegateActionItem(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("conclusionId") conclusionId: string,
    @Param("itemId") itemId: string,
    @Body() dto: DelegateRoundtableActionItemDto,
    @CurrentUser() user: RequestUser,
  ): Promise<DelegateRoundtableActionItemResponseDto> {
    return this.roundtables.delegateActionItem(
      user,
      id,
      conclusionId,
      itemId,
      dto ?? {},
    );
  }

  @Post(":id/archive")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Archive a roundtable room (ADMIN or creator)",
  })
  @ApiParam({ name: "id", format: "uuid", description: "Roundtable room UUID" })
  @ApiOkResponse({ type: RoundtableRoomDetailDto })
  @ApiForbiddenResponse({
    description: "Only ADMIN or room creator can archive this roundtable",
  })
  @ApiNotFoundResponse({
    description: "Roundtable room not found or caller lacks access",
  })
  @ApiConflictResponse({
    description: "Roundtable is already archived",
  })
  archiveRoom(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: RequestUser,
  ): Promise<RoundtableRoomDetailDto> {
    return this.roundtables.archiveRoom(user, id);
  }
}
