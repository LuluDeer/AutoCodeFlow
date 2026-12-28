import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 20（w20-session-telemetry）：会话遥测采集与脱敏上报错误码分片。
 *
 * 归属：`modules/agent/session-telemetry/`。新增码只改本分片；
 * 合并点 `error-codes.ts` 由 lead 统一接线。
 *
 * 注意：record 面的拒绝（共享停用 / 类型不在白名单 / 脱敏失败 / 超字节上限）
 * 一律返回 `accepted:false`，不抛异常——遥测是旁路信号，被丢弃不该让调用方
 * 的业务请求失败。这里只收「管理员设置共享级别传了非法值」这一种显式报错。
 */
export const SESSION_TELEMETRY_CODES = {
  /** 共享级别取值不是 full / feedback-only / disabled 之一。 */
  SESSION_TELEMETRY_INVALID_SHARING: {
    status: 400,
    zh: "会话遥测共享级别无效：只接受完全共享、仅反馈或停用三种取值",
    en: "Invalid session telemetry sharing level; expected full, feedback-only, or disabled",
  },
} as const satisfies Record<string, ErrorCodeDef>;
