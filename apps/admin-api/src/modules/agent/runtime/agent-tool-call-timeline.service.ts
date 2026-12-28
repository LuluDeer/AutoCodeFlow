import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import {
  AgentToolCallTimelineEventDto,
  AgentToolCallTimelineResponseDto,
} from "../dto/agent-tool-call-timeline.dto";
import { AgentToolCall } from "../entities/agent-tool-call.entity";
import { AgentToolCallEvent } from "../entities/agent-tool-call-event.entity";
import { AgentSessionService } from "./agent-session.service";
import { assertAgentSessionAccess } from "./agent-session-ownership";

/**
 * 单次时间线一页的事件上限（默认与最大同值）。
 *
 * 为什么是 200：一次工具调用的迁移数是**个位数**（`in_flight` → 终态，审批路径
 * 多一次 `awaiting_approval`）。200 是「这条调用的历史不可能正常超过它」的量级，
 * 同时又给「某条异常路径反复写状态」留足证据；超了就 `truncated: true` 如实标出，
 * 不做静默截断。
 */
export const AGENT_TOOL_CALL_TIMELINE_PAGE_MAX = 200;

/**
 * W40-1（r76 X-22）读面：单次工具调用的**状态迁移时间线**。
 *
 * ## 它回答的问题
 * 「这次调用现在的 `status` 是怎么来的」——按 `seq` 升序给出每一次迁移的
 * `from → to`、发生时刻与上下文。此前只能看 `agent_tool_calls.status` 的**终态**，
 * 于是「先超时后报错」与「一上手就报错」在数据面无法区分，排障据此得出的根因是
 * **错的**。写入侧见 `runtime/agent-tool-call-events.ts`。
 *
 * ## 三条读面纪律（与会话详情页同款）
 * · **归属**：`requireById` + `assertAgentSessionAccess` ⇒ 不存在与非本人同形
 *   `AGENT_SESSION_NOT_FOUND`，不泄露会话存在性；
 * · **按会话取子行**：台账行必须 `(id, sessionId)` 同时命中 ⇒ 拿别人会话的调用 id
 *   在本会话下查不到（不是「先按 id 查再比 sessionId」，那会把两跳写成两次可能被
 *   并发改写的读）；
 * · **有界**：`take = PAGE_MAX + 1` 只用来判截断，返回的那一页永远 ≤ `PAGE_MAX`。
 *
 * 顺序由 SQL 的 `ORDER BY seq ASC` 保证（不在应用层排序：应用层排会把「索引能不能
 * 支撑这个顺序」这件事藏起来）。
 */
@Injectable()
export class AgentToolCallTimelineService {
  constructor(
    private readonly sessions: AgentSessionService,
    @InjectRepository(AgentToolCall)
    private readonly toolCalls: Repository<AgentToolCall>,
    @InjectRepository(AgentToolCallEvent)
    private readonly events: Repository<AgentToolCallEvent>,
  ) {}

  /** 取一次调用的迁移时间线（按 `seq` 升序）。 */
  async timeline(input: {
    sessionId: string;
    toolCallRowId: string;
    /** `undefined` = 内部可信调用；`null` = 显式无主体（拒绝）。 */
    viewer?: AuthUser | null;
  }): Promise<AgentToolCallTimelineResponseDto> {
    const session = await this.sessions.requireById(input.sessionId);
    assertAgentSessionAccess(input.viewer, session);

    const row = await this.toolCalls.findOne({
      where: { id: input.toolCallRowId, sessionId: input.sessionId },
      select: { id: true },
    });
    if (!row) {
      return {
        toolCallId: input.toolCallRowId,
        found: false,
        events: [],
        truncated: false, // mutation-residue-ok: 调用不存在分支 events 必为空，截断只能为 false
      };
    }

    const rows = await this.events.find({
      where: { toolCallId: input.toolCallRowId },
      order: { seq: "ASC" },
      // +1 只用于判截断，不返回（见类头注「有界」）。
      take: AGENT_TOOL_CALL_TIMELINE_PAGE_MAX + 1,
    });
    const truncated = rows.length > AGENT_TOOL_CALL_TIMELINE_PAGE_MAX;
    return {
      toolCallId: input.toolCallRowId,
      found: true,
      events: rows
        .slice(0, AGENT_TOOL_CALL_TIMELINE_PAGE_MAX)
        .map((event) => toTimelineEventDto(event)),
      truncated,
    };
  }
}

/** 实体 → 读面投影（逐列白名单：不整行出网）。 */
function toTimelineEventDto(
  event: AgentToolCallEvent,
): AgentToolCallTimelineEventDto {
  return {
    seq: event.seq,
    fromStatus: event.fromStatus ?? null,
    toStatus: event.toStatus,
    // 统一 ISO8601 字符串：DTO 面不接受「有时是 Date 有时是字符串」的两种形态。
    occurredAt: new Date(event.occurredAt).toISOString(),
    detail: event.detail ?? null,
  };
}
