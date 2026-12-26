import { HttpException } from "@nestjs/common";

import {
  renderTemplate,
  type ErrorCodeDef,
} from "../../common/errors/error-code-def";

/**
 * 入站 Webhook 机器面专用错误码（本模块内聚，避免改动 common/errors 目录）。
 *
 * 与 `PersonalAutomationsError` 同形：响应体带 `errorCode` / `message` /
 * `params`，文案中文兜底、占位符 `{{name}}`，不回显令牌或载荷原文。
 */
const WEBHOOK_ERROR_DEFS: Record<string, ErrorCodeDef> = {
  PERSONAL_AUTOMATION_WEBHOOK_UNAUTHORIZED: {
    status: 401,
    zh: "Webhook 令牌无效或规则不可用",
    en: "Invalid webhook token or automation is unavailable",
  },
  PERSONAL_AUTOMATION_WEBHOOK_PAYLOAD_TOO_LARGE: {
    status: 413,
    zh: "Webhook 载荷超过 {{limit}} 字节上限",
    en: "Webhook payload exceeds the {{limit}} byte limit",
  },
};

export class PersonalAutomationWebhookError extends HttpException {
  readonly errorCode: string;
  readonly params: Record<string, unknown> | null;

  constructor(code: string, params?: Record<string, unknown> | null) {
    const def = WEBHOOK_ERROR_DEFS[code];
    const status = def?.status ?? 400;
    const message = def ? renderTemplate(def.zh, params) : code;
    super({ errorCode: code, message, params: params ?? null }, status);
    this.errorCode = code;
    this.params = params ?? null;
  }
}
