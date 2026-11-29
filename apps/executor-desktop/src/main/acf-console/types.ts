/**
 * A-CORE：desktop 连中台管理面（用户 JWT）的共享类型。
 *
 * 安全纪律：token 明文只允许存在于本主进程内存中；落盘只为 safeStorage 信封
 * （enc:ss:...）。任何跨 IPC / 给渲染层的形态必须是 AcfSessionView，绝不携带
 * accessEnc / refreshEnc / 明文 token。
 */

/** 会话的内存/落盘形状。accessEnc/refreshEnc 为 token-crypto 的 safeStorage 信封。 */
export interface AcfSession {
  accessEnc: string;
  refreshEnc: string;
  user: {
    id: string;
    username: string;
    role: string;
  };
  /** access token 过期时刻，epoch 毫秒。 */
  expiresAt: number;
}

/** 唯一允许跨 IPC 到渲染层的脱敏会话视图（无 token、无邮箱字段）。 */
export interface AcfSessionView {
  username: string;
  role: string;
  expiresAt: number;
  authenticated: boolean;
}

/** 全部门面 / 客户端统一结果包络。错误分支永不携带 token 原文。 */
export type AcfResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

/** 登录入参：baseUrl 可省略，省略时取 ConfigStore.adminApiUrl。 */
export interface AcfLoginInput {
  baseUrl?: string;
  username: string;
  password: string;
}

/**
 * main 进程内部上下文（含内存明文 token）。仅供 operations.ts 组装请求，
 * 绝不可经 IPC / 日志 / 返回值外泄。
 */
export interface AcfContext {
  baseUrl: string;
  session: AcfSession;
  accessToken: string;
  refreshToken: string;
}
