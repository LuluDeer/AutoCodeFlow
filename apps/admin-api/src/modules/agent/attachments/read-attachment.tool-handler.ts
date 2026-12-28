import { Injectable } from "@nestjs/common";

import type {
  AgentApiClient,
  ToolInvokeContext,
} from "../tools/agent-api.client";
import type { AgentToolSpec } from "../tools/tool-registry";
import {
  ATTACHMENT_TOOL_MAX_MAX_CHARS,
  ATTACHMENT_TOOL_MAX_QUERY_LENGTH,
  ATTACHMENT_TOOL_MAX_SHEET_NAME_LENGTH,
  ATTACHMENT_TOOL_MIN_MAX_CHARS,
} from "./agent-attachments.constants";
import {
  AgentAttachmentsService,
  type ReadAttachmentForToolOptions,
  type ToolAttachmentListResult,
  type ToolReadAttachmentResult,
} from "./agent-attachments.service";
import {
  LIST_ATTACHMENTS_TOOL_NAME,
  LIST_ATTACHMENTS_TOOL_SPEC,
  READ_ATTACHMENT_TOOL_NAME,
  READ_ATTACHMENT_TOOL_SPEC,
  READ_ATTACHMENT_TOOL_SPECS,
} from "./read-attachment.tool-specs";

export {
  LIST_ATTACHMENTS_TOOL_NAME,
  LIST_ATTACHMENTS_TOOL_SPEC,
  READ_ATTACHMENT_TOOL_NAME,
  READ_ATTACHMENT_TOOL_SPEC,
  READ_ATTACHMENT_TOOL_SPECS,
};

/**
 * W44-6（r78 G1）：跨轮附件只读工具（`list_attachments` / `read_attachment`）规格与执行体。
 *
 * 设计约束：
 *  - 两个工具均为 `tier: "read"`、`effectBound: "call"`、`resourceKind: "none"`：
 *    加入 `AGENT_INTERNAL_TOOL_SPECS` 后自动进入通用只读白名单（含 `employee_chat`、
 *    `employee_run`、`chat` 等会话类型），无需修改审批闸门清单；
 *  - `sessionId` **只**来自执行器注入的 `ToolInvokeContext.sessionId`，模型参数里不接受
 *    `sessionId`（任何未知键均在参数闸显式拒绝，防止跨会话探测）；
 *  - `read_attachment` 支持 `offset` / `maxChars` 分页回读、`query` 关键词聚焦摘录，
 *    以及针对 `.xlsx` 的 `sheetName` 工作表定向提取，避免大文档一次性撑爆模型上下文。
 */

const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LIST_ATTACHMENTS_ALLOWED_KEYS = new Set<string>([]);
const READ_ATTACHMENT_ALLOWED_KEYS = new Set<string>([
  "attachmentId",
  "offset",
  "maxChars",
  "query",
  "sheetName",
]);

/** Handler 依赖的最小服务端口（便于单测替身与惰性解析）。 */
export type AttachmentToolServicePort = Pick<
  AgentAttachmentsService,
  "listForTool" | "readForTool"
>;

export interface AttachmentToolDeps {
  readonly sessionId: string;
  readonly resolveService: () => AttachmentToolServicePort;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function assertObjectArgs(
  toolName: string,
  args: Record<string, unknown> | null | undefined,
  allowedKeys: ReadonlySet<string>,
): Record<string, unknown> {
  const normalized = args ?? {};
  if (
    normalized === null ||
    typeof normalized !== "object" ||
    Array.isArray(normalized)
  ) {
    throw new Error(`${toolName}: 参数必须是对象`);
  }
  const unknownKeys = Object.keys(normalized).filter(
    (k) => !allowedKeys.has(k),
  );
  if (unknownKeys.length > 0) {
    throw new Error(
      `${toolName}: 不接受参数 ${unknownKeys.join(", ")}` +
        "（会话身份由执行上下文自动注入，参数里不得传递未知字段）",
    );
  }
  return normalized;
}

/** 纯函数执行体：`list_attachments`（零 DI 依赖，供 `ToolBinderService` 与单测直接复用）。 */
export async function executeListAttachmentsTool(
  args: Record<string, unknown> | null | undefined,
  deps: AttachmentToolDeps,
): Promise<ToolAttachmentListResult> {
  if (!nonEmptyString(deps.sessionId)) {
    throw new Error(
      `${LIST_ATTACHMENTS_TOOL_NAME}: 工具执行上下文缺少 sessionId（内部装配错误）`,
    );
  }
  assertObjectArgs(
    LIST_ATTACHMENTS_TOOL_NAME,
    args,
    LIST_ATTACHMENTS_ALLOWED_KEYS,
  );
  const service = deps.resolveService();
  return service.listForTool(deps.sessionId);
}

/** 纯函数执行体：`read_attachment`（零 DI 依赖，供 `ToolBinderService` 与单测直接复用）。 */
export async function executeReadAttachmentTool(
  args: Record<string, unknown> | null | undefined,
  deps: AttachmentToolDeps,
): Promise<ToolReadAttachmentResult> {
  if (!nonEmptyString(deps.sessionId)) {
    throw new Error(
      `${READ_ATTACHMENT_TOOL_NAME}: 工具执行上下文缺少 sessionId（内部装配错误）`,
    );
  }
  const raw = assertObjectArgs(
    READ_ATTACHMENT_TOOL_NAME,
    args,
    READ_ATTACHMENT_ALLOWED_KEYS,
  );

  const attachmentId =
    typeof raw.attachmentId === "string" ? raw.attachmentId.trim() : "";
  if (!attachmentId || !UUID_SHAPE_RE.test(attachmentId)) {
    throw new Error(
      `${READ_ATTACHMENT_TOOL_NAME}: attachmentId 必须是合法 UUID（请先调用 list_attachments 获取）`,
    );
  }

  const opts: ReadAttachmentForToolOptions = {};
  if (raw.offset !== undefined) {
    if (
      typeof raw.offset !== "number" ||
      !Number.isInteger(raw.offset) ||
      raw.offset < 0
    ) {
      throw new Error(`${READ_ATTACHMENT_TOOL_NAME}: offset 必须是非负整数`);
    }
    opts.offset = raw.offset;
  }

  if (raw.maxChars !== undefined) {
    if (
      typeof raw.maxChars !== "number" ||
      !Number.isInteger(raw.maxChars) ||
      raw.maxChars < ATTACHMENT_TOOL_MIN_MAX_CHARS ||
      raw.maxChars > ATTACHMENT_TOOL_MAX_MAX_CHARS
    ) {
      throw new Error(
        `${READ_ATTACHMENT_TOOL_NAME}: maxChars 必须是 ${ATTACHMENT_TOOL_MIN_MAX_CHARS}..${ATTACHMENT_TOOL_MAX_MAX_CHARS} 之间的整数`,
      );
    }
    opts.maxChars = raw.maxChars;
  }

  if (raw.query !== undefined) {
    if (typeof raw.query !== "string") {
      throw new Error(`${READ_ATTACHMENT_TOOL_NAME}: query 必须是字符串`);
    }
    const trimmedQuery = raw.query.trim();
    if (!trimmedQuery) {
      throw new Error(`${READ_ATTACHMENT_TOOL_NAME}: query 不能为空白字符串`);
    }
    if (trimmedQuery.length > ATTACHMENT_TOOL_MAX_QUERY_LENGTH) {
      throw new Error(
        `${READ_ATTACHMENT_TOOL_NAME}: query 长度不能超过 ${ATTACHMENT_TOOL_MAX_QUERY_LENGTH} 字符`,
      );
    }
    opts.query = trimmedQuery;
  }

  if (raw.sheetName !== undefined) {
    if (typeof raw.sheetName !== "string") {
      throw new Error(`${READ_ATTACHMENT_TOOL_NAME}: sheetName 必须是字符串`);
    }
    const trimmedSheet = raw.sheetName.trim();
    if (!trimmedSheet) {
      throw new Error(
        `${READ_ATTACHMENT_TOOL_NAME}: sheetName 不能为空白字符串`,
      );
    }
    if (trimmedSheet.length > ATTACHMENT_TOOL_MAX_SHEET_NAME_LENGTH) {
      throw new Error(
        `${READ_ATTACHMENT_TOOL_NAME}: sheetName 长度不能超过 ${ATTACHMENT_TOOL_MAX_SHEET_NAME_LENGTH} 字符`,
      );
    }
    opts.sheetName = trimmedSheet;
  }

  const service = deps.resolveService();
  return service.readForTool(deps.sessionId, attachmentId, opts);
}

/**
 * 便捷绑定辅助：主 agent 在 `ToolBinderService` 内一行把两个附件工具挂到 `AgentApiClient`。
 * 惰性解析服务（与 `bindDeliverablesTools` 同款，参数闸先跑、不造模块循环依赖）。
 */
export function bindAttachmentTools(
  api: Pick<AgentApiClient, "register">,
  resolveService: () => AttachmentToolServicePort,
): void {
  api.register(LIST_ATTACHMENTS_TOOL_NAME, async (args, ctx) => {
    const sessionId = typeof ctx?.sessionId === "string" ? ctx.sessionId : "";
    return executeListAttachmentsTool(args, { sessionId, resolveService });
  });

  api.register(READ_ATTACHMENT_TOOL_NAME, async (args, ctx) => {
    const sessionId = typeof ctx?.sessionId === "string" ? ctx.sessionId : "";
    return executeReadAttachmentTool(args, { sessionId, resolveService });
  });
}

/**
 * NestJS 可注入的附件工具处理器（供 `AgentAttachmentsModule` 导出与 DI 消费）。
 */
@Injectable()
export class ReadAttachmentToolHandler {
  constructor(private readonly attachments: AgentAttachmentsService) {}

  readonly specs: readonly AgentToolSpec[] = READ_ATTACHMENT_TOOL_SPECS;

  handleListAttachments(
    args: Record<string, unknown> | null | undefined,
    ctx?: Pick<ToolInvokeContext, "sessionId">,
  ): Promise<ToolAttachmentListResult> {
    const sessionId = typeof ctx?.sessionId === "string" ? ctx.sessionId : "";
    return executeListAttachmentsTool(args, {
      sessionId,
      resolveService: () => this.attachments,
    });
  }

  handleReadAttachment(
    args: Record<string, unknown> | null | undefined,
    ctx?: Pick<ToolInvokeContext, "sessionId">,
  ): Promise<ToolReadAttachmentResult> {
    const sessionId = typeof ctx?.sessionId === "string" ? ctx.sessionId : "";
    return executeReadAttachmentTool(args, {
      sessionId,
      resolveService: () => this.attachments,
    });
  }

  bindTo(api: Pick<AgentApiClient, "register">): void {
    bindAttachmentTools(api, () => this.attachments);
  }
}
