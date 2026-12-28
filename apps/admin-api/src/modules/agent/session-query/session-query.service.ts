import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AgentSessionService } from "../runtime/agent-session.service";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import { AgentSessionSearchDoc } from "./entities/agent-session-search-doc.entity";
import {
  buildSessionSearchCountSql,
  buildSessionSearchSql,
} from "./session-query.sql";
import {
  buildSessionSearchDocs,
  buildSessionSearchPattern,
  buildSessionSnippet,
  encodeSessionQueryCursor,
  normalizeSessionQuery,
  resolveSessionQueryAssigneeId,
  resolveSessionQueryOwnerTokens,
  type SessionQuerySearchInput,
} from "./session-query.util";

/** 单条命中（HTTP 响应体外层再由 DTO 标注）。 */
export interface SessionQueryItem {
  sessionId: string;
  seq: number;
  role: string;
  toolName: string | null;
  snippet: string;
  createdAt: Date;
}

export interface SessionQueryPage {
  items: SessionQueryItem[];
  nextCursor: string | null;
  total?: number;
}

export interface SessionQuerySyncResult {
  sessionId: string;
  indexed: number;
  skipped: number;
}

interface SessionSearchRow {
  id: string;
  sessionId: string;
  seq: number | string;
  role: string;
  toolName: string | null;
  text: string;
  createdAt: Date | string;
}

/**
 * Wave 20（w20-session-query）：跨会话消息全文检索服务。
 *
 * 两条主路径：
 *  · `syncSession(sessionId, viewer?)` —— 用 `AgentSessionService.listSteps`
 *    把一步一条的检索文档投影出来，按 `(sessionId, seq)` 冲突目标 upsert（幂等）；
 *    先 `requireById` + `assertAgentSessionAccess` 做归属校验（非本人与不存在
 *    同形 404，不泄露存在性）。
 *  · `search(input, viewer?)` —— 一条 raw SQL：`agent_session_search_docs` 内连接
 *    `agent_sessions`，归属谓词直接下推（ADMIN 全量，USER 只见自己的会话，
 *    与 `search.service.loadSessions` 的 viewerOwnerTokens 口径同源）。
 *
 * 游标是 base64 JSON `{createdAt, id}` 的键集分页：倒序二元组无并列，翻页无重。
 */
@Injectable()
export class AgentSessionQueryService {
  constructor(
    @InjectRepository(AgentSessionSearchDoc)
    private readonly docs: Repository<AgentSessionSearchDoc>,
    private readonly sessions: AgentSessionService,
  ) {}

  /**
   * 重建单个会话的检索文档（幂等：重复调用以 (sessionId, seq) 覆盖写）。
   * 返回本次写入条数与没有正文而被跳过的步骤数。
   */
  async syncSession(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<SessionQuerySyncResult> {
    const session = await this.sessions.requireById(sessionId);
    // Wave 41（r77 B-1）：重建检索文档属写操作，交接接收人只读不可触发。
    assertAgentSessionAccess(viewer, session, { mode: "write" });

    const steps = await this.sessions.listSteps(sessionId);
    const drafts = buildSessionSearchDocs(sessionId, steps);
    if (drafts.length > 0) {
      await this.docs.upsert(drafts, {
        conflictPaths: ["sessionId", "seq"],
      });
    }
    return {
      sessionId,
      indexed: drafts.length,
      skipped: steps.length - drafts.length,
    };
  }

  /**
   * 跨会话消息全文检索。
   *
   * 空关键词在 `normalizeSessionQuery` 里抛 400（不是返回空结果）。
   * `total` 只在首页（无游标）返回：同一过滤条件的 COUNT 只在第一页有意义。
   */
  async search(
    input: SessionQuerySearchInput,
    viewer?: AuthUser | null,
  ): Promise<SessionQueryPage> {
    const query = normalizeSessionQuery(input);
    const ownerTokens = resolveSessionQueryOwnerTokens(viewer);
    const assigneeUserId = resolveSessionQueryAssigneeId(viewer);
    if (
      ownerTokens !== null &&
      ownerTokens.length === 0 &&
      assigneeUserId === null
    ) {
      // 非管理员却拿不到任何归属 token 或用户 id：fail-closed，不退化成全量。
      return {
        items: [],
        nextCursor: null,
        ...(query.cursor ? {} : { total: 0 }),
      };
    }

    const conditions = {
      pattern: buildSessionSearchPattern(query.q),
      role: query.role,
      tool: query.tool,
      from: query.from,
      to: query.to,
      cursor: query.cursor,
      ownerTokens,
      assigneeUserId,
    };
    const pageSql = buildSessionSearchSql(conditions, query.limit);
    const rows = await this.docs.query<SessionSearchRow[]>(
      pageSql.sql,
      pageSql.params,
    );
    const hasMore = rows.length > query.limit;
    const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
    const items: SessionQueryItem[] = pageRows.map((row) => ({
      sessionId: row.sessionId,
      seq: Number(row.seq),
      role: row.role,
      toolName: row.toolName ?? null,
      snippet: buildSessionSnippet(row.text, query.q),
      createdAt:
        row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt),
    }));

    let nextCursor: string | null = null;
    if (hasMore && pageRows.length > 0) {
      const last = pageRows[pageRows.length - 1];
      nextCursor = encodeSessionQueryCursor({
        createdAt: last.createdAt,
        id: last.id,
      });
    }

    const result: SessionQueryPage = { items, nextCursor };
    if (!query.cursor) {
      const countSql = buildSessionSearchCountSql(conditions);
      const countRows = await this.docs.query<
        Array<{ total: number | string }>
      >(countSql.sql, countSql.params);
      result.total = Number(countRows?.[0]?.total ?? 0);
    }
    return result;
  }
}
