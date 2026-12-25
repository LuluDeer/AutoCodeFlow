/**
 * C05 · `remember` 工具：员工会话在运行期把一条**受控**记忆写下来。
 *
 * ## 边界（本文件只做归属收窄与委派）
 *
 *  1. 身份：`employeeId` 与 owner 只从**服务端写入**的会话字段解析
 *     （`createdBy` = `user:<id>`/`user:<username>` + `contextJson.employeeId`），
 *     复用 `private-memory-context` 的 `resolvePrivateMemorySubject`——
 *     与上下文注入同一套判据，不新造第二份主体解析。模型给的参数里没有
 *     员工/属主/会话字段（给了也照样拒绝）。
 *  2. 域：默认**只允许 private**。`role`（岗位共享，别的持授权用户也读得到）
 *     与 `task`（挂线程 + TTL）必须由装配方显式放开（`allowedScopes`）——
 *     工具本身不替治理面做决定。
 *  3. 写入：一律委派 `RememberFactService.rememberFact`（校验 / 去重 / 溯源 /
 *     审计四条口径只有一份实现）。工具侧只做参数形状与失败原因翻译。
 *
 * ## 为什么 `freeTextFields: ["text"]`
 *
 * 记忆正文是自然语言，本来就会出现换行、`$`、`|`、`;`、`../`。危险模式扫描
 * 针对的是「会被拼进 shell/路径/URL 的值」，对这类字段无差别套用会把正常
 * 记笔记判成攻击（与 `sop_draft` 同一个教训）。正文只做长度闸（1..500），
 * 且落库走参数化 SQL，没有拼接点。
 *
 * ## 注册与授权
 *
 * 本文件**不**改 `tool-registry.ts`：`REMEMBER_TOOL_SPEC` 由注册表 import
 * 后进入 `AGENT_TOOL_SPECS`，`SESSION_TOOL_ALLOWLIST` 是否放行由治理面决定。
 * 刻意**默认不授予任何会话**：一个能把模型输出写进未来提示面的工具，必须先
 * 有「哪些会话、哪个域」的明确决定，而不是随注册表自动获得。
 */

import type { AgentToolSpec } from "./tool-registry";
import { resolvePrivateMemorySubject } from "../../memory/private-memory-context";
import type {
  RememberFactInput,
  RememberFactResult,
  RememberFactScope,
} from "../../memory/remember-fact.service";

/**
 * 工具规格。
 *
 * - `tier: "write"`：写面，受全局写审批策略约束；
 * - `effectBound: "persisted"`：写入的内容**会进后续提示**（下次上下文组装
 *   时被注入），效果不随本次调用收敛——按 C1 的口径必须声明为 persisted；
 * - `resourceKind: "none"`：不绑定 application/executor/task/project/sop
 *   任何既有资源（记忆行不是这五类之一），scope 校验因此不适用；
 * - 不设 `approvalRequired`：private 域的记忆是「模型记笔记」，逐条人工点头
 *   会让无人值守会话彻底无法沉淀；role/task 域的更高门槛由能力集与
 *   `allowedScopes` 在装配处表达（见文件头「边界」第 2 条）。
 */
export const REMEMBER_TOOL_SPEC: AgentToolSpec = {
  name: "remember",
  description:
    "Persist ONE durable memory fact for the current employee, scoped to " +
    "this user's private memory by default. Use it for knowledge worth " +
    "recalling in later turns (a stable preference, a confirmed fact, a " +
    "reusable lesson) — not for narrating progress, and not for secrets. " +
    "Identical text under the same scope is deduplicated: the second write " +
    "returns duplicate=true with the existing memory id and creates no row.",
  parameters: {
    type: "object",
    properties: {
      scope: {
        type: "string",
        enum: ["private", "role", "task"],
        description:
          "Memory scope. private = this user only (default and always " +
          "allowed); role = shared by everyone working this employee; " +
          "task = attached to the current task thread with a TTL. role/task " +
          "are rejected unless the session was granted them.",
      },
      kind: {
        type: "string",
        enum: ["fact", "episode", "experience"],
        description:
          "Memory kind: fact = stable fact/preference, experience = " +
          "reusable lesson, episode = what happened in a work item.",
      },
      text: {
        type: "string",
        minLength: 1,
        maxLength: 500,
        description:
          "One self-contained sentence (1..500 characters). Write it so it " +
          "still makes sense when read alone in a later session.",
      },
    },
    required: ["scope", "kind", "text"],
    additionalProperties: false,
  },
  tier: "write",
  effectBound: "persisted",
  resourceKind: "none",
  freeTextFields: ["text"],
};

/** 工具只读会话的这几个字段（与 `PrivateMemorySessionLike` 同形）。 */
export interface RememberSessionSnapshot {
  readonly kind?: string | null;
  readonly createdBy?: string | null;
  readonly contextJson?: Record<string, unknown> | null;
}

/** per-call 身份（由 `execute` 入口重建，模型不可控）。 */
export interface RememberToolContext {
  readonly sessionId: string;
  readonly stepId: string | null;
}

/** 装配口：三个函数都由调用方（工具执行器）注入，本文件不碰 DI。 */
export interface RememberToolDeps {
  loadSession(sessionId: string): Promise<RememberSessionSnapshot | null>;
  rememberFact(input: RememberFactInput): Promise<RememberFactResult>;
  /**
   * `user:<username>` → users.id（`user:<数字id>` 主体不需要，直接用数字）。
   * 缺席即「username 主体不可解析」，工具 fail-closed 拒绝写入。
   */
  resolveOwnerUserId?(owner: string): Promise<number | null>;
  /** 允许的域；缺省只有 `["private"]`（放开 role/task 是治理决定）。 */
  allowedScopes?: readonly RememberFactScope[];
}

/** 工具可见的参数白名单：身份/属主/会话一律不接受。 */
const ALLOWED_KEYS = ["scope", "kind", "text"] as const;
const DEFAULT_ALLOWED_SCOPES: readonly RememberFactScope[] = ["private"];
const MEMORY_KINDS = ["fact", "episode", "experience"] as const;

/** AppError 的结构判定（不 import 它，保持工具文件零框架依赖）。 */
function isAppErrorLike(
  err: unknown,
): err is { errorCode: string; message: string } {
  return (
    !!err &&
    typeof err === "object" &&
    typeof (err as { errorCode?: unknown }).errorCode === "string"
  );
}

/**
 * 执行体：校验 → 解析主体 → 委派写入。
 *
 * 失败一律抛普通 `Error`（执行器把它翻成 `invalid_params`/`tool_error`），
 * 文案里带稳定原因，便于模型理解「为什么不写」而不是盲目重试。
 */
export async function executeRememberTool(
  args: Record<string, unknown>,
  ctx: RememberToolContext | null | undefined,
  deps: RememberToolDeps,
): Promise<unknown> {
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("remember: 参数必须是对象");
  }
  const rejected = Object.keys(args).filter(
    (key) => !(ALLOWED_KEYS as readonly string[]).includes(key),
  );
  if (rejected.length > 0) {
    throw new Error(
      `remember: 不允许的参数 ${rejected.join(", ")}（员工/属主/会话由服务端按` +
        "会话归属推导，工具不接受控制参数）",
    );
  }

  const allowedScopes = deps.allowedScopes ?? DEFAULT_ALLOWED_SCOPES;
  const scope = typeof args.scope === "string" ? args.scope.trim() : "";
  if (!(allowedScopes as readonly string[]).includes(scope)) {
    throw new Error(
      `remember: scope 仅允许 ${allowedScopes.join("/")}（本会话未授予` +
        `「${scope || "空"}」）`,
    );
  }
  const kind = typeof args.kind === "string" ? args.kind.trim() : "";
  if (!(MEMORY_KINDS as readonly string[]).includes(kind)) {
    throw new Error(`remember: kind 仅接受 ${MEMORY_KINDS.join("/")}`);
  }
  const text = typeof args.text === "string" ? args.text : "";
  if (!text.trim()) {
    throw new Error("remember: text 不能为空");
  }

  const sessionId = ctx?.sessionId;
  if (typeof sessionId !== "string" || !sessionId) {
    throw new Error("remember: 缺少会话上下文，未写入");
  }
  const session = await deps.loadSession(sessionId);
  if (!session) {
    throw new Error("remember: 会话不存在，未写入");
  }
  // 主体判据与上下文注入同源：只认服务端写入的 createdBy + contextJson.employeeId。
  const subject = resolvePrivateMemorySubject(session);
  if (!subject) {
    throw new Error(
      "remember: 会话主体不可证明（createdBy 不是 user:<id> 或缺少 " +
        "contextJson.employeeId），拒绝写入",
    );
  }
  let ownerUserId = subject.ownerUserId;
  if (ownerUserId === undefined) {
    const resolved = await deps.resolveOwnerUserId?.(subject.ownerUsername);
    if (!Number.isInteger(resolved) || (resolved as number) <= 0) {
      throw new Error(
        `remember: 无法解析会话用户主体「${subject.ownerUsername}」，拒绝写入`,
      );
    }
    ownerUserId = resolved as number;
  }

  let result: RememberFactResult;
  try {
    result = await deps.rememberFact({
      employeeId: subject.employeeId,
      ownerUserId,
      scope: scope as RememberFactScope,
      kind: kind as RememberFactInput["kind"],
      text,
      sourceSessionId: sessionId,
      sourceStepId: ctx?.stepId ?? null,
    });
  } catch (err: unknown) {
    if (isAppErrorLike(err)) {
      throw new Error(`remember: ${err.errorCode}: ${err.message}`);
    }
    throw new Error(
      `remember: 写入失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }

  return {
    ok: true,
    memoryId: result.id,
    scope: result.scope,
    kind: result.kind,
    duplicate: result.duplicate,
  };
}
