import { Injectable } from "@nestjs/common";

import type {
  AgentApiClient,
  ToolInvokeContext,
} from "../tools/agent-api.client";
import type { AgentToolSpec } from "../tools/tool-registry";
import {
  ATTACHMENT_TOOL_DEFAULT_MAX_CHARS,
  ATTACHMENT_TOOL_MAX_MAX_CHARS,
  ATTACHMENT_TOOL_MIN_MAX_CHARS,
} from "./agent-attachments.constants";
import {
  AgentAttachmentsService,
  type ReadAttachmentForToolOptions,
  type ToolAttachmentListResult,
  type ToolReadAttachmentResult,
} from "./agent-attachments.service";

/**
 * W44-6（r78 G1）：跨轮附件只读工具（`list_attachments` / `read_attachment`）规格与执行体。
 *
 * 设计约束：
 *  - 两个工具均为 `tier: "read"`、`effectBound: "call"`、`resourceKind: "none"`：
 *    加入 `AGENT_INTERNAL_TOOL_SPECS` 后自动进入通用只读白名单（含 `employee_chat`、
 *    `employee_run`、`chat` 等会话类型），无需修改审批闸门清单；
 *  - `sessionId` **只**来自执行器注入的 `ToolInvokeContext.sessionId`，模型参数里不接受
 *    `sessionId`（任何未知键均在参数闸显式拒绝，防止跨会话探测）；
 *  - `read_attachment` 支持 `offset` / `maxChars` 分页回读，避免大报表一次性撑爆模型上下文。
 */

export const LIST_ATTACHMENTS_TOOL_NAME = "list_attachments";
export const READ_ATTACHMENT_TOOL_NAME = "read_attachment";

const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LIST_ATTACHMENTS_ALLOWED_KEYS = new Set<string>([]);
const READ_ATTACHMENT_ALLOWED_KEYS = new Set<string>([
  "attachmentId",
  "offset",
  "maxChars",
]);

export const LIST_ATTACHMENTS_TOOL_SPEC: AgentToolSpec = {
  name: LIST_ATTACHMENTS_TOOL_NAME,
  description:
    "List persisted attachments uploaded to the current session (reports, CSV/JSON/Markdown/logs, screenshots, documents). " +
    "Returns lightweight metadata only (id, filename, mimeType, kind, sizeBytes, redacted, hasText, charCount, createdAt) " +
    "without full content. Use this first to discover attachmentId values before calling read_attachment.",
  parameters: {
    type: "object",
    properties: {},
    required: [],
    additionalProperties: false,
  },
  tier: "read",
  effectBound: "call",
  resourceKind: "none",
};

export const READ_ATTACHMENT_TOOL_SPEC: AgentToolSpec = {
  name: READ_ATTACHMENT_TOOL_NAME,
  description:
    "Read a persisted text attachment from the current session by attachmentId, with character-level pagination " +
    "(offset and maxChars) so large CSV/JSON/log reports do not overflow the context window. " +
    "Sensitive credentials in text attachments are already redacted at upload. " +
    "For non-text attachments (images/documents/binary), returns metadata and readable=false.",
  parameters: {
    type: "object",
    properties: {
      attachmentId: {
        type: "string",
        format: "uuid",
        description: "Attachment UUID from list_attachments",
      },
      offset: {
        type: "integer",
        minimum: 0,
        description:
          "Starting character offset for paginated reading (default 0)",
      },
      maxChars: {
        type: "integer",
        minimum: ATTACHMENT_TOOL_MIN_MAX_CHARS,
        maximum: ATTACHMENT_TOOL_MAX_MAX_CHARS,
        description: `Maximum characters to return per call (default ${ATTACHMENT_TOOL_DEFAULT_MAX_CHARS}, min ${ATTACHMENT_TOOL_MIN_MAX_CHARS}, max ${ATTACHMENT_TOOL_MAX_MAX_CHARS})`,
      },
    },
    required: ["attachmentId"],
    additionalProperties: false,
  },
  tier: "read",
  effectBound: "call",
  resourceKind: "none",
};

/** 供主 agent 一行展开注册到 `tool-registry.ts` 的 `AGENT_INTERNAL_TOOL_SPECS`。 */
export const READ_ATTACHMENT_TOOL_SPECS: readonly AgentToolSpec[] = [
  LIST_ATTACHMENTS_TOOL_SPEC,
  READ_ATTACHMENT_TOOL_SPEC,
];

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
