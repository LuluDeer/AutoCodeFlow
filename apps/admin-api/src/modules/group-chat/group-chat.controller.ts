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
  AckChatGroupReadDto,
  AddChatGroupMemberDto,
  ChatGroupDetailDto,
  ChatGroupListResponseDto,
  ChatGroupMemberDto,
  ChatGroupMessageListDto,
  ChatGroupReadCursorDto,
  ChatGroupRecipientPreviewDto,
  CreateChatGroupDto,
  DelegateChatGroupMessageDto,
  DelegateChatGroupMessageResponseDto,
  ListChatGroupMessagesQueryDto,
  PostChatGroupMessageDto,
  PostChatGroupMessageResponseDto,
  PreviewChatGroupRecipientsDto,
  UpdateChatGroupDto,
  UpdateChatGroupMemberDto,
} from "./dto/group-chat.dto";
import { GroupChatService } from "./group-chat.service";

/**
 * Wave 62 群聊 MVP 控制器（`/api/chat-groups`）。
 *
 *  - 类级 `@UseGuards(JwtAuthGuard)` + `@Roles(ADMIN, USER)`（与 roundtable 同款；
 *    写端点不挂 @WriteGuard 避免与 @Roles 冲突）；
 *  - 静态路由（GET /、POST /）声明在 `:id` 之前；
 *  - 所有 `:id` 走 ParseUuidShapePipe；`:memberKey` 形状（user:<id> | employee:<uuid>）
 *    由服务层校验（未知成员按 404）。
 */
@ApiTags("Chat Groups")
@ApiBearerAuth("JWT")
@UseGuards(JwtAuthGuard)
@Roles(UserRole.ADMIN, UserRole.USER)
@Controller("chat-groups")
export class GroupChatController {
  constructor(private readonly groupChat: GroupChatService) {}

  // ─── Static Routes ─────────────────────────────────────────────────────────

  @Get()
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "List visible chat groups with unread counts",
    description:
      "Visible groups: active members, creator, or ADMIN. Sorted by lastMessageAt desc nulls last, then updatedAt desc.",
  })
  @ApiOkResponse({ type: ChatGroupListResponseDto })
  listGroups(
    @CurrentUser() user: RequestUser,
  ): Promise<ChatGroupListResponseDto> {
    return this.groupChat.listGroups(user);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Create a chat group with human and digital-employee members",
    description:
      "Creator is added automatically as a human member. Employees are resolved by UUID and must not be archived.",
  })
  @ApiCreatedResponse({ type: ChatGroupDetailDto })
  @ApiBadRequestResponse({ description: "Invalid chat group payload" })
  createGroup(
    @Body() dto: CreateChatGroupDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ChatGroupDetailDto> {
    return this.groupChat.createGroup(user, dto);
  }

  // ─── Group Detail / Update / Archive ───────────────────────────────────────

  @Get(":id")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Get chat group detail with members and unread count",
  })
  @ApiParam({ name: "id", format: "uuid", description: "Chat group UUID" })
  @ApiOkResponse({ type: ChatGroupDetailDto })
  @ApiNotFoundResponse({
    description: "Chat group not found or caller lacks access",
  })
  getGroupDetail(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: RequestUser,
  ): Promise<ChatGroupDetailDto> {
    return this.groupChat.getGroupDetail(user, id);
  }

  @Patch(":id")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "Update chat group name or description" })
  @ApiParam({ name: "id", format: "uuid", description: "Chat group UUID" })
  @ApiOkResponse({ type: ChatGroupDetailDto })
  updateGroup(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: UpdateChatGroupDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ChatGroupDetailDto> {
    return this.groupChat.updateGroup(user, id, dto);
  }

  @Post(":id/archive")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Archive a chat group (read-only)" })
  @ApiParam({ name: "id", format: "uuid", description: "Chat group UUID" })
  @ApiOkResponse({ type: ChatGroupDetailDto })
  archiveGroup(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: RequestUser,
  ): Promise<ChatGroupDetailDto> {
    return this.groupChat.archiveGroup(user, id);
  }

  // ─── Members ───────────────────────────────────────────────────────────────

  @Post(":id/members")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Add (or reactivate) a human or digital-employee member",
  })
  @ApiParam({ name: "id", format: "uuid", description: "Chat group UUID" })
  @ApiCreatedResponse({ type: ChatGroupDetailDto })
  @ApiBadRequestResponse({ description: "Unknown member reference" })
  addMember(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: AddChatGroupMemberDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ChatGroupDetailDto> {
    return this.groupChat.addMember(user, id, dto);
  }

  @Patch(":id/members/:memberKey")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "Update a member's listen mode, notification level, or active flag",
  })
  @ApiParam({ name: "id", format: "uuid", description: "Chat group UUID" })
  @ApiParam({
    name: "memberKey",
    description: "user:<id> or employee:<uuid>",
  })
  @ApiOkResponse({ type: ChatGroupMemberDto })
  @ApiNotFoundResponse({ description: "Group member not found" })
  updateMember(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("memberKey") memberKey: string,
    @Body() dto: UpdateChatGroupMemberDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ChatGroupMemberDto> {
    return this.groupChat.updateMember(user, id, memberKey, dto);
  }

  @Delete(":id/members/:memberKey")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({ summary: "Remove a member (soft: active=false)" })
  @ApiParam({ name: "id", format: "uuid", description: "Chat group UUID" })
  @ApiParam({
    name: "memberKey",
    description: "user:<id> or employee:<uuid>",
  })
  @ApiOkResponse({
    schema: { type: "object", properties: { ok: { type: "boolean" } } },
  })
  removeMember(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("memberKey") memberKey: string,
    @CurrentUser() user: RequestUser,
  ): Promise<{ ok: boolean }> {
    return this.groupChat.removeMember(user, id, memberKey);
  }

  // ─── Messages ──────────────────────────────────────────────────────────────

  @Get(":id/messages")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "List visible group messages with cursor pagination",
    description:
      "Returns messages ascending by seq. Whisper messages are visible only to the sender and listed recipients. q filters content (case-insensitive).",
  })
  @ApiParam({ name: "id", format: "uuid", description: "Chat group UUID" })
  @ApiOkResponse({ type: ChatGroupMessageListDto })
  listMessages(
    @Param("id", ParseUuidShapePipe) id: string,
    @Query() query: ListChatGroupMessagesQueryDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ChatGroupMessageListDto> {
    return this.groupChat.listMessages(user, id, query);
  }

  @Post(":id/messages")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary:
      "Post a human message; wakes mentioned/active digital employees and returns their replies",
    description:
      "Writes the human message and any synchronous employee replies (AI or deterministic offline fallback). mode=notice messages never wake anyone.",
  })
  @ApiParam({ name: "id", format: "uuid", description: "Chat group UUID" })
  @ApiCreatedResponse({ type: PostChatGroupMessageResponseDto })
  @ApiBadRequestResponse({
    description: "Invalid message payload or unknown member keys",
  })
  @ApiForbiddenResponse({ description: "Caller is not an active human member" })
  @ApiConflictResponse({ description: "Chat group is archived" })
  postMessage(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: PostChatGroupMessageDto,
    @CurrentUser() user: RequestUser,
  ): Promise<PostChatGroupMessageResponseDto> {
    return this.groupChat.postMessage(user, id, dto);
  }

  @Post(":id/recipients/preview")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Preview which members would be woken by a draft message",
  })
  @ApiParam({ name: "id", format: "uuid", description: "Chat group UUID" })
  @ApiOkResponse({ type: ChatGroupRecipientPreviewDto })
  previewRecipients(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: PreviewChatGroupRecipientsDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ChatGroupRecipientPreviewDto> {
    return this.groupChat.previewRecipients(user, id, dto);
  }

  // ─── Read cursor ───────────────────────────────────────────────────────────

  @Get(":id/read-cursor")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @ApiOperation({
    summary: "Read the caller's group read cursor and unread count",
  })
  @ApiParam({ name: "id", format: "uuid", description: "Chat group UUID" })
  @ApiOkResponse({ type: ChatGroupReadCursorDto })
  getReadCursor(
    @Param("id", ParseUuidShapePipe) id: string,
    @CurrentUser() user: RequestUser,
  ): Promise<ChatGroupReadCursorDto> {
    return this.groupChat.getReadCursor(user, id);
  }

  @Post(":id/read-cursor")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "Acknowledge the read cursor (GREATEST, monotonic, idempotent)",
  })
  @ApiParam({ name: "id", format: "uuid", description: "Chat group UUID" })
  @ApiOkResponse({ type: ChatGroupReadCursorDto })
  ackReadCursor(
    @Param("id", ParseUuidShapePipe) id: string,
    @Body() dto: AckChatGroupReadDto,
    @CurrentUser() user: RequestUser,
  ): Promise<ChatGroupReadCursorDto> {
    return this.groupChat.ackReadCursor(user, id, dto);
  }

  // ─── Message → pending delegation ──────────────────────────────────────────

  @Post(":id/messages/:messageId/delegate")
  @Roles(UserRole.ADMIN, UserRole.USER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Convert a group message into a pending delegation between two group employees",
    description:
      "Both fromEmployeeId and toEmployeeId must be active employee members of the group. Keeps the pending → accept human gate.",
  })
  @ApiParam({ name: "id", format: "uuid", description: "Chat group UUID" })
  @ApiParam({
    name: "messageId",
    format: "uuid",
    description: "Group message UUID",
  })
  @ApiOkResponse({ type: DelegateChatGroupMessageResponseDto })
  @ApiNotFoundResponse({ description: "Group or message not found" })
  delegateMessage(
    @Param("id", ParseUuidShapePipe) id: string,
    @Param("messageId", ParseUuidShapePipe) messageId: string,
    @Body() dto: DelegateChatGroupMessageDto,
    @CurrentUser() user: RequestUser,
  ): Promise<DelegateChatGroupMessageResponseDto> {
    return this.groupChat.delegateMessage(user, id, messageId, dto);
  }
}
