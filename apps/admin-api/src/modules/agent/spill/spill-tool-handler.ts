import { Injectable } from "@nestjs/common";

import type {
  AgentApiClient,
  ToolInvokeContext,
} from "../tools/agent-api.client";
import type { AgentToolSpec } from "../tools/tool-registry";
import {
  AgentSpillService,
  type ReadSpillForSessionResult,
} from "./spill.service";
import { READ_SPILL_TOOL_SPEC } from "./spill.tool-specs";
import {
  SPILL_DEFAULT_READ_LIMIT,
  buildSpillLocator,
  extractSpillArtifactId,
} from "./spill.util";

/**
 * W45-2（F1）：`read_spill` 只读工具回读处理器。
 *
 * 设计约束：
 *  - 只读工具（`tier: "read"`、`effectBound: "call"`、`resourceKind: "none"`）；
 *  - `sessionId` 严格且唯一来自执行上下文 `ToolInvokeContext.sessionId`，参数表拒收
 *    `sessionId` 与任何未知字段，底层按 `(id, sessionId)` 过滤，杜绝跨会话读取；
 *  - 同时兼容 `locator`（`[SPILL:<uuid>]` 或裸 UUID）与 `spillId`（UUID 别名）；
 *  - 支持 `offset` / `limit` 字符分页与 `grep` 关键词/正则行过滤（自动降级高危或非法正则）。
 */

export const READ_SPILL_TOOL_NAME = "read_spill";

/** 单次 `read_spill` 返还字符数硬上限，防模型传极大 limit 反向撑爆上下文窗口。 */
export const READ_SPILL_MAX_LIMIT = 32_000;
/** `grep` 过滤表达式最大字符数。 */
export const READ_SPILL_MAX_GREP_CHARS = 256;

const READ_SPILL_ALLOWED_KEYS = new Set<string>([
  "locator",
  "spillId",
  "offset",
  "limit",
  "grep",
]);

/** Handler 依赖的最小服务端口（便于单测替身与 ModuleRef 惰性解析）。 */
export type SpillToolServicePort = Pick<AgentSpillService, "readForSession">;

export interface ReadSpillToolDeps {
  readonly sessionId: string;
  readonly resolveService: () => SpillToolServicePort;
}

export interface ParsedReadSpillToolArgs {
  readonly id: string;
  readonly locator: string;
  readonly offset: number;
  readonly limit: number;
  readonly grep?: string;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * 校验并归一化 LLM 传入的 `read_spill` 参数。
 * 未知字段（含尝试伪造的 `sessionId`）在参数闸显式拒绝。
 */
export function parseReadSpillToolArgs(
  rawArgs: unknown,
): ParsedReadSpillToolArgs {
  if (
    rawArgs === null ||
    rawArgs === undefined ||
    typeof rawArgs !== "object" ||
    Array.isArray(rawArgs)
  ) {
    throw new Error(`${READ_SPILL_TOOL_NAME}: 参数必须是对象`);
  }

  const raw = rawArgs as Record<string, unknown>;
  const unknownKeys = Object.keys(raw).filter(
    (key) => !READ_SPILL_ALLOWED_KEYS.has(key),
  );
  if (unknownKeys.length > 0) {
    throw new Error(
      `${READ_SPILL_TOOL_NAME}: 不接受参数 ${unknownKeys.join(", ")}` +
        "（会话身份由执行上下文自动注入，参数里不得传递未知字段）",
    );
  }

  let locatorId: string | null = null;
  if (raw.locator !== undefined && raw.locator !== null) {
    if (!nonEmptyString(raw.locator)) {
      throw new Error(
        `${READ_SPILL_TOOL_NAME}: locator 必须是非空字符串（形如 [SPILL:<uuid>] 或 UUID）`,
      );
    }
    locatorId = extractSpillArtifactId(raw.locator);
    if (!locatorId) {
      throw new Error(
        `${READ_SPILL_TOOL_NAME}: locator 格式无效，应为 [SPILL:<uuid>] 或合法 UUID`,
      );
    }
  }

  let spillIdValue: string | null = null;
  if (raw.spillId !== undefined && raw.spillId !== null) {
    if (!nonEmptyString(raw.spillId)) {
      throw new Error(
        `${READ_SPILL_TOOL_NAME}: spillId 必须是非空 UUID 字符串`,
      );
    }
    spillIdValue = extractSpillArtifactId(raw.spillId);
    if (!spillIdValue) {
      throw new Error(
        `${READ_SPILL_TOOL_NAME}: spillId 格式无效，应为合法 UUID 或 [SPILL:<uuid>]`,
      );
    }
  }

  if (
    locatorId &&
    spillIdValue &&
    locatorId.toLowerCase() !== spillIdValue.toLowerCase()
  ) {
    throw new Error(
      `${READ_SPILL_TOOL_NAME}: locator 与 spillId 指向不同溢写记录，请只传其一或保持一致`,
    );
  }

  const id = locatorId ?? spillIdValue;
  if (!id) {
    throw new Error(
      `${READ_SPILL_TOOL_NAME}: 必须提供 locator（[SPILL:<uuid>]）或 spillId（UUID）`,
    );
  }

  let offset = 0;
  if (raw.offset !== undefined && raw.offset !== null) {
    if (
      typeof raw.offset !== "number" ||
      !Number.isInteger(raw.offset) ||
      raw.offset < 0
    ) {
      throw new Error(`${READ_SPILL_TOOL_NAME}: offset 必须是非负整数`);
    }
    offset = raw.offset;
  }

  let limit = SPILL_DEFAULT_READ_LIMIT;
  if (raw.limit !== undefined && raw.limit !== null) {
    if (
      typeof raw.limit !== "number" ||
      !Number.isInteger(raw.limit) ||
      raw.limit < 1
    ) {
      throw new Error(`${READ_SPILL_TOOL_NAME}: limit 必须是正整数`);
    }
    limit = Math.min(raw.limit, READ_SPILL_MAX_LIMIT);
  }

  let grep: string | undefined;
  if (raw.grep !== undefined && raw.grep !== null) {
    if (typeof raw.grep !== "string") {
      throw new Error(`${READ_SPILL_TOOL_NAME}: grep 必须是字符串`);
    }
    if (raw.grep.length > READ_SPILL_MAX_GREP_CHARS) {
      throw new Error(
        `${READ_SPILL_TOOL_NAME}: grep 长度不能超过 ${READ_SPILL_MAX_GREP_CHARS} 字符`,
      );
    }
    if (raw.grep.length > 0) {
      grep = raw.grep;
    }
  }

  return {
    id,
    locator: buildSpillLocator(id),
    offset,
    limit,
    ...(grep !== undefined ? { grep } : {}),
  };
}

/**
 * 纯函数执行体：`read_spill`（零 DI 依赖，供 `ToolBinderService` 与单测直接复用）。
 */
export async function executeReadSpillTool(
  args: Record<string, unknown> | null | undefined,
  deps: ReadSpillToolDeps,
): Promise<ReadSpillForSessionResult> {
  if (!nonEmptyString(deps.sessionId)) {
    throw new Error(
      `${READ_SPILL_TOOL_NAME}: 工具执行上下文缺少 sessionId（内部装配错误）`,
    );
  }
  const parsed = parseReadSpillToolArgs(args);
  const service = deps.resolveService();
  return service.readForSession(deps.sessionId, parsed.locator, {
    offset: parsed.offset,
    limit: parsed.limit,
    ...(parsed.grep !== undefined ? { grep: parsed.grep, regex: true } : {}),
  });
}

/**
 * 便捷绑定辅助：在 `ToolBinderService` 内一行把 `read_spill` 挂到 `AgentApiClient`。
 * 惰性解析服务（与 `bindAttachmentTools` / `bindDeliverablesTools` 同款，不造模块环）。
 */
export function bindReadSpillTool(
  api: Pick<AgentApiClient, "register">,
  resolveService: () => SpillToolServicePort,
): void {
  api.register(READ_SPILL_TOOL_NAME, async (args, ctx) => {
    const sessionId = typeof ctx?.sessionId === "string" ? ctx.sessionId : "";
    return executeReadSpillTool(args, { sessionId, resolveService });
  });
}

/**
 * 可注入的 `read_spill` 工具处理器（由 `AgentSpillModule` 导出，供 `ToolBinderService`
 * 或 `AgentModule` 经 `ModuleRef` 解析并注册到 `AgentApiClient`）。
 */
@Injectable()
export class ReadSpillToolHandler {
  readonly toolName = READ_SPILL_TOOL_NAME;
  readonly spec: AgentToolSpec = READ_SPILL_TOOL_SPEC;

  constructor(private readonly spill: AgentSpillService) {}

  handle(
    args: Record<string, unknown> | null | undefined,
    ctx?: ToolInvokeContext,
  ): Promise<ReadSpillForSessionResult> {
    const sessionId = typeof ctx?.sessionId === "string" ? ctx.sessionId : "";
    return executeReadSpillTool(args, {
      sessionId,
      resolveService: () => this.spill,
    });
  }

  asToolHandler(): (
    args: Record<string, unknown>,
    ctx?: ToolInvokeContext,
  ) => Promise<ReadSpillForSessionResult> {
    return (args, ctx) => this.handle(args, ctx);
  }

  register(api: Pick<AgentApiClient, "register">): void {
    api.register(this.toolName, this.asToolHandler());
  }
}
