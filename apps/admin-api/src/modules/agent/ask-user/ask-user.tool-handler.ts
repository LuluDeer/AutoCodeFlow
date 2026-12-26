import { Injectable } from "@nestjs/common";

import type {
  AgentApiClient,
  ToolInvokeContext,
} from "../tools/agent-api.client";
import type { AgentToolSpec } from "../tools/tool-registry";
import {
  ASK_USER_MAX_DESCRIPTION_LENGTH,
  ASK_USER_MAX_EXPIRES_SECONDS,
  ASK_USER_MAX_KEY_LENGTH,
  ASK_USER_MAX_LABEL_LENGTH,
  ASK_USER_MAX_OPTION_DESCRIPTION_LENGTH,
  ASK_USER_MAX_OPTION_VALUE_LENGTH,
  ASK_USER_MAX_OPTIONS,
  ASK_USER_MAX_QUESTIONS,
  ASK_USER_MAX_TITLE_LENGTH,
  ASK_USER_MIN_EXPIRES_SECONDS,
  ASK_USER_QUESTION_KINDS,
  type AskUserPromptStatus,
} from "./ask-user.types";
import { validateAndNormalizeQuestions } from "./ask-user.validation";
import { AskUserService } from "./ask-user.service";

/**
 * W47-5（UX-F5）：会话内结构化交互提问工具（`ask_user`）规格与执行体。
 *
 * 设计约束：
 *  - `tier: "read"`、`effectBound: "call"`、`resourceKind: "none"`：属于控制面澄清交互通道，
 *    仅在 `agent_ask_user_prompts` 创建待回答提问卡并返回等待提示，不触达外部业务资源、
 *    不产生持久化可执行产物，也不应被岗位能力审批卡死；
 *  - `sessionId` **只能**来自执行器注入的 `ToolInvokeContext.sessionId`，模型参数中若传入
 *    `sessionId` 或任何未声明键一律在参数闸显式拒绝，杜绝跨会话写入；
 *  - 暴露纯函数 `executeAskUserTool` 与一行绑定辅助 `bindAskUserTool`，方便主控注册到
 *    `tool-registry.ts` 与 `tool-binder.service.ts` 且不引入模块循环依赖。
 */

export const ASK_USER_TOOL_NAME = "ask_user";

export const ASK_USER_WAITING_HINT =
  "已向用户弹出结构化提问卡片并进入等待回答状态。" +
  "请简短告知用户在界面选择并提交选项后结束本轮回复，不要自行猜测答案或重复调用 ask_user；" +
  "用户提交后系统将自动带着结构化回答恢复本会话继续执行。";

const ASK_USER_ALLOWED_ARG_KEYS = new Set<string>([
  "title",
  "description",
  "questions",
  "expiresInSeconds",
]);

export const ASK_USER_TOOL_SPEC: AgentToolSpec = {
  name: ASK_USER_TOOL_NAME,
  description:
    "Ask the user one or more structured clarification questions (single_select, multi_select, boolean, or short text) " +
    "when requirements or parameters are ambiguous. Renders an interactive prompt card in the session UI and returns a " +
    "pending waiting status. After calling this tool, briefly inform the user to complete the card and end your turn; " +
    "do not guess the answer or repeatedly call ask_user.",
  parameters: {
    type: "object",
    properties: {
      title: {
        type: "string",
        minLength: 1,
        maxLength: ASK_USER_MAX_TITLE_LENGTH,
        description: "Short card title summarizing what needs clarification",
      },
      description: {
        type: "string",
        maxLength: ASK_USER_MAX_DESCRIPTION_LENGTH,
        description: "Optional context explaining why user input is needed",
      },
      questions: {
        type: "array",
        minItems: 1,
        maxItems: ASK_USER_MAX_QUESTIONS,
        description: "Ordered list of structured questions to present",
        items: {
          type: "object",
          properties: {
            key: {
              type: "string",
              minLength: 1,
              maxLength: ASK_USER_MAX_KEY_LENGTH,
              description:
                "Stable machine key for the answer (letters, digits, _, -, .)",
            },
            label: {
              type: "string",
              minLength: 1,
              maxLength: ASK_USER_MAX_LABEL_LENGTH,
              description: "Human-readable question prompt",
            },
            kind: {
              type: "string",
              enum: [...ASK_USER_QUESTION_KINDS],
              description:
                "Input widget kind: single_select, multi_select, boolean, or text",
            },
            options: {
              type: "array",
              minItems: 1,
              maxItems: ASK_USER_MAX_OPTIONS,
              description: "Required for single_select and multi_select",
              items: {
                type: "object",
                properties: {
                  value: {
                    type: "string",
                    minLength: 1,
                    maxLength: ASK_USER_MAX_OPTION_VALUE_LENGTH,
                  },
                  label: {
                    type: "string",
                    minLength: 1,
                    maxLength: ASK_USER_MAX_LABEL_LENGTH,
                  },
                  description: {
                    type: "string",
                    maxLength: ASK_USER_MAX_OPTION_DESCRIPTION_LENGTH,
                  },
                },
                required: ["value", "label"],
                additionalProperties: false,
              },
            },
            required: {
              type: "boolean",
              description: "Whether the user must answer this question",
            },
            defaultValue: {
              description: "Optional default selection matching kind",
            },
          },
          required: ["key", "label", "kind"],
          additionalProperties: false,
        },
      },
      expiresInSeconds: {
        type: "integer",
        minimum: ASK_USER_MIN_EXPIRES_SECONDS,
        maximum: ASK_USER_MAX_EXPIRES_SECONDS,
        description: `Optional expiration window in seconds (${ASK_USER_MIN_EXPIRES_SECONDS}..${ASK_USER_MAX_EXPIRES_SECONDS})`,
      },
    },
    required: ["title", "questions"],
    additionalProperties: false,
  },
  freeTextFields: ["title", "description", "questions"],
  tier: "read",
  effectBound: "call",
  resourceKind: "none",
};

export const ASK_USER_TOOL_SPECS: readonly AgentToolSpec[] = [
  ASK_USER_TOOL_SPEC,
];

/** Handler 依赖的最小服务端口（便于单测替身与惰性解析）。 */
export type AskUserToolServicePort = Pick<
  AskUserService,
  "createPromptFromTool"
>;

export interface AskUserToolDeps {
  /** 执行器注入的会话身份（模型不可控）。 */
  readonly sessionId: string;
  /** 可选工具调用 ID；缺省时自动尝试从 `idempotencyKey` 提取。 */
  readonly toolCallId?: string;
  /** 执行器注入的幂等键 `<sessionId>:<toolCallId>`。 */
  readonly idempotencyKey?: string;
  /** 惰性解析 `AskUserService`（参数闸先跑，避免模块循环依赖）。 */
  readonly resolveService: () => AskUserToolServicePort;
}

export interface AskUserToolResult {
  promptId: string;
  sessionId: string;
  toolCallId: string | null;
  title: string;
  status: AskUserPromptStatus;
  questionCount: number;
  expiresAt: string | null;
  waiting: true;
  hint: string;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function extractToolCallId(
  sessionId: string,
  explicitToolCallId?: string,
  idempotencyKey?: string,
): string | null {
  if (nonEmptyString(explicitToolCallId)) {
    return explicitToolCallId.trim().slice(0, 128);
  }
  if (!nonEmptyString(idempotencyKey)) return null;
  const prefix = `${sessionId}:`;
  if (idempotencyKey.startsWith(prefix)) {
    const rest = idempotencyKey.slice(prefix.length).trim();
    return rest.length > 0 ? rest.slice(0, 128) : null;
  }
  return null;
}

function assertAskUserArgsObject(
  args: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (
    args === null ||
    args === undefined ||
    typeof args !== "object" ||
    Array.isArray(args)
  ) {
    throw new Error(`${ASK_USER_TOOL_NAME}: 参数必须是 JSON 对象`);
  }
  const unknownKeys = Object.keys(args).filter(
    (key) => !ASK_USER_ALLOWED_ARG_KEYS.has(key),
  );
  if (unknownKeys.length > 0) {
    throw new Error(
      `${ASK_USER_TOOL_NAME}: 不允许的参数 ${unknownKeys.join(", ")}（会话身份由执行上下文决定）`,
    );
  }
  return args;
}

/**
 * 纯函数执行体：`ask_user`（零 Nest / TypeORM 运行期依赖，供 `ToolBinderService` 与单测直接复用）。
 */
export async function executeAskUserTool(
  args: Record<string, unknown> | null | undefined,
  deps: AskUserToolDeps,
): Promise<AskUserToolResult> {
  if (!nonEmptyString(deps.sessionId)) {
    throw new Error(
      `${ASK_USER_TOOL_NAME}: 工具执行上下文缺少 sessionId（内部装配错误）`,
    );
  }

  const raw = assertAskUserArgsObject(args);

  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  if (!title || title.length > ASK_USER_MAX_TITLE_LENGTH) {
    throw new Error(
      `${ASK_USER_TOOL_NAME}: title 必须是 1..${ASK_USER_MAX_TITLE_LENGTH} 字符的非空字符串`,
    );
  }

  let description: string | null = null;
  if (raw.description !== undefined && raw.description !== null) {
    if (typeof raw.description !== "string") {
      throw new Error(`${ASK_USER_TOOL_NAME}: description 必须是字符串`);
    }
    const trimmed = raw.description.trim();
    if (trimmed.length > ASK_USER_MAX_DESCRIPTION_LENGTH) {
      throw new Error(
        `${ASK_USER_TOOL_NAME}: description 长度不能超过 ${ASK_USER_MAX_DESCRIPTION_LENGTH}`,
      );
    }
    description = trimmed.length > 0 ? trimmed : null;
  }

  let expiresInSeconds: number | null = null;
  if (raw.expiresInSeconds !== undefined && raw.expiresInSeconds !== null) {
    if (
      typeof raw.expiresInSeconds !== "number" ||
      !Number.isInteger(raw.expiresInSeconds) ||
      raw.expiresInSeconds < ASK_USER_MIN_EXPIRES_SECONDS ||
      raw.expiresInSeconds > ASK_USER_MAX_EXPIRES_SECONDS
    ) {
      throw new Error(
        `${ASK_USER_TOOL_NAME}: expiresInSeconds 必须是 ${ASK_USER_MIN_EXPIRES_SECONDS}..${ASK_USER_MAX_EXPIRES_SECONDS} 之间的整数`,
      );
    }
    expiresInSeconds = raw.expiresInSeconds;
  }

  let questions;
  try {
    questions = validateAndNormalizeQuestions(raw.questions);
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`${ASK_USER_TOOL_NAME}: ${reason}`);
  }

  const toolCallId = extractToolCallId(
    deps.sessionId,
    deps.toolCallId,
    deps.idempotencyKey,
  );

  const service = deps.resolveService();
  const created = await service.createPromptFromTool({
    sessionId: deps.sessionId,
    toolCallId,
    title,
    description,
    questions,
    expiresInSeconds,
  });

  return {
    promptId: created.id,
    sessionId: created.sessionId,
    toolCallId: created.toolCallId,
    title: created.title,
    status: created.status,
    questionCount: created.questions.length,
    expiresAt: created.expiresAt,
    waiting: true,
    hint: ASK_USER_WAITING_HINT,
  };
}

/**
 * 一行绑定辅助：主控在 `ToolBinderService` 内调用即可把 `ask_user` 注册到 `AgentApiClient`。
 * 惰性解析服务（与 `bindDeliverablesTools` / `bindAttachmentTools` 同款，避免模块循环依赖）。
 */
export function bindAskUserTool(
  api: Pick<AgentApiClient, "register">,
  resolveService: () => AskUserToolServicePort,
): void {
  api.register(ASK_USER_TOOL_NAME, async (args, ctx) => {
    const sessionId = typeof ctx?.sessionId === "string" ? ctx.sessionId : "";
    return executeAskUserTool(args, {
      sessionId,
      idempotencyKey: ctx?.idempotencyKey,
      resolveService,
    });
  });
}

/**
 * NestJS 可注入的 `ask_user` 工具处理器（供 `AskUserModule` 导出与 DI 消费）。
 */
@Injectable()
export class AskUserToolHandler {
  constructor(private readonly askUserService: AskUserService) {}

  readonly spec: AgentToolSpec = ASK_USER_TOOL_SPEC;
  readonly specs: readonly AgentToolSpec[] = ASK_USER_TOOL_SPECS;

  handleAskUser(
    args: Record<string, unknown> | null | undefined,
    ctx?: Pick<ToolInvokeContext, "sessionId" | "idempotencyKey">,
  ): Promise<AskUserToolResult> {
    const sessionId = typeof ctx?.sessionId === "string" ? ctx.sessionId : "";
    return executeAskUserTool(args, {
      sessionId,
      idempotencyKey: ctx?.idempotencyKey,
      resolveService: () => this.askUserService,
    });
  }

  bindTo(api: Pick<AgentApiClient, "register">): void {
    bindAskUserTool(api, () => this.askUserService);
  }
}
