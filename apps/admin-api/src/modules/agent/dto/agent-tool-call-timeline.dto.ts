import { ApiProperty } from "@nestjs/swagger";

/**
 * W40-1（r76 X-22）：工具调用**状态迁移时间线**的读面契约。
 *
 * ## 为什么单开一个端点（不塞进会话详情）
 * 会话详情页每 3 秒轮询一次，而工具调用可能有几十上百条；把「每条调用的完整迁移
 * 序列」塞进详情，等于把一次排障才需要的数据变成每次刷新的负载。这里按**单次调用**
 * 取，天然有界。
 *
 * ## `found` 为什么要显式给（而不是靠 404）
 * 两种「空」必须能分开：
 *   · `found: false` ⇒ 该会话里**没有**这条工具调用台账行（手误/越权探测；归属
 *     判定已在服务层按会话做掉，这里只表达「这条调用不存在」）；
 *   · `found: true` + `events: []` ⇒ 行在，但**没有记录过任何迁移**（本表上线
 *     （迁移 1790000000372）之前的存量调用，或事件写入被 fail-open 掉了）。
 * 不用 404 表达前者：本仓的错误码是闭集 + status 棘轮
 * （`scripts/error-status-registry.json`），为一条只读时间线新增错误码要同时改码表、
 * 登记表与前端生成词条——那是跨切片的面，收益不足以抵消。
 */
export class AgentToolCallTimelineEventDto {
  @ApiProperty({
    description:
      "本次调用内的迁移序号（从 1 起；按它升序即真实发生顺序，缺号表示那一行事件写入失败被 fail-open 掉了）",
  })
  seq: number;

  @ApiProperty({
    description:
      "迁移前状态；null = 写入时无从得知（首次插入无前驱，或该次更新没有声明期望状态）",
    nullable: true,
    type: String,
  })
  fromStatus: string | null;

  @ApiProperty({
    description: "迁移后状态（与 agent_tool_calls.status 同一词表）",
  })
  toStatus: string;

  @ApiProperty({
    description: "迁移发生时刻（ISO8601；与 stateChangedAt 同源）",
  })
  occurredAt: string;

  @ApiProperty({
    description:
      "迁移上下文 { source, error }：写入来源（record/update/approval_settle）与本次迁移是否带错误文案；null = 未记录",
    nullable: true,
    type: Object,
  })
  detail: Record<string, unknown> | null;
}

/** `GET /agent/sessions/:id/tool-calls/:rowId/timeline` 的响应。 */
export class AgentToolCallTimelineResponseDto {
  @ApiProperty({ description: "工具调用台账行 id（agent_tool_calls.id）" })
  toolCallId: string;

  @ApiProperty({
    description: "该会话里是否存在这条工具调用台账行；false 时 events 必为空",
  })
  found: boolean;

  @ApiProperty({
    type: [AgentToolCallTimelineEventDto],
    description:
      "按 seq 升序的状态迁移序列（只含迁移 1790000000372 之后发生的迁移）",
  })
  events: AgentToolCallTimelineEventDto[];

  @ApiProperty({
    description:
      "事件数超过单页上限（默认 200）时截断：true = 只返回最早的那一页（按 seq 升序），更晚的迁移未返回",
  })
  truncated: boolean;
}
