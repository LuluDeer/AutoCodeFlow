import { HttpException } from "@nestjs/common";
import {
  renderTemplate,
  type ErrorCodeDef,
} from "../../common/errors/error-code-def";

/**
 * W44-8：指令片段（prompt-snippets）域错误码表。
 *
 * 与全局 `AppError` 响应体同形（`{ errorCode, message, params }`），
 * 独立收口在本模块内以便零冲突集成；后续若并入全局 `error-codes.ts`
 * 可直接复用本常量表。
 */
export const PROMPT_SNIPPETS_CODES = {
  /** 片段不存在，或为他人私有片段（与不存在同形 404，绝不泄露存在性）。 */
  PROMPT_SNIPPET_NOT_FOUND: {
    status: 404,
    zh: "指令片段不存在或不可见",
    en: "Prompt snippet does not exist or is not visible",
  },
  /** 非属主且非管理员尝试修改或删除片段。 */
  PROMPT_SNIPPET_FORBIDDEN: {
    status: 403,
    zh: "仅片段属主或管理员可修改或删除该片段",
    en: "Only the snippet owner or an administrator can modify or delete this snippet",
  },
  /** 斜杠指令格式非法（需以 / 开头，仅允许字母、数字、连字符与下划线，最长 48 字符）。 */
  PROMPT_SNIPPET_SLASH_INVALID: {
    status: 400,
    zh: "斜杠指令格式不合法：需以 / 开头，仅支持字母、数字、连字符和下划线且不超过 48 个字符",
    en: "Invalid slash command: must start with / and contain only letters, digits, hyphens, or underscores (max 48 chars)",
  },
  /** 斜杠指令在可见范围内冲突（同用户私有或团队共享已占用）。 */
  PROMPT_SNIPPET_SLASH_CONFLICT: {
    status: 409,
    zh: "斜杠指令「{{slashCommand}}」已被占用",
    en: "Slash command '{{slashCommand}}' is already in use",
  },
  /** 变量声明结构或命名非法。 */
  PROMPT_SNIPPET_VARIABLE_INVALID: {
    status: 400,
    zh: "变量声明不合法：{{detail}}",
    en: "Invalid variable declaration: {{detail}}",
  },
  /** 业务字段内容非法（如标题或正文全空白）。 */
  PROMPT_SNIPPET_INVALID_INPUT: {
    status: 400,
    zh: "请求参数不合法：{{detail}}",
    en: "Invalid input: {{detail}}",
  },
  /** 指定历史版本不存在。 */
  PROMPT_SNIPPET_VERSION_NOT_FOUND: {
    status: 404,
    zh: "指令片段版本 v{{version}} 不存在",
    en: "Prompt snippet version v{{version}} does not exist",
  },
} as const satisfies Record<string, ErrorCodeDef>;

export type PromptSnippetErrorCode = keyof typeof PROMPT_SNIPPETS_CODES;

const DEFS: Record<string, ErrorCodeDef> = { ...PROMPT_SNIPPETS_CODES };

export class PromptSnippetsError extends HttpException {
  readonly errorCode: PromptSnippetErrorCode;
  readonly params: Record<string, unknown> | null;

  constructor(
    code: PromptSnippetErrorCode,
    params?: Record<string, unknown> | null,
  ) {
    const def = DEFS[code];
    const status = def?.status ?? 400;
    const message = def ? renderTemplate(def.zh, params) : code;
    super({ errorCode: code, message, params: params ?? null }, status);
    this.errorCode = code;
    this.params = params ?? null;
    this.message = message;
  }
}
