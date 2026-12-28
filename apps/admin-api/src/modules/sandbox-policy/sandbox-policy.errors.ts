import { HttpException } from "@nestjs/common";
import {
  renderTemplate,
  type ErrorCodeDef,
} from "../../common/errors/error-code-def";

/**
 * W45-9（r78 K3）：沙箱姿态策略与审计回传域错误码表。
 *
 * 与全局 `AppError` 响应体同形（`{ errorCode, message, params }`），
 * 独立收口在本模块内，便于无冲突集成。
 */
export const SANDBOX_POLICY_CODES = {
  SANDBOX_POLICY_NOT_FOUND: {
    status: 404,
    zh: "沙箱策略不存在",
    en: "Sandbox policy not found",
  },
  SANDBOX_POLICY_INVALID_SCOPE: {
    status: 400,
    zh: "策略作用域配置不合法：{{detail}}",
    en: "Invalid sandbox policy scope: {{detail}}",
  },
  SANDBOX_POLICY_INVALID_PATH: {
    status: 400,
    zh: "目录路径配置不合法：{{detail}}",
    en: "Invalid sandbox path entry: {{detail}}",
  },
  SANDBOX_POLICY_INVALID_COMMAND: {
    status: 400,
    zh: "拒绝命令配置不合法：{{detail}}",
    en: "Invalid denied command entry: {{detail}}",
  },
  SANDBOX_POLICY_INVALID_HOST: {
    status: 400,
    zh: "出站白名单主机格式不合法：{{detail}}",
    en: "Invalid allowed host entry: {{detail}}",
  },
  SANDBOX_POLICY_INVALID_LIMIT: {
    status: 400,
    zh: "资源配额限制不合法：{{detail}}",
    en: "Invalid resource limit: {{detail}}",
  },
  SANDBOX_POLICY_INVALID_INPUT: {
    status: 400,
    zh: "请求参数不合法：{{detail}}",
    en: "Invalid input: {{detail}}",
  },
  SANDBOX_AUDIT_EVENT_INVALID: {
    status: 400,
    zh: "沙箱审计事件载荷不合法：{{detail}}",
    en: "Invalid sandbox audit event payload: {{detail}}",
  },
} as const satisfies Record<string, ErrorCodeDef>;

export type SandboxPolicyErrorCode = keyof typeof SANDBOX_POLICY_CODES;

const DEFS: Record<string, ErrorCodeDef> = { ...SANDBOX_POLICY_CODES };

export class SandboxPolicyError extends HttpException {
  readonly errorCode: SandboxPolicyErrorCode;
  readonly params: Record<string, unknown> | null;

  constructor(
    code: SandboxPolicyErrorCode,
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
