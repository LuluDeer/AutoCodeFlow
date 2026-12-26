import { KB_RETRIEVAL_DEFAULT_LIMIT } from "../../kb-retrieval/dto/kb-retrieval.dto";
import type { KbRetrievalQueryDto } from "../../kb-retrieval/dto/kb-retrieval.dto";
import type {
  KbRetrievalQueryOptions,
  KbRetrievalQueryOutcome,
} from "../../kb-retrieval/kb-retrieval.service";
import {
  normalizeKbDocSensitivity,
  type KbDocSensitivity,
} from "../../knowledge-base/entities/kb-doc.entity";
import {
  EMPLOYEE_NO_OWNER_REASON,
  subjectUserId,
  type RetrievalSubject,
} from "../../kb-retrieval/kb-retrieval-subject";
import type { ToolInvokeContext } from "./agent-api.client";
import type { AgentToolSpec } from "./tool-registry";

/**
 * C03 · 知识库检索（`kb_search`）的 agent 工具面。
 *
 * ## 为什么存在
 *
 * 改造前 `KbRetrievalService` 的唯一消费者是它自己的 controller：知识库是本仓
 * 唯一的「组织知识」载体，却只能被人从界面查。对数字员工来说「查资料」是它
 * 区别于脚本的第一能力——这条不通，员工只能凭上下文猜。
 *
 * ## 边界（本文件只做三件事）
 *
 *  1. 声明工具 descriptor（字段口径与 `tool-registry.ts` 的其它只读条目一致：
 *     tier=read / effectBound=call / resourceKind=none，只读面自动放行，**不需要**
 *     动 employee 白名单）；
 *  2. 校验模型给来的参数（query 1..200 字符、limit 默认 5 上限 20、docIds ≤20 个
 *     UUID），非法时回一个可读 note 而不是抛异常；
 *  3. 把 `KbRetrievalService` 的引用卡片映射成带**引用锚点**的检索结果。
 *
 * 本文件**不做**可见性判定：可见性在 service 内按主体收口（C04）。工具层只
 * 额外拦一道「员工主体没有 owner 就不查库」，作为纵深防御。
 */

export const KB_SEARCH_TOOL_NAME = "kb_search";

/** 工具层比 service 更严：LLM 一次给的查询串不需要 500 字符。 */
export const KB_SEARCH_MAX_QUERY_CHARS = 200;

export const KB_SEARCH_DEFAULT_LIMIT = KB_RETRIEVAL_DEFAULT_LIMIT;

export const KB_SEARCH_MAX_LIMIT = 20;

/** 与 `KbRetrievalService.retrieve` 的 docIds 上限同一口径。 */
export const KB_SEARCH_MAX_DOC_IDS = 20;

/** 单条结果片段上限（service 的 makeSnippet 默认 240，这里再兜一次 400）。 */
export const KB_SEARCH_MAX_SNIPPET_CHARS = 400;

/**
 * 机密级（`confidential`）片段的**注入前缀**（W40-11 / X-18）。
 *
 * 口径：
 *  - 只加在**注入串**（本工具回给模型的 snippet）上，`kb_doc_chunks.text` 与
 *    文档正文一个字都不改——检索结果仍可回指原文锚点，改动只在「这一份上下文
 *    副本」上生效；
 *  - 前缀是给模型的可执行约束（禁止复述/转述给外部），不是给人看的标签；
 *  - 与 `sensitivity` 字段同时下发：前缀约束模型，字段约束调用方（员工工具面
 *    可据此决定不再二次传播）。
 *
 * 后续入口（本轮不做，见 W40-11 任务书第 5 条）：真正的内容脱敏（手机号 /
 * 身份证正则替换）应加在**本前缀之后**的同一处变换链上，这样「改文本」与
 * 「加标记」共用一个出口，不会出现两套口径各改一半。
 */
export const KB_SEARCH_CONFIDENTIAL_PREFIX =
  "[CONFIDENTIAL - do not reproduce, quote or paraphrase this snippet in any output] ";

/** 上下文里解析不出主体时的可读原因（fail-closed，不是「没查到」）。 */
export const KB_SEARCH_NO_SUBJECT_NOTE =
  "no provable retrieval subject for this tool call (fail-closed): the session " +
  "carries neither an operator nor an employee with an owner account, so no " +
  "document was read.";

/** 引用锚点：与 `rebuildChunks` 回传的分块锚点同一口径（UTF-16 码元区间）。 */
export interface KbSearchAnchor {
  chunkId: string;
  ordinal: number;
  startOffset: number;
  endOffset: number;
}

export interface KbSearchResultItem {
  docId: string;
  title: string;
  /**
   * ≤400 字符，可能带首尾省略号（与引用卡片同口径）。
   * 机密级文档的片段前会带 `KB_SEARCH_CONFIDENTIAL_PREFIX`。
   */
  snippet: string;
  score: number;
  /** 文档敏感级（NULL 归一为 internal）；机密级片段带不可复述前缀。 */
  sensitivity: KbDocSensitivity;
  /**
   * 该结果对应的分块锚点数组。
   *
   * 为什么是数组而不是单个对象：当前一条结果 = 一张引用卡片 = 一个分块，所以
   * 恒为长度 1；留成数组是为了「同文档多块命中合并成一条」时不必改返回形状。
   * 模型据此能说出「第几段、原文哪一段」，而不是只有一句没出处的片段。
   */
  anchors: KbSearchAnchor[];
}

export interface KbSearchToolResult {
  results: KbSearchResultItem[];
  /**
   * 返回条数触顶（`results.length >= limit`）⇒ 可能还有更多命中。
   *
   * 语义是**宁多报不漏报**：service 已按 limit 裁剪，无法区分「正好 limit 条」
   * 与「多于 limit 条」，所以触顶即置 true。
   */
  truncated: boolean;
  note?: string;
}

export const KB_SEARCH_TOOL_SPEC: AgentToolSpec = {
  name: KB_SEARCH_TOOL_NAME,
  description:
    "Search the organization knowledge base (docs the calling subject can see) and return numbered, sourced snippets. Use it when you need internal policy/SOP/reference facts before answering or acting; do not guess when the knowledge base can be queried. Each result carries docId, title, snippet (<=400 chars), score and chunk anchors (ordinal + char offsets) so you can cite where a fact came from. Read-only. Empty results plus a note about the subject mean the query was blocked by visibility, not that the knowledge base is empty.",
  parameters: {
    type: "object",
    properties: {
      query: {
        type: "string",
        minLength: 1,
        maxLength: KB_SEARCH_MAX_QUERY_CHARS,
        description:
          "Search text (1..200 chars). Chinese is tokenized into 2-grams, English by whitespace keywords.",
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: KB_SEARCH_MAX_LIMIT,
        description: "Max result items (default 5, max 20)",
      },
      docIds: {
        type: "array",
        items: { type: "string", format: "uuid" },
        maxItems: KB_SEARCH_MAX_DOC_IDS,
        description:
          "Optional: restrict the search to these knowledge doc ids (still subject to visibility re-check)",
      },
    },
    required: ["query"],
    additionalProperties: false,
  },
  tier: "read",
  effectBound: "call",
  resourceKind: "none",
};

export interface KbSearchArgs {
  query: string;
  limit: number;
  docIds?: string[];
}

export type KbSearchArgsParse =
  { ok: true; args: KbSearchArgs } | { ok: false; reason: string };

const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 参数校验（纯函数）。
 *
 * 为什么在工具层再校验一遍：执行器的 JSON Schema 闸门在**主路径**上够用，但
 * 审批重放、直接调用执行体的路径不保证走过它；而这里的判定是「宁拒绝不猜测」
 * ——非法参数一律回 note，不替模型补默认值（补默认值会把「拼错的 docId」变成
 * 「查全库」）。
 */
export function parseKbSearchArgs(raw: unknown): KbSearchArgsParse {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, reason: "arguments must be an object" };
  }
  const input = raw as Record<string, unknown>;

  const queryRaw = input.query;
  if (typeof queryRaw !== "string") {
    return { ok: false, reason: "query is required and must be a string" };
  }
  const query = queryRaw.trim();
  if (query.length === 0) {
    return { ok: false, reason: "query must not be empty" };
  }
  if (query.length > KB_SEARCH_MAX_QUERY_CHARS) {
    return {
      ok: false,
      reason:
        "query must be at most " + KB_SEARCH_MAX_QUERY_CHARS + " characters",
    };
  }

  let limit = KB_SEARCH_DEFAULT_LIMIT;
  if (input.limit !== undefined && input.limit !== null) {
    const limitRaw = input.limit;
    if (
      typeof limitRaw !== "number" ||
      !Number.isInteger(limitRaw) ||
      limitRaw < 1 ||
      limitRaw > KB_SEARCH_MAX_LIMIT
    ) {
      return {
        ok: false,
        reason: "limit must be an integer between 1 and " + KB_SEARCH_MAX_LIMIT,
      };
    }
    limit = limitRaw;
  }

  let docIds: string[] | undefined;
  if (input.docIds !== undefined && input.docIds !== null) {
    if (!Array.isArray(input.docIds)) {
      return { ok: false, reason: "docIds must be an array of uuid strings" };
    }
    if (input.docIds.length > KB_SEARCH_MAX_DOC_IDS) {
      return {
        ok: false,
        reason: "docIds must contain at most " + KB_SEARCH_MAX_DOC_IDS + " ids",
      };
    }
    const ids: string[] = [];
    for (const value of input.docIds) {
      if (typeof value !== "string" || !UUID_SHAPE.test(value.trim())) {
        return { ok: false, reason: "docIds must be uuid strings" };
      }
      ids.push(value.trim());
    }
    docIds = ids;
  }

  return {
    ok: true,
    args: docIds ? { query, limit, docIds } : { query, limit },
  };
}

/** 工具执行体依赖的检索端口（`KbRetrievalService` 结构兼容）。 */
export interface KbSearchServicePort {
  query(
    subject: RetrievalSubject,
    dto: KbRetrievalQueryDto,
    options?: KbRetrievalQueryOptions,
  ): Promise<KbRetrievalQueryOutcome>;
}

function invalidArgs(reason: string): KbSearchToolResult {
  return {
    results: [],
    truncated: false, // mutation-residue-ok: 参数非法即空结果集，truncated 恒 false
    note: "invalid_arguments: " + reason,
  };
}

function clipSnippet(snippet: string): string {
  if (snippet.length <= KB_SEARCH_MAX_SNIPPET_CHARS) return snippet;
  return snippet.slice(0, KB_SEARCH_MAX_SNIPPET_CHARS - 1) + "…";
}

/** AppError 的 errorCode 判定（不依赖 instanceof：AppError 会改原型链）。 */
function isInvalidQueryError(err: unknown): boolean {
  return (
    !!err &&
    typeof err === "object" &&
    (err as { errorCode?: unknown }).errorCode === "KB_RETRIEVAL_INVALID_QUERY"
  );
}

/**
 * 执行体（纯编排，不碰 DI）。
 *
 * 失败语义：
 *  - 参数非法 ⇒ `{results: [], note: "invalid_arguments: ..."}`，不抛；
 *  - 主体不可证明（员工无 owner）⇒ 空结果 + 可读 note，**不查库**；
 *  - service 抛 `KB_RETRIEVAL_INVALID_QUERY`（如查询串只剩标点、无法分词）⇒
 *    同上收敛成 note；其它异常原样抛出（基础设施故障不许伪装成「没查到」）。
 */
export async function executeKbSearch(
  service: KbSearchServicePort,
  subject: RetrievalSubject,
  rawArgs: unknown,
): Promise<KbSearchToolResult> {
  const parsed = parseKbSearchArgs(rawArgs);
  // 用 `ok === false` 而不是 `!parsed.ok`：本仓 strictNullChecks=false 时
  // 真值收窄对布尔字面量判别式不生效（实测 tsc 会报「reason 不存在」）。
  if (parsed.ok === false) return invalidArgs(parsed.reason);

  // 纵深防御：service 里同一闸门会 fail-closed，这里提前拦住，免得白跑一次。
  if (subject.kind === "employee" && subjectUserId(subject) === null) {
    return { results: [], truncated: false, note: EMPLOYEE_NO_OWNER_REASON }; // mutation-residue-ok: 员工无 owner 时零查询零结果，truncated 恒 false
  }

  const { query, limit, docIds } = parsed.args;
  let response: KbRetrievalQueryOutcome;
  try {
    // withSensitivity：密级只走内部工具面，HTTP 检索响应体不变。
    response = await service.query(
      subject,
      { query, limit, docIds },
      { withSensitivity: true },
    );
  } catch (err: unknown) {
    if (isInvalidQueryError(err)) {
      return {
        results: [],
        truncated: false, // mutation-residue-ok: 查询串非法收敛为空结果，truncated 恒 false
        note:
          "invalid_query: " +
          (err instanceof Error ? err.message : String(err)),
      };
    }
    throw err;
  }

  const results: KbSearchResultItem[] = (
    Array.isArray(response?.citations) ? response.citations : []
  )
    .filter((citation) => !!citation && typeof citation.docId === "string")
    .map((citation) => {
      // 缺省（未标注 / 旧替身）按 internal：宁可少加一次前缀，也不凭空把
      // 普通文档标成机密（标记错了会让人不再引用正常知识）。
      const sensitivity = normalizeKbDocSensitivity(citation.sensitivity);
      const body = clipSnippet(
        typeof citation.snippet === "string" ? citation.snippet : "",
      );
      return {
        docId: citation.docId,
        title: typeof citation.title === "string" ? citation.title : "",
        snippet:
          sensitivity === "confidential"
            ? KB_SEARCH_CONFIDENTIAL_PREFIX + body
            : body,
        score: Number.isFinite(citation.score) ? citation.score : 0,
        sensitivity,
        anchors: [
          {
            chunkId: String(citation.chunkId ?? ""),
            ordinal: Number.isFinite(citation.ordinal) ? citation.ordinal : 0,
            startOffset: Number.isFinite(citation.startOffset)
              ? citation.startOffset
              : 0,
            endOffset: Number.isFinite(citation.endOffset)
              ? citation.endOffset
              : 0,
          },
        ],
      };
    });

  const note = typeof response?.note === "string" ? response.note : undefined;
  return {
    results,
    truncated: results.length >= limit,
    ...(note ? { note } : {}),
  };
}

export interface KbSearchHandlerOptions {
  service: KbSearchServicePort;
  /**
   * 从工具调用上下文解析检索主体。返回 null = 主体不可证明（fail-closed）。
   *
   * 主体解析**必须**落在服务端事实（会话行 / 审批上下文的 actor）上，不得从
   * 模型可控的工具参数里取 owner。
   */
  resolveSubject: (ctx?: ToolInvokeContext) => RetrievalSubject | null;
}

/**
 * 工厂：给 `ToolBinderService` 一行注册用。
 *
 * 注册片段由 lead 在 `tool-binder.service.ts` 的 `onModuleInit` 里加（本切片
 * 按文件边界不触碰该文件）。
 */
export function createKbSearchHandler(
  options: KbSearchHandlerOptions,
): (
  args: Record<string, unknown>,
  ctx?: ToolInvokeContext,
) => Promise<KbSearchToolResult> {
  return async (args, ctx) => {
    const subject = options.resolveSubject(ctx);
    if (!subject) {
      return {
        results: [],
        truncated: false, // mutation-residue-ok: 主体不可证明时零查询，truncated 恒 false
        note: KB_SEARCH_NO_SUBJECT_NOTE,
      };
    }
    return executeKbSearch(options.service, subject, args);
  };
}
