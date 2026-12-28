import {
  EMPLOYEE_NO_OWNER_REASON,
  employeeSubject,
  userSubject,
  type RetrievalSubject,
} from "../../../kb-retrieval/kb-retrieval-subject";
import type { KbRetrievalQueryResultDto } from "../../../kb-retrieval/dto/kb-retrieval.dto";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import {
  KB_SEARCH_CONFIDENTIAL_PREFIX,
  KB_SEARCH_DEFAULT_LIMIT,
  KB_SEARCH_MAX_DOC_IDS,
  KB_SEARCH_MAX_LIMIT,
  KB_SEARCH_MAX_QUERY_CHARS,
  KB_SEARCH_MAX_SNIPPET_CHARS,
  KB_SEARCH_NO_SUBJECT_NOTE,
  KB_SEARCH_TOOL_NAME,
  KB_SEARCH_TOOL_SPEC,
  createKbSearchHandler,
  executeKbSearch,
  parseKbSearchArgs,
  type KbSearchServicePort,
  type KbSearchToolResult,
} from "../kb-search-tool";

/**
 * C03 · `kb_search` 工具面契约。
 *
 * 钉六件事：descriptor 字段口径、入参校验（含 limit 上限）、引用锚点必须存在、
 * snippet 截断 ≤400、触顶标记 truncated、以及「主体不可证明 ⇒ 不查库」的
 * fail-closed 反证。
 *
 * 内存替身（假 port），只证明分支逻辑，不代表真实检索质量。
 */

const DOC_ID = "11111111-1111-4111-8111-111111111111";
const CHUNK_ID = "22222222-2222-4222-8222-222222222222";

function makeUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 7,
    username: "alice",
    email: "alice@example.com",
    role: UserRole.USER,
    isActive: true,
    ...overrides,
  };
}

function citation(overrides: Record<string, unknown> = {}) {
  return {
    citationNo: 1,
    docId: DOC_ID,
    title: "报销制度",
    chunkId: CHUNK_ID,
    ordinal: 2,
    snippet: "报销流程：先填单再交主管审批。",
    startOffset: 40,
    endOffset: 76,
    score: 3.5,
    ...overrides,
  };
}

function makePort(citations: unknown[] = [citation()], note?: string) {
  const query = jest.fn(
    async (_subject: RetrievalSubject, _dto: unknown) =>
      ({
        citations,
        ...(note ? { note } : {}),
      }) as unknown as KbRetrievalQueryResultDto,
  );
  return { port: { query } as unknown as KbSearchServicePort, query };
}

const okQuery = { query: "报销流程" };

describe("C03 kb_search · descriptor", () => {
  it("① 字段口径与 tool-registry 的只读条目一致（read / call / none）", () => {
    expect(KB_SEARCH_TOOL_SPEC.name).toBe(KB_SEARCH_TOOL_NAME);
    expect(KB_SEARCH_TOOL_NAME).toBe("kb_search");
    expect(KB_SEARCH_TOOL_SPEC.tier).toBe("read");
    expect(KB_SEARCH_TOOL_SPEC.effectBound).toBe("call");
    expect(KB_SEARCH_TOOL_SPEC.resourceKind).toBe("none");
    expect(KB_SEARCH_TOOL_SPEC.description.length).toBeGreaterThan(40);
  });

  it("② 参数 schema：query 必填、limit 上限 20、docIds 上限 20 个 uuid", () => {
    const params = KB_SEARCH_TOOL_SPEC.parameters as {
      type: string;
      required: string[];
      additionalProperties: boolean;
      properties: Record<string, Record<string, unknown>>;
    };
    expect(params.type).toBe("object");
    expect(params.required).toEqual(["query"]);
    expect(params.additionalProperties).toBe(false);
    expect(params.properties.query.maxLength).toBe(KB_SEARCH_MAX_QUERY_CHARS);
    expect(params.properties.limit.maximum).toBe(KB_SEARCH_MAX_LIMIT);
    expect(params.properties.limit.maximum).toBe(20);
    expect(params.properties.docIds.maxItems).toBe(KB_SEARCH_MAX_DOC_IDS);
  });
});

describe("C03 kb_search · 入参校验", () => {
  it("③ 非法入参一律 note=invalid_arguments，且不调用检索端口", async () => {
    const cases: unknown[] = [
      null,
      undefined,
      "报销",
      [],
      {},
      { query: "" },
      { query: "   " },
      { query: 42 },
      { query: "x".repeat(KB_SEARCH_MAX_QUERY_CHARS + 1) },
      { query: "报销", limit: 0 },
      { query: "报销", limit: KB_SEARCH_MAX_LIMIT + 1 },
      { query: "报销", limit: 1.5 },
      { query: "报销", limit: "3" },
      { query: "报销", docIds: "x" },
      { query: "报销", docIds: ["not-a-uuid"] },
      {
        query: "报销",
        docIds: new Array(KB_SEARCH_MAX_DOC_IDS + 1).fill(DOC_ID),
      },
    ];

    for (const rawArgs of cases) {
      const { port, query } = makePort();
      const result = await executeKbSearch(
        port,
        userSubject(makeUser()),
        rawArgs,
      );
      expect(result.results).toEqual([]);
      expect(result.truncated).toBe(false);
      expect(result.note).toMatch(/^invalid_arguments: /);
      expect(query).not.toHaveBeenCalled();
    }
  });

  it("④ query 200 字符合法；limit 默认 5、上限 20、docIds 去空白后透传", async () => {
    expect(
      parseKbSearchArgs({ query: "x".repeat(KB_SEARCH_MAX_QUERY_CHARS) }),
    ).toEqual({
      ok: true,
      args: { query: "x".repeat(KB_SEARCH_MAX_QUERY_CHARS), limit: 5 },
    });
    expect(parseKbSearchArgs({ query: " 报销 " })).toEqual({
      ok: true,
      args: { query: "报销", limit: KB_SEARCH_DEFAULT_LIMIT },
    });
    expect(
      parseKbSearchArgs({ query: "报销", limit: KB_SEARCH_MAX_LIMIT }),
    ).toEqual({
      ok: true,
      args: { query: "报销", limit: 20 },
    });
    expect(
      parseKbSearchArgs({ query: "报销", docIds: [` ${DOC_ID} `] }),
    ).toEqual({
      ok: true,
      args: { query: "报销", limit: 5, docIds: [DOC_ID] },
    });

    const { port, query } = makePort();
    await executeKbSearch(port, userSubject(makeUser()), okQuery);
    // 第三个实参是密级旁路开关：工具面恒开启，HTTP 面不传。
    expect(query).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "user" }),
      { query: "报销流程", limit: KB_SEARCH_DEFAULT_LIMIT, docIds: undefined },
      { withSensitivity: true },
    );
  });
});

describe("C03 kb_search · 结果映射", () => {
  it("⑤ 结果带引用锚点（chunkId + 原文区间）与评分，编号顺序即引用顺序", async () => {
    const second = citation({
      citationNo: 2,
      docId: "33333333-3333-4333-8333-333333333333",
      chunkId: "44444444-4444-4444-8444-444444444444",
      ordinal: 5,
      startOffset: 200,
      endOffset: 260,
      score: 1,
    });
    const { port } = makePort([citation(), second]);
    const result = await executeKbSearch(
      port,
      userSubject(makeUser()),
      okQuery,
    );

    expect(result.results).toHaveLength(2);
    expect(result.results[0]).toEqual({
      docId: DOC_ID,
      title: "报销制度",
      snippet: "报销流程：先填单再交主管审批。",
      score: 3.5,
      sensitivity: "internal",
      anchors: [
        { chunkId: CHUNK_ID, ordinal: 2, startOffset: 40, endOffset: 76 },
      ],
    });
    expect(result.results[1].anchors[0]).toEqual({
      chunkId: "44444444-4444-4444-8444-444444444444",
      ordinal: 5,
      startOffset: 200,
      endOffset: 260,
    });
    expect(result.truncated).toBe(false);
    expect(result).not.toHaveProperty("note");
  });

  it("⑥ snippet 截断 ≤400 字符（超长带省略号，不整段回灌模型）", async () => {
    const long = "报".repeat(600);
    const { port } = makePort([citation({ snippet: long })]);
    const result = await executeKbSearch(
      port,
      userSubject(makeUser()),
      okQuery,
    );

    expect(result.results[0].snippet.length).toBeLessThanOrEqual(
      KB_SEARCH_MAX_SNIPPET_CHARS,
    );
    expect(result.results[0].snippet.length).toBe(400);
    expect(result.results[0].snippet.endsWith("…")).toBe(true);
  });

  it("⑦ 空结果：results=[] 且 truncated=false，不伪造 note", async () => {
    const { port } = makePort([]);
    const result = await executeKbSearch(
      port,
      userSubject(makeUser()),
      okQuery,
    );

    expect(result).toEqual({ results: [], truncated: false });
  });

  it("⑧ 触顶标记：返回条数达到 limit ⇒ truncated=true（宁多报不漏报）", async () => {
    const five = [1, 2, 3, 4, 5].map((n) =>
      citation({ citationNo: n, chunkId: `chunk-${n}` }),
    );
    const hitCap = await executeKbSearch(
      makePort(five).port,
      userSubject(makeUser()),
      { query: "报销", limit: 5 },
    );
    expect(hitCap.results).toHaveLength(5);
    expect(hitCap.truncated).toBe(true);

    const under = await executeKbSearch(
      makePort(five.slice(0, 3)).port,
      userSubject(makeUser()),
      { query: "报销", limit: 5 },
    );
    expect(under.truncated).toBe(false);
  });
});

describe("C03 kb_search · 主体与失败语义", () => {
  it("⑨ 员工主体无 owner：fail-closed —— 不查库，note 与 service 同一口径", async () => {
    const { port, query } = makePort();
    const result = await executeKbSearch(
      port,
      employeeSubject("emp-1", null),
      okQuery,
    );

    expect(query).not.toHaveBeenCalled();
    expect(result.results).toEqual([]);
    expect(result.truncated).toBe(false);
    expect(result.note).toBe(EMPLOYEE_NO_OWNER_REASON);
  });

  it("⑩ service 的 fail-closed note 透传给模型（空结果 ≠ 知识库为空）", async () => {
    const { port } = makePort([], EMPLOYEE_NO_OWNER_REASON);
    const result = await executeKbSearch(
      port,
      employeeSubject("emp-1", 42),
      okQuery,
    );

    expect(result.results).toEqual([]);
    expect(result.note).toBe(EMPLOYEE_NO_OWNER_REASON);
  });

  it("⑪ 检索抛 KB_RETRIEVAL_INVALID_QUERY ⇒ 收敛成 note，其它异常原样抛出", async () => {
    const badInput = Object.assign(new Error("无法提取检索词"), {
      errorCode: "KB_RETRIEVAL_INVALID_QUERY",
    });
    const throwing: KbSearchServicePort = {
      query: jest.fn(async () => {
        throw badInput;
      }),
    };
    const tolerated = await executeKbSearch(
      throwing,
      userSubject(makeUser()),
      okQuery,
    );
    expect(tolerated.results).toEqual([]);
    expect(tolerated.note).toMatch(/^invalid_query: /);

    const infra = new Error("db down");
    const broken: KbSearchServicePort = {
      query: jest.fn(async () => {
        throw infra;
      }),
    };
    await expect(
      executeKbSearch(broken, userSubject(makeUser()), okQuery),
    ).rejects.toThrow("db down");
  });
});

describe("C03 kb_search · handler 工厂", () => {
  it("⑫ resolveSubject 返回 null ⇒ 不查库并给可读 note", async () => {
    const { port, query } = makePort();
    const handler = createKbSearchHandler({
      service: port,
      resolveSubject: () => null,
    });

    const result: KbSearchToolResult = await handler(okQuery);
    expect(query).not.toHaveBeenCalled();
    expect(result.results).toEqual([]);
    expect(result.note).toBe(KB_SEARCH_NO_SUBJECT_NOTE);
  });

  it("⑬ 主体可证明时按同一主体调用端口（ctx 由外部解析，不从工具参数取）", async () => {
    const { port, query } = makePort();
    const handler = createKbSearchHandler({
      service: port,
      resolveSubject: () => userSubject(makeUser({ id: 9, username: "bob" })),
    });

    const result = await handler(okQuery, { sessionId: "s-1" });
    expect(result.results).toHaveLength(1);
    expect(query).toHaveBeenCalledWith(
      { kind: "user", user: expect.objectContaining({ id: 9 }) },
      expect.objectContaining({ query: "报销流程", limit: 5 }),
      { withSensitivity: true },
    );
  });
});

describe("W40-11 kb_search · 机密级注入前缀（X-18）", () => {
  it("① 机密级片段带不可复述前缀，前缀之后是原文、锚点仍指原文位置", async () => {
    expect(KB_SEARCH_CONFIDENTIAL_PREFIX).toContain("CONFIDENTIAL");
    expect(KB_SEARCH_CONFIDENTIAL_PREFIX.trim().length).toBeGreaterThan(20);

    const { port } = makePort([citation({ sensitivity: "confidential" })]);
    const result = await executeKbSearch(
      port,
      userSubject(makeUser()),
      okQuery,
    );

    const item = result.results[0];
    expect(item.sensitivity).toBe("confidential");
    expect(item.snippet.startsWith(KB_SEARCH_CONFIDENTIAL_PREFIX)).toBe(true);
    // 只加标记不改正文：前缀之后逐字等于 service 给的片段。
    expect(item.snippet.slice(KB_SEARCH_CONFIDENTIAL_PREFIX.length)).toBe(
      "报销流程：先填单再交主管审批。",
    );
    // 锚点口径不受前缀影响（前缀不进偏移）。
    expect(item.anchors[0]).toEqual({
      chunkId: CHUNK_ID,
      ordinal: 2,
      startOffset: 40,
      endOffset: 76,
    });
  });

  it("② 非机密（internal / public / 未标注）一律不加前缀", async () => {
    const cases: Array<[unknown, string]> = [
      ["internal", "internal"],
      ["public", "public"],
      // 缺省 / null：按 internal，不凭空标机密（标错会让人不敢引用正常知识）。
      [undefined, "internal"],
      [null, "internal"],
    ];
    for (const [input, expected] of cases) {
      const { port } = makePort([citation({ sensitivity: input })]);
      const result = await executeKbSearch(
        port,
        userSubject(makeUser()),
        okQuery,
      );
      expect(result.results[0].sensitivity).toBe(expected);
      expect(result.results[0].snippet).toBe("报销流程：先填单再交主管审批。");
    }
  });

  it("③ 前缀长度不计入 400 字符截断预算（先截断再打标）", async () => {
    const long = "报".repeat(600);
    const { port } = makePort([
      citation({ snippet: long, sensitivity: "confidential" }),
    ]);
    const result = await executeKbSearch(
      port,
      userSubject(makeUser()),
      okQuery,
    );

    const body = result.results[0].snippet.slice(
      KB_SEARCH_CONFIDENTIAL_PREFIX.length,
    );
    expect(body.length).toBe(KB_SEARCH_MAX_SNIPPET_CHARS);
    expect(body.endsWith("…")).toBe(true);
  });
});
