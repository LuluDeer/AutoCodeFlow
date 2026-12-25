/**
 * C02 · MCP 工具按 server/tool 粒度授权的**纯策略**模块（零 IO、零 Nest 依赖）。
 *
 * ## 为什么需要这一层
 *
 * 桥接工具 `call_mcp_tool`（`mcp-meta-tools.ts`）的粒度是**整台 server**：一旦把它
 * 放给员工会话，模型就能调那台 server 上的**全部**工具。本模块把「可以调哪个 server
 * 上的哪些工具」抽成一条可判定的数据：
 *
 * ```ts
 * { serverId: "8f0c…", tools: ["search", "get_issue"], deniedTools: ["delete_issue"] }
 * ```
 *
 * ## 三条不可让步的语义
 *
 * 1. **deny 优先**：同 server 的任一条 grant 显式拒绝某工具 ⇒ 立即拒绝，即使另一条
 *    grant 用 `tools: "*"` 全放。
 * 2. **精确匹配、大小写敏感**：工具名不做大小写折叠（远端 MCP 工具名区分大小写，
 *    折叠会把 `deleteIssue` 与 `deleteissue` 判成同一个）。
 * 3. **`null` ≠ `[]`**：没有 grant（`null`/`undefined`）意味着「本切片不介入」，
 *    行为与本切片之前完全一致（放行）；**显式空数组**意味着「已配置且一个都不允许」
 *    ⇒ fail-closed。这条区分由 `decideMcpToolCall` 负责；`isMcpToolGranted` 只回答
 *    「这条 grant 是否放行这个工具」（`null` 与 `[]` 都答 `false`）。
 *
 * 解析（`parseMcpToolGrants`）**不抛、不静默吞**：非法项连同下标 + 原因码进
 * `invalid`，由调用方决定怎么上报（本切片上报到 tool 拒绝理由与 listing `note`）。
 */

/** 一条 MCP 工具授权：某台 server 上「哪些内层工具可以被调用」。 */
export interface McpToolGrant {
  /** `mcp_client_servers.id`（uuid）。精确匹配、大小写敏感。 */
  readonly serverId: string;
  /**
   * 放行面：`"*"` = 该 server 上全部工具；数组 = 仅列出的工具名。
   * 空数组属于配置错误（授予零个工具），`parseMcpToolGrants` 把它记成
   * `empty_tools` 并丢弃该项，而不是静默变成「全拒」。
   */
  readonly tools: readonly string[] | "*";
  /** 显式拒绝名单，**优先于**同 server 的任何放行（含 `tools: "*"`）。 */
  readonly deniedTools?: readonly string[];
}

/** 非法 grant 项的原因码（每个码都可被单测命中，不是自由文本）。 */
export type McpToolGrantInvalidReason =
  | "not_json"
  | "not_grant"
  | "missing_server_id"
  | "invalid_tools"
  | "empty_tools"
  | "invalid_denied_tools";

/** 一条被丢弃的非法 grant。 */
export interface McpToolGrantInvalid {
  /** 在输入数组里的下标；整串都不是 JSON 时为 `-1`（没有可指的下标）。 */
  readonly index: number;
  readonly reason: McpToolGrantInvalidReason;
  /** 一行可读补充；不回显整段载荷，避免把配置抄进日志/模型上下文。 */
  readonly detail: string;
}

export interface ParsedMcpToolGrants {
  readonly grants: readonly McpToolGrant[];
  readonly invalid: readonly McpToolGrantInvalid[];
}

/**
 * 这个工具在这批 grant 下是否放行。
 *
 * `null` / `undefined` / `[]` 一律 `false`——「没配置 grant 就放行」是
 * `decideMcpToolCall` 的职责，不是本函数的；混在一起会让「未配置」与
 * 「显式全拒」变得无法区分。
 */
export function isMcpToolGranted(
  grants: readonly McpToolGrant[] | null | undefined,
  serverId: string,
  toolName: string,
): boolean {
  if (!Array.isArray(grants) || grants.length === 0) return false;
  let allowed = false;
  for (const grant of grants) {
    // grant 可能来自未经 parse 的手写对象：逐字段防御，坏字段按「不放行」处理。
    if (!grant || typeof grant.serverId !== "string") continue;
    if (grant.serverId !== serverId) continue;
    // deny 优先：先判拒绝，再判放行，所以 deny 写在数组后面也照样赢。
    if (
      Array.isArray(grant.deniedTools) &&
      grant.deniedTools.includes(toolName)
    ) {
      return false;
    }
    if (grant.tools === "*") {
      allowed = true;
      continue;
    }
    if (Array.isArray(grant.tools) && grant.tools.includes(toolName)) {
      allowed = true;
    }
  }
  return allowed;
}

/**
 * 松散解析：接受 `null`/`undefined`（未配置）、数组、JSON 字符串、
 * `{ grants: [...] }` 包装、单个 grant 字面量。
 *
 * 非法项进 `invalid`（带下标与原因码），合法项照常保留——**不抛**（配置读错不该
 * 把整次工具调用炸掉）也**不静默吞**（否则「配置写错」会伪装成「未授权」）。
 */
export function parseMcpToolGrants(raw: unknown): ParsedMcpToolGrants {
  if (raw === null || raw === undefined) return { grants: [], invalid: [] };

  if (typeof raw === "string") {
    const text = raw.trim();
    // 空串 = 没配置（不是「配置了一个空列表」）。
    if (!text) return { grants: [], invalid: [] };
    try {
      return parseMcpToolGrants(JSON.parse(text) as unknown);
    } catch (err) {
      return {
        grants: [],
        invalid: [
          { index: -1, reason: "not_json", detail: describeJsonError(err) },
        ],
      };
    }
  }

  if (Array.isArray(raw)) return parseGrantList(raw);

  if (typeof raw === "object") {
    const wrapper = raw as { grants?: unknown };
    // 只认 `{ grants: [...] }` 这一种包装（配置行常带兄弟字段），其余当单个 grant。
    if ("grants" in wrapper) return parseMcpToolGrants(wrapper.grants);
    return parseGrantList([raw]);
  }

  return {
    grants: [],
    invalid: [
      {
        index: 0,
        reason: "not_grant",
        detail: `expected object or array of grants, got ${describeType(raw)}`,
      },
    ],
  };
}

/** 判定结果里「放行」的一支。 */
export interface McpToolCallAllowed {
  readonly allowed: true;
  /** 本次判定用的 grant 快照；`null` = 该会话没有配置 grant（放行 = 保持现状）。 */
  readonly grants: readonly McpToolGrant[] | null;
  readonly source: "no_grants" | "granted";
  readonly invalid: readonly McpToolGrantInvalid[];
}

/** 判定结果里「拒绝」的一支。 */
export interface McpToolCallDenied {
  readonly allowed: false;
  readonly grants: readonly McpToolGrant[];
  readonly reason: typeof MCP_TOOL_NOT_GRANTED;
  /** 可直接塞进 tool 错误/文本的可读理由（含拒绝原因码、server、tool）。 */
  readonly message: string;
  readonly invalid: readonly McpToolGrantInvalid[];
}

export type McpToolCallDecision = McpToolCallAllowed | McpToolCallDenied;

/** 拒绝原因码（稳定串，权限/审计侧可按它聚合，不要改成自由文本）。 */
export const MCP_TOOL_NOT_GRANTED = "mcp_tool_not_granted";

/**
 * `call_mcp_tool` 的前置判据。
 *
 * - `grants` 为 `null`/`undefined` ⇒ **放行**（本切片不介入，行为不变）；
 * - 显式空数组 ⇒ **拒绝**（已配置且一个都不允许，fail-closed）。
 */
export function decideMcpToolCall(
  grants: readonly McpToolGrant[] | null | undefined,
  serverId: string,
  toolName: string,
  invalid: readonly McpToolGrantInvalid[] = [],
): McpToolCallDecision {
  if (grants === null || grants === undefined) {
    return { allowed: true, grants: null, source: "no_grants", invalid };
  }
  const snapshot = Array.isArray(grants) ? grants : [];
  if (isMcpToolGranted(snapshot, serverId, toolName)) {
    return { allowed: true, grants: snapshot, source: "granted", invalid };
  }
  return {
    allowed: false,
    grants: snapshot,
    reason: MCP_TOOL_NOT_GRANTED,
    message: notGrantedMessage(serverId, toolName, invalid),
    invalid,
  };
}

export interface McpToolListingStats {
  readonly tools: { readonly visible: number; readonly total: number };
  readonly servers: { readonly visible: number; readonly total: number };
}

/**
 * `list_mcp_tools` 结果的授权过滤：只留被 grant 的工具；一台 server 上一个都没留
 * 就整台隐藏（否则「看得见但调不动」只是把拒绝拖到下一步）。
 *
 * `grants` 为 `null`/`undefined` ⇒ 原样返回**且没有 note**（结果与今天逐字节一致）。
 * 返回的 `listing` 保持入参类型，额外字段（`name`/`status`/`truncated`/
 * `listingMaxBytes` 等）原样带过。
 */
export function filterMcpToolListing<
  T extends { readonly name: string },
  S extends { readonly serverId: string; readonly tools: readonly T[] },
  L extends { readonly servers: readonly S[] },
>(
  listing: L,
  grants: readonly McpToolGrant[] | null | undefined,
  invalid: readonly McpToolGrantInvalid[] = [],
): { listing: L; note?: string } {
  if (grants === null || grants === undefined) return { listing };
  const servers: S[] = [];
  const totalServers = (listing.servers ?? []).length;
  let totalTools = 0;
  let visibleTools = 0;
  for (const server of listing.servers ?? []) {
    const tools = (server.tools ?? []).filter((tool) =>
      isMcpToolGranted(grants, server.serverId, tool.name),
    );
    totalTools += (server.tools ?? []).length;
    visibleTools += tools.length;
    if (tools.length > 0) servers.push({ ...server, tools });
  }
  const note = listingNote(
    {
      tools: { visible: visibleTools, total: totalTools },
      servers: { visible: servers.length, total: totalServers },
    },
    invalid,
  );
  return { listing: { ...listing, servers }, note };
}

/** 端口入参：只暴露会话身份，够写「这次调用是哪个会话发起的」。 */
export interface McpToolGrantContext {
  readonly sessionId?: string;
  readonly actor?: { readonly id?: number };
}

/**
 * 可注入的 grants **真相源**端口。
 *
 * 契约：返回**原始配置值**（数组 / JSON 字符串 / `{ grants: [...] }` 包装 /
 * `null`），校验与归一化交给 `parseMcpToolGrants`——端口只读，不做判定。
 *
 * 返回值 `null`/`undefined` = 该会话没有配置 grant ⇒ 维持今天的行为（放行）。
 * **不要**在「读不到」时返回 `[]`：`[]` 是「已配置且一个都不允许」，会 fail-closed。
 *
 * 端口抛错会原样向上抛（不 catch、不变放行）——授权真相源不可用时不允许靠
 * 「读失败 ⇒ 当作没配置」把口子开开。
 */
export abstract class McpToolGrantPort {
  abstract resolveMcpToolGrants(
    ctx: McpToolGrantContext,
  ): Promise<unknown> | unknown;
}

/** 默认端口：恒定「未配置 grant」。装配不上真相源时行为与本切片之前一致。 */
export class NoMcpToolGrantPort extends McpToolGrantPort {
  resolveMcpToolGrants(): unknown {
    return null;
  }
}

export interface McpToolCallGrantInput {
  /** 真相源端口；`null`/`undefined`（未装配）⇒ 放行，行为不变。 */
  readonly port?: McpToolGrantPort | null;
  readonly ctx?: McpToolGrantContext | null;
  readonly serverId: string;
  readonly toolName: string;
}

/**
 * `call_mcp_tool` 的执法入口（异步版：读端口 → 解析 → 判定）。
 *
 * 调用方（`tool-binder.service.ts`）在真正 `mcp.callAgentTool(...)` **之前**调用它；
 * `allowed === false` 时不要把请求发给远端，按 `message` 让本次工具调用失败。
 *
 * **判定写法**：用 `if (verdict.allowed === false)`（或 `!== true`）。不要写
 * `if (!verdict.allowed)`——本项目 tsconfig 是 `strictNullChecks: false`，布尔字面量
 * 判别式上真值收窄不生效，`verdict.message` 会报"属性不存在"（实测）。
 */
export async function enforceMcpToolCallGrant(
  input: McpToolCallGrantInput,
): Promise<McpToolCallDecision> {
  const raw = await resolveRawGrants(input.port, input.ctx);
  if (raw === null) {
    return { allowed: true, grants: null, source: "no_grants", invalid: [] };
  }
  const parsed = parseMcpToolGrants(raw);
  return decideMcpToolCall(
    parsed.grants,
    input.serverId,
    input.toolName,
    parsed.invalid,
  );
}

export interface McpToolListingGrantInput<
  T extends { readonly name: string },
  S extends { readonly serverId: string; readonly tools: readonly T[] },
  L extends { readonly servers: readonly S[] },
> {
  readonly port?: McpToolGrantPort | null;
  readonly ctx?: McpToolGrantContext | null;
  readonly listing: L;
}

/**
 * `list_mcp_tools` 的执法入口（异步版）：读端口 → 解析 → 过滤 + note。
 *
 * 未装配端口（`port` 缺失）或端口返回 `null` ⇒ `listing` 原样、无 `note`。
 */
export async function filterMcpToolListingByGrants<
  T extends { readonly name: string },
  S extends { readonly serverId: string; readonly tools: readonly T[] },
  L extends { readonly servers: readonly S[] },
>(
  input: McpToolListingGrantInput<T, S, L>,
): Promise<{ listing: L; note?: string }> {
  const raw = await resolveRawGrants(input.port, input.ctx);
  if (raw === null) return { listing: input.listing };
  const parsed = parseMcpToolGrants(raw);
  return filterMcpToolListing(input.listing, parsed.grants, parsed.invalid);
}

// ───────────────────────────────── 内部 ─────────────────────────────────

async function resolveRawGrants(
  port: McpToolGrantPort | null | undefined,
  ctx: McpToolGrantContext | null | undefined,
): Promise<unknown> {
  if (!port) return null;
  const raw = await port.resolveMcpToolGrants(ctx ?? {});
  // 端口返回 undefined 与 null 同义：没配置。端口抛错不在这里兜。
  return raw === undefined ? null : raw;
}

function parseGrantList(items: readonly unknown[]): ParsedMcpToolGrants {
  const grants: McpToolGrant[] = [];
  const invalid: McpToolGrantInvalid[] = [];
  items.forEach((item, index) => {
    const parsed = parseOneGrant(item, index);
    if ("grant" in parsed) grants.push(parsed.grant);
    else invalid.push(parsed.invalid);
  });
  return { grants, invalid };
}

function parseOneGrant(
  item: unknown,
  index: number,
): { grant: McpToolGrant } | { invalid: McpToolGrantInvalid } {
  const fail = (reason: McpToolGrantInvalidReason, detail: string) => ({
    invalid: { index, reason, detail },
  });
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return fail("not_grant", `expected object, got ${describeType(item)}`);
  }
  const raw = item as Record<string, unknown>;

  const serverId = typeof raw.serverId === "string" ? raw.serverId.trim() : "";
  if (!serverId) {
    return fail("missing_server_id", "serverId must be a non-empty string");
  }

  const tools = normalizeToolNameList(raw.tools);
  if (tools === null) {
    return fail(
      "invalid_tools",
      `tools must be "*" or an array of tool names, got ${describeType(raw.tools)}`,
    );
  }
  if (tools !== "*" && tools.length === 0) {
    return fail(
      "empty_tools",
      "tools is an empty array (grants nothing); omit the entry instead",
    );
  }

  let deniedTools: string[] | undefined;
  if (raw.deniedTools !== undefined && raw.deniedTools !== null) {
    const denied = normalizeToolNameList(raw.deniedTools);
    if (denied === null || denied === "*" || denied.length === 0) {
      return fail(
        "invalid_denied_tools",
        "deniedTools must be a non-empty array of tool names",
      );
    }
    deniedTools = denied;
  }

  return {
    grant: {
      serverId,
      tools: tools === "*" ? "*" : tools,
      ...(deniedTools ? { deniedTools } : {}),
    },
  };
}

/**
 * `"*"` → 字面量；数组 → trim/去空/去重后的名字；其余 → `null`（非法）。
 * 数组里出现非字符串元素时整项判非法，不静默丢元素（丢了就变成"少拒一个"）。
 */
function normalizeToolNameList(raw: unknown): string[] | "*" | null {
  if (raw === "*") return "*";
  if (!Array.isArray(raw)) return null;
  const names: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") return null;
    const name = entry.trim();
    if (!name) return null;
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

function notGrantedMessage(
  serverId: string,
  toolName: string,
  invalid: readonly McpToolGrantInvalid[],
): string {
  const invalidClause =
    invalid.length > 0
      ? ` ${invalid.length} invalid MCP tool grant ${invalid.length === 1 ? "entry was" : "entries were"} ignored (${invalid
          .slice(0, 3)
          .map((item) => `#${item.index}:${item.reason}`)
          .join(", ")}).`
      : "";
  return (
    `MCP tool not granted (${MCP_TOOL_NOT_GRANTED}): server=${serverId} tool=${toolName}. ` +
    `This session's MCP tool grants do not allow it.${invalidClause} ` +
    "Call list_mcp_tools to see the granted subset."
  );
}

function listingNote(
  stats: McpToolListingStats,
  invalid: readonly McpToolGrantInvalid[],
): string {
  const hiddenServers = stats.servers.total - stats.servers.visible;
  const clauses = [
    `MCP tool grants applied: ${stats.tools.visible}/${stats.tools.total} tool(s) visible across ${stats.servers.visible}/${stats.servers.total} server(s)`,
  ];
  if (hiddenServers > 0) {
    clauses.push(
      `${hiddenServers} server(s) hidden (no tool on them is granted)`,
    );
  }
  if (invalid.length > 0) {
    clauses.push(
      `${invalid.length} invalid grant ${invalid.length === 1 ? "entry" : "entries"} ignored`,
    );
  }
  clauses.push(
    `call_mcp_tool accepts only the granted subset (otherwise ${MCP_TOOL_NOT_GRANTED})`,
  );
  return `${clauses.join("; ")}.`;
}

function describeType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function describeJsonError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return `JSON.parse failed: ${message.slice(0, 120)}`;
}
