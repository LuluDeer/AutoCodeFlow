import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import { Type } from "class-transformer";
import {
  CLIENT_MESSAGE_ID_MAX_LENGTH,
  CLIENT_MESSAGE_ID_PATTERN,
} from "../client-message-id";
import { ApprovalPhraseResponseDto } from "./approval-phrase.dto";
import {
  CANCEL_REASONS,
  type CancelReason,
} from "../../../common/utils/cancel-attribution";

/**
 * SSE 建连查询白名单：只允许 `ticket` / `fromSeq` / `capabilities` / `generation` / `baseSequence`。
 *
 * ticket 只进白名单做格式校验——鉴权由 JwtStrategy 在
 * `/agent|/workbench/sessions/:id/stream` 路径上读取 `?ticket=`，controller 不
 * 把它当作业务参数。全局 ValidationPipe 的 whitelist 会剥掉其余 query，
 * 防止无关参数被透传到服务层。
 */
export class AgentStreamQueryDto {
  @ApiPropertyOptional({
    description:
      "SSE 专用短效票据（POST /auth/sse-ticket 获取，TTL 30 秒）；仅供 EventSource 建连鉴权，不参与事件查询。长度 1..4096。",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  ticket?: string;

  @ApiPropertyOptional({
    description:
      "断点续传起点：只重放 seq 大于该值的持久化事件；缺省或 0 表示从最早事件开始。非法值由管线判 400，不接受负数。",
    minimum: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  fromSeq?: number;

  @ApiPropertyOptional({
    description:
      "R16：客户端能力声明（逗号分隔）：read_cursor / dual_cursor。缺省=旧客户端兼容口径（可选增强字段照常下发，忽略即可）；显式声明时只下发声明过的增强字段。",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  capabilities?: string;

  @ApiPropertyOptional({
    description:
      "R16 双游标：上次 synced 下发的流世代；缺省=老客户端，不校验。",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  generation?: string;

  @ApiPropertyOptional({
    description:
      "R16 双游标：上次 synced 下发的可回放窗口起点（含）；缺省=老客户端，不校验。",
    minimum: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  baseSequence?: number;
}

/** POST /agent/sessions/:id/messages 的请求体。 */
export class AgentMessageDto {
  @ApiProperty({
    description: "用户消息正文（写入前由服务端统一脱敏，长度 1..4000）",
    minLength: 1,
    maxLength: 4000,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  content: string;

  @ApiPropertyOptional({
    description:
      "追加方式：followup=作为下一轮输入（默认）；steer=运行中注入步边界。非法值判 400。",
    enum: ["followup", "steer"],
  })
  @IsOptional()
  @IsIn(["followup", "steer"])
  mode?: "followup" | "steer";

  /**
   * C6：客户端幂等键。
   *
   * 语义：同一 `(会话, clientMessageId)` 只落**一条**用户消息、只触发**一次**续跑；
   * 重复请求返回首次落库的那条（`deduplicated: true`），不改写首次正文。
   *
   * 为什么可变长字符串而不是 UUID：客户端的 outbox 条目 id 是本地生成的
   * （`o<base36>[-n]`），重试时原样复用即可；要求 UUID 会逼客户端再造一份映射。
   * 字符集/长度口径只有一份，见 `../client-message-id.ts`。
   *
   * `mode` 与它正交：steer 也接受同一个键（语义一致——同一意图不重复注入）。
   * 缺省 = 不做幂等，存量调用方行为逐字不变。
   */
  @ApiPropertyOptional({
    description:
      "客户端幂等键（1..64，字符集 [A-Za-z0-9_-]）。同一会话内相同键重复提交只落一条用户消息、不重复续跑，响应带 deduplicated: true；content 不同也以首次落库为准。缺省=不做幂等。",
    minLength: 1,
    maxLength: CLIENT_MESSAGE_ID_MAX_LENGTH,
    pattern: "^[A-Za-z0-9_-]{1,64}$",
  })
  @IsOptional()
  @IsString()
  @MaxLength(CLIENT_MESSAGE_ID_MAX_LENGTH)
  @Matches(CLIENT_MESSAGE_ID_PATTERN)
  clientMessageId?: string;
}

/** POST /agent/sessions/:id/messages 的响应。 */
export class AgentMessageResponseDto {
  @ApiProperty({ format: "uuid", description: "会话 id" })
  sessionId: string;

  @ApiProperty({
    description:
      "写消息后的会话状态（running=已注入 steer；pending=已重新入队；终态拒绝时保持原状态）",
  })
  status: string;

  /**
   * 用户步序号：本次写入时为**新**序号；幂等重放（`deduplicated: true`）时为首次落库
   * 那条的序号；终态拒绝时恒为 0。
   *
   * 说明留在 JSDoc 而不是 `@ApiProperty.description`：改 OpenAPI 文案会让
   * `scripts/api-i18n/data/openapi-en-map.json` 的既有条目失效（多一条待译 + 一条废弃），
   * 而这句只是给读代码的人看的细化，不是契约变化。
   */
  @ApiProperty({ description: "新写入的用户步序号" })
  stepSeq: number;

  @ApiProperty({
    description:
      "本次动作：steered=注入运行中会话；enqueued=重新入队 agent-jobs；rejected_terminal=会话已是终态，消息未写入、不触发续跑",
    enum: ["steered", "enqueued", "rejected_terminal"],
  })
  action: "steered" | "enqueued" | "rejected_terminal";

  @ApiPropertyOptional({
    description:
      "仅 action=rejected_terminal 时出现：终态拒绝续跑的原因（可直接展示）",
  })
  reason?: string;

  /**
   * C6：本次请求是否被幂等去重。**可选字段**（旧消费方按缺省 undefined 处理即可）。
   *
   * `true` = 该 `(会话, clientMessageId)` 之前已落库，本次**零写入、零续跑**，
   * `stepSeq` 是首次那条的序号；此时 `action` 是依据**当前**会话状态重算的旁路
   * 判定（首次动作未持久化，不能当作「本次触发了什么」），客户端应只按成功处理。
   */
  @ApiPropertyOptional({
    description:
      "幂等重放标记：true 表示同 (会话, clientMessageId) 已在库，本次零写入零续跑（stepSeq 为首次那条）；缺省=本次确实新写入",
  })
  deduplicated?: boolean;
}

/**
 * grant / deny / 短语审批三条处置端点共用的响应 DTO。
 *
 * 继承 `ApprovalPhraseResponseDto` 复用 ok / approval / resumed 三个字段，
 * 只在这里补 deny 后保守自动恢复的失败原因——该字段此前只存在于 controller
 * 的返回对象里，Swagger/OpenAPI 无声明，重导契约后前端看不到。
 */
export class AgentApprovalDecisionResponseDto extends ApprovalPhraseResponseDto {
  @ApiPropertyOptional({
    description:
      "本次处置未自动恢复会话的原因（如会话状态不符、仍有 pending 单、重读/审批查询/入队失败）；成功恢复时省略",
  })
  resumeReason?: string;
}

/** POST /agent/sessions/:id/cancel 的响应。 */
export class AgentCancelResponseDto {
  @ApiProperty({ format: "uuid", description: "会话 id" })
  sessionId: string;

  @ApiProperty({ description: "取消后的会话状态（终态会话保持原状态）" })
  status: string;

  @ApiProperty({
    description:
      "本次请求是否把会话置为 aborted；false 表示会话此前已是终态，没有覆盖既有结论",
  })
  aborted: boolean;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 128,
    description: "Structured canceller identity",
  })
  cancelledBy?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    enum: [...CANCEL_REASONS, null],
    description: "Structured cancellation reason",
  })
  cancelReason?: CancelReason | null;
}

/**
 * POST /agent/sessions/:id/read-cursor 的请求体（R16 会话级 read-cursor）。
 *
 * `seq` 是客户端已读到的最大事件 seq；服务端只前进不回退（GREATEST），
 * 重复上报同一 seq 幂等。非法值由全局 ValidationPipe 判 400。
 */
export class AgentReadCursorDto {
  @ApiProperty({
    description:
      "客户端已读到的最大事件 seq（非负整数，0 表示尚未读）；上报后服务端按 GREATEST 单调前进，不回退",
    minimum: 0,
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  seq: number;
}

/** GET/POST /agent/sessions/:id/read-cursor 的响应（R16 会话级 read-cursor）。 */
export class AgentReadCursorResponseDto {
  @ApiProperty({ format: "uuid", description: "会话 id" })
  sessionId: string;

  @ApiProperty({
    description: "当前主体在该会话的已读位点（最大已读 seq，单调不回退）",
  })
  lastReadSeq: number;

  @ApiProperty({
    description:
      "seq 大于 lastReadSeq 的未读事件条数（有界上限 10000；达到上限表示「至少这么多」）",
  })
  unread: number;
}
