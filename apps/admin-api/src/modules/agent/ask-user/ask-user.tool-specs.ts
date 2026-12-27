/**
 * W47-5（UX-F5）：`ask_user` 工具的静态规格（供 tool-registry 直接引用）。
 *
 * 为什么从 ask-user.tool-handler.ts 拆出：tool-registry ← ask-user.tool-handler
 * → ask-user.service → agent-event-stream.service → agent-session.service 会构成
 * 运行时循环导入；模块加载期 agent-event-stream 先拿到未赋值的 AgentSessionService，
 * 导致 Nest DI 报 "AgentEventStreamService (ConfigService, ?, DataSource)"。
 * 本文件只依赖 ask-user.types 的常量与 type-only 的 AgentToolSpec，不引入任何服务。
 */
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
} from "./ask-user.types";

export const ASK_USER_TOOL_NAME = "ask_user";

export const ASK_USER_WAITING_HINT =
  "已向用户弹出结构化提问卡片并进入等待回答状态。" +
  "请简短告知用户在界面选择并提交选项后结束本轮回复，不要自行猜测答案或重复调用 ask_user；" +
  "用户提交后系统将自动带着结构化回答恢复本会话继续执行。";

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
