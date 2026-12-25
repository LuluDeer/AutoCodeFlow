/**
 * Wave 20（w20-session-query）· 会话检索纯函数单测（零 IO）。
 *
 * 覆盖：ILIKE 元字符转义、角色/时间/条数归一化、不透明游标编解码、
 * 命中片段裁剪与标记、步骤到检索文档的投影。
 */
import type { AgentStep } from "../../entities/agent-step.entity";
import { UserRole } from "../../../users/entities/user.entity";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import {
  buildSessionSearchDocText,
  buildSessionSearchDocs,
  buildSessionSearchPattern,
  buildSessionSnippet,
  decodeSessionQueryCursor,
  encodeSessionQueryCursor,
  normalizeSessionQuery,
  normalizeSessionQueryLimit,
  resolveSessionQueryOwnerTokens,
} from "../session-query.util";
import {
  buildSessionSearchCountSql,
  buildSessionSearchSql,
} from "../session-query.sql";

const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};
const ADMIN: AuthUser = {
  id: 1,
  username: "root",
  email: "root@x",
  role: UserRole.ADMIN,
  isActive: true,
};

function errorCodeOf(run: () => unknown): string | undefined {
  try {
    run();
    return undefined;
  } catch (error) {
    return (error as { errorCode?: string }).errorCode;
  }
}

describe("session-query.util · LIKE 转义", () => {
  it("把 % _ 反斜杠都转成字面量（先转反斜杠）", () => {
    expect(buildSessionSearchPattern("50%")).toBe("%50\\%%");
    expect(buildSessionSearchPattern("zhang_san")).toBe("%zhang\\_san%");
    expect(buildSessionSearchPattern("a\\b")).toBe("%a\\\\b%");
    expect(buildSessionSearchPattern("%")).toBe("%\\%%");
    expect(buildSessionSearchPattern("结论")).toBe("%结论%");
  });
});

describe("session-query.util · 归一化", () => {
  it("空关键词 → 400 SESSION_QUERY_QUERY_REQUIRED；超长截到 200", () => {
    expect(errorCodeOf(() => normalizeSessionQuery({ q: "   " }))).toBe(
      "SESSION_QUERY_QUERY_REQUIRED",
    );
    expect(errorCodeOf(() => normalizeSessionQuery({}))).toBe(
      "SESSION_QUERY_QUERY_REQUIRED",
    );
    expect(normalizeSessionQuery({ q: "x".repeat(300) }).q).toHaveLength(200);
    expect(normalizeSessionQuery({ q: "  结论  " }).q).toBe("结论");
  });

  it("角色白名单：合法角色通过，未知角色 400", () => {
    expect(normalizeSessionQuery({ q: "a", role: "assistant" }).role).toBe(
      "assistant",
    );
    expect(
      errorCodeOf(() => normalizeSessionQuery({ q: "a", role: "root" })),
    ).toBe("SESSION_QUERY_INVALID_ARGUMENT");
  });

  it("时间：合法时间解析为 Date；非法格式与倒序区间都 400", () => {
    const parsed = normalizeSessionQuery({
      q: "a",
      from: "2026-01-01T00:00:00.000Z",
      to: "2026-01-02T00:00:00.000Z",
    });
    expect(parsed.from?.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(parsed.to?.toISOString()).toBe("2026-01-02T00:00:00.000Z");

    expect(
      errorCodeOf(() => normalizeSessionQuery({ q: "a", from: "昨天" })),
    ).toBe("SESSION_QUERY_INVALID_TIME");
    expect(
      errorCodeOf(() => normalizeSessionQuery({ q: "a", to: "2026-13-99" })),
    ).toBe("SESSION_QUERY_INVALID_TIME");
    expect(
      errorCodeOf(() =>
        normalizeSessionQuery({
          q: "a",
          from: "2026-02-01T00:00:00Z",
          to: "2026-01-01T00:00:00Z",
        }),
      ),
    ).toBe("SESSION_QUERY_INVALID_TIME");
  });

  it("limit：缺省 20，最大 100，非法值回落缺省", () => {
    expect(normalizeSessionQueryLimit(undefined)).toBe(20);
    expect(normalizeSessionQueryLimit("")).toBe(20);
    expect(normalizeSessionQueryLimit("abc")).toBe(20);
    expect(normalizeSessionQueryLimit(0)).toBe(20);
    expect(normalizeSessionQueryLimit("500")).toBe(100);
    expect(normalizeSessionQueryLimit(30)).toBe(30);
  });
});

describe("session-query.util · 游标", () => {
  const id = "11111111-1111-4111-8111-111111111111";

  it("编码是不透明 base64，可往返解出 createdAt 与 id", () => {
    const token = encodeSessionQueryCursor({
      createdAt: new Date("2026-01-02T03:04:05.000Z"),
      id,
    });
    expect(token).not.toContain("createdAt");
    const decoded = decodeSessionQueryCursor(token);
    expect(decoded.id).toBe(id);
    expect(decoded.createdAt.toISOString()).toBe("2026-01-02T03:04:05.000Z");
  });

  it("非法游标（乱串 / 缺字段 / 非 uuid）→ 400 SESSION_QUERY_INVALID_CURSOR", () => {
    expect(errorCodeOf(() => decodeSessionQueryCursor("not-a-cursor"))).toBe(
      "SESSION_QUERY_INVALID_CURSOR",
    );
    const noId = Buffer.from(
      JSON.stringify({ createdAt: "2026-01-01" }),
    ).toString("base64url");
    expect(errorCodeOf(() => decodeSessionQueryCursor(noId))).toBe(
      "SESSION_QUERY_INVALID_CURSOR",
    );
    const badId = Buffer.from(
      JSON.stringify({ createdAt: "2026-01-01", id: "nope" }),
    ).toString("base64url");
    expect(errorCodeOf(() => decodeSessionQueryCursor(badId))).toBe(
      "SESSION_QUERY_INVALID_CURSOR",
    );
  });
});

describe("session-query.util · 命中片段", () => {
  it("命中前后约 120 字并带 [[ ]] 标记，不做 HTML", () => {
    const text = `${"前".repeat(300)}命中词${"后".repeat(300)}`;
    const snippet = buildSessionSnippet(text, "命中词");
    expect(snippet).toContain("[[命中词]]");
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);
    expect(snippet.length).toBeLessThanOrEqual(120 * 2 + 3 + 4 + 2);
    expect(snippet).not.toMatch(/<[a-z]/i);
  });

  it("短文本不截断也不加省略号；大小写不敏感", () => {
    expect(buildSessionSnippet("短文本命中词短文本", "命中词")).toBe(
      "短文本[[命中词]]短文本",
    );
    expect(buildSessionSnippet("Hello WORLD", "world")).toBe("Hello [[WORLD]]");
    expect(buildSessionSnippet("a".repeat(500), "不存在")).toHaveLength(241);
  });
});

describe("session-query.util · 归属 token", () => {
  it("ADMIN / 内部调用不收窄；USER 用 viewerOwnerTokens；null fail-closed", () => {
    expect(resolveSessionQueryOwnerTokens(ADMIN)).toBeNull();
    expect(resolveSessionQueryOwnerTokens(undefined)).toBeNull();
    expect(resolveSessionQueryOwnerTokens(null)).toEqual([]);
    expect(resolveSessionQueryOwnerTokens(ALICE)).toEqual([
      "alice",
      "user:alice",
      "2",
      "user:2",
    ]);
  });
});

describe("session-query.util · 步骤投影", () => {
  const makeStep = (over: Partial<AgentStep>): AgentStep =>
    ({
      id: "st",
      sessionId: "s1",
      seq: 1,
      role: "user",
      content: null,
      reasoning: null,
      toolCallsJson: null,
      toolCallId: null,
      tokensIn: 0,
      tokensOut: 0,
      latencyMs: 0,
      provider: null,
      model: null,
      summary: null,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      ...over,
    }) as AgentStep;

  it("content + toolCalls 文本，trim 后有界", () => {
    const text = buildSessionSearchDocText(
      makeStep({
        content: "  用户提问  ",
        toolCallsJson: [
          {
            id: "call-1",
            function: { name: "kb_search", arguments: '{"q":"结论"}' },
          },
        ],
      }),
    );
    expect(text).toContain("用户提问");
    expect(text).toContain("kb_search");
    expect(text).toContain('{"q":"结论"}');
    expect(
      buildSessionSearchDocText(makeStep({ content: "x".repeat(9000) })).length,
    ).toBe(8000);
  });

  it("buildSessionSearchDocs：空正文步骤跳过；toolName 从 toolCallsJson / toolCallId 回查", () => {
    const steps = [
      makeStep({ seq: 1, role: "user", content: " 用户提问 " }),
      makeStep({
        seq: 2,
        role: "assistant",
        content: "",
        toolCallsJson: [{ id: "call-1", function: { name: "kb_search" } }],
      }),
      makeStep({
        seq: 3,
        role: "tool",
        content: "工具返回",
        toolCallId: "call-1",
      }),
      makeStep({ seq: 4, role: "assistant", content: "   " }),
    ];
    const docs = buildSessionSearchDocs("s1", steps);
    expect(docs.map((d) => d.seq)).toEqual([1, 2, 3]);
    expect(docs.map((d) => d.toolName)).toEqual([
      null,
      "kb_search",
      "kb_search",
    ]);
    expect(docs[0].text).toBe("用户提问");
    expect(docs[0].createdAt).toEqual(new Date("2026-01-01T00:00:00.000Z"));
  });
});

describe("session-query.sql · 过滤谓词与参数", () => {
  const cursor = {
    createdAt: new Date("2026-01-03T00:00:00.000Z"),
    id: "11111111-1111-4111-8111-111111111111",
  };

  it("role/tool/from/to/ownerTokens/cursor 依次落位 $1..$9，取 limit+1 行", () => {
    const built = buildSessionSearchSql(
      {
        pattern: "%结论%",
        role: "assistant",
        tool: "kb_search",
        from: new Date("2026-01-01T00:00:00.000Z"),
        to: new Date("2026-01-02T00:00:00.000Z"),
        cursor,
        ownerTokens: ["user:alice"],
      },
      20,
    );
    expect(built.sql).toContain('d."text" ILIKE $1');
    expect(built.sql).toContain('d."role" = $2');
    expect(built.sql).toContain('d."toolName" = $3');
    expect(built.sql).toContain('d."createdAt" >= $4');
    expect(built.sql).toContain('d."createdAt" <= $5');
    expect(built.sql).toContain('s."createdBy" = ANY($6::text[])');
    expect(built.sql).toContain(
      '(d."createdAt", d."id") < ($7::timestamptz, $8::uuid)',
    );
    expect(built.sql).toContain('ORDER BY d."createdAt" DESC, d."id" DESC');
    expect(built.sql).toContain("LIMIT $9");
    expect(built.params).toHaveLength(9);
    expect(built.params[8]).toBe(21);
  });

  it("ADMIN（ownerTokens=null）不带归属谓词；count 不带游标", () => {
    const built = buildSessionSearchSql(
      { pattern: "%x%", ownerTokens: null },
      10,
    );
    expect(built.sql).not.toContain("createdBy");
    expect(built.sql).not.toContain('d."role" =');
    expect(built.sql).not.toContain('d."createdAt" >=');
    expect(built.params).toEqual(["%x%", 11]);

    const count = buildSessionSearchCountSql({
      pattern: "%x%",
      ownerTokens: ["user:alice"],
      cursor,
    });
    expect(count.sql).toContain("COUNT(*)::int");
    expect(count.sql).not.toContain("$7");
    expect(count.sql).not.toContain("::uuid");
  });
});
