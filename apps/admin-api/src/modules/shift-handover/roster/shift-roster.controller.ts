import {
  Body,
  Controller,
  Delete,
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

import { CurrentUser } from "../../../common/decorators/current-user.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import {
  CreateShiftRosterDto,
  DeleteShiftRosterResponseDto,
  GenerateShiftHandoffBriefDto,
  ListShiftHandoffBriefsQueryDto,
  ListShiftRostersQueryDto,
  ShiftCoverageQueryDto,
  ShiftCoverageResponseDto,
  ShiftHandoffBriefDto,
  ShiftHandoffBriefListResponseDto,
  ShiftRosterDto,
  ShiftRosterListResponseDto,
  UpdateShiftRosterDto,
} from "./dto/shift-roster.dto";
import { ShiftRosterService } from "./shift-roster.service";

/**
 * Digital Employee 24x7 Shift Roster, Coverage Gap Radar & Automated Handoff Briefings.
 *
 * Security & Route Ordering Invariants:
 *  - Every route is gated by `JwtAuthGuard` + explicit `@Roles(...)` (NO `@WriteGuard`);
 *  - Static routes (`shifts`, `coverage`, `handoff-briefs`, `handoff-briefs/generate`)
 *    are declared strictly BEFORE parameterized `:id` routes (`shifts/:id`);
 *  - All UUID params/fields validate via `ParseUuidShapePipe` / `@IsUuidShape()`
 *    so `DEFAULT_PROJECT_ID` (v0 UUID) works seamlessly.
 */
@ApiTags("Shift Roster")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("shift-roster")
export class ShiftRosterController {
  constructor(private readonly shiftRosterService: ShiftRosterService) {}

  // ─── Static Routes (strictly BEFORE :id routes) ───────────────────────────

  @Get("shifts")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "List digital employee 24x7 shift schedules",
    description:
      "Lists shift schedules filtered by projectId, employeeId, roleSlot, enabled, and limit. Non-ADMIN callers are scoped to shifts they created or projects they belong to.",
  })
  @ApiOkResponse({ type: ShiftRosterListResponseDto })
  @ApiBadRequestResponse({ description: "Invalid query parameters" })
  listShifts(
    @Query() query: ListShiftRostersQueryDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ShiftRosterListResponseDto> {
    return this.shiftRosterService.listShifts(user, query);
  }

  @Post("shifts")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "Create a digital employee shift schedule (ADMIN)",
    description:
      "Creates an operational shift schedule supporting IANA timezones, weekday masks (0=Sun..6=Sat), and overnight wraps (`endMinute <= startMinute`). Audits `shift_roster.create`.",
  })
  @ApiCreatedResponse({ type: ShiftRosterDto })
  @ApiBadRequestResponse({ description: "Invalid shift schedule payload" })
  @ApiForbiddenResponse({ description: "ADMIN role required" })
  createShift(
    @Body() dto: CreateShiftRosterDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ShiftRosterDto> {
    return this.shiftRosterService.createShift(user, dto);
  }

  @Get("coverage")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Evaluate 7x24 shift coverage matrix, gap radar & duty load",
    description:
      "Projects all enabled visible shifts across a DST-safe 168-hour weekly grid in the target timezone, returning uncovered gap ranges, double-booked overlaps, per-employee weekly duty loads (warning above 84h/wk), and overall coveragePct.",
  })
  @ApiOkResponse({ type: ShiftCoverageResponseDto })
  @ApiBadRequestResponse({
    description: "Invalid timezone or filter parameters",
  })
  getCoverage(
    @Query() query: ShiftCoverageQueryDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ShiftCoverageResponseDto> {
    return this.shiftRosterService.getCoverage(user, query);
  }

  @Post("handoff-briefs/generate")
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Generate a digital employee shift handoff briefing",
    description:
      "Gathers live fail-open operational snapshots from incident war rooms, pending agent approvals, unresolved failed task executions, and active duty work items; compiles secret-scrubbed Markdown + structured JSON + SHA-256 digest; persists when `persist` is true (default) and audits `shift_roster.handoff_generate`.",
  })
  @ApiOkResponse({ type: ShiftHandoffBriefDto })
  @ApiBadRequestResponse({ description: "Invalid handoff briefing parameters" })
  @ApiForbiddenResponse({
    description: "Caller is not a member of the specified project",
  })
  generateHandoffBrief(
    @Body() dto: GenerateShiftHandoffBriefDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ShiftHandoffBriefDto> {
    return this.shiftRosterService.generateHandoffBrief(user, dto);
  }

  @Get("handoff-briefs")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "List recent shift handoff briefings",
    description:
      "Returns recently persisted shift handoff briefings scoped by project/creator visibility for non-ADMIN callers.",
  })
  @ApiOkResponse({ type: ShiftHandoffBriefListResponseDto })
  @ApiBadRequestResponse({ description: "Invalid filter parameters" })
  listHandoffBriefs(
    @Query() query: ListShiftHandoffBriefsQueryDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ShiftHandoffBriefListResponseDto> {
    return this.shiftRosterService.listHandoffBriefs(user, query);
  }

  // ─── Parameterized :id Routes (strictly AFTER static routes) ──────────────

  @Patch("shifts/:id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "Update a digital employee shift schedule (ADMIN)",
    description:
      "Partially updates shift metadata, schedule window, timezone, role slot, or enabled state. Audits `shift_roster.update`.",
  })
  @ApiParam({ name: "id", format: "uuid", description: "Shift roster UUID" })
  @ApiOkResponse({ type: ShiftRosterDto })
  @ApiBadRequestResponse({ description: "Invalid shift update payload" })
  @ApiForbiddenResponse({ description: "ADMIN role required" })
  @ApiNotFoundResponse({ description: "Shift roster not found" })
  updateShift(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateShiftRosterDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ShiftRosterDto> {
    return this.shiftRosterService.updateShift(user, id, dto);
  }

  @Delete("shifts/:id")
  @Roles(UserRole.ADMIN)
  @ApiOperation({
    summary: "Delete a digital employee shift schedule (ADMIN)",
    description:
      "Removes a digital employee shift roster entry and audits `shift_roster.delete`.",
  })
  @ApiParam({ name: "id", format: "uuid", description: "Shift roster UUID" })
  @ApiOkResponse({ type: DeleteShiftRosterResponseDto })
  @ApiForbiddenResponse({ description: "ADMIN role required" })
  @ApiNotFoundResponse({ description: "Shift roster not found" })
  deleteShift(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: RequestUser,
  ): Promise<DeleteShiftRosterResponseDto> {
    return this.shiftRosterService.deleteShift(user, id);
  }
}
