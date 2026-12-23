/**
 * R37 C3：capability-activation 写面的主体归一与归属判定端口。
 *
 * 纯结构接口 + Symbol token（零 Nest / DB 依赖），让内存单测可直接构造替身；
 * 生产装配见 activation-ownership.adapter.ts。HTTP 写入口（controller.record）
 * 必须从 req.user 归一出 ActivationActor 后传给 service.record，绝不接受请求体
 * 自报的主体；service.record 不传 actor 的定位参数仅留给进程内可信调用
 * （workbench.commit 等），保持既有内部调用语义。
 */
export const ACTIVATION_OWNERSHIP_PORT = Symbol("ACTIVATION_OWNERSHIP_PORT");

/** 由 req.user 归一出的可信写面主体（JWT 会话或 API Key）。 */
export interface ActivationActor {
  /** JWT: user.id；API Key: user.userId（两者字段不同，C1 归一教训）。 */
  readonly userId: number;
  /** JWT: user.username；API Key 无用户名字段 → null。 */
  readonly username: string | null;
  /** 仅 JWT ADMIN 为 true；API Key 无 role，恒为 false。 */
  readonly isAdmin: boolean;
  readonly via: "jwt" | "apiKey";
}

export interface ActivationOwnershipPort {
  /**
   * 非 ADMIN 能否把激活记录归属到该项目的 showback。
   * 口径复用 ProjectAccessService.hasProjectRole(userId, projectId, "editor")。
   */
  canWriteProject(userId: number, projectId: string): Promise<boolean>;

  /**
   * 非 ADMIN 的 sessionId 是否属于本人：优先 agent_sessions.createdBy，
   * 再查 sops.createdBy（workbench.commit 用 SOP id 作 sessionId）。
   * 与 workbench.controller.getSession 同口径：`user:<id>` 或 `user:<username>`。
   */
  ownsSession(
    userId: number,
    username: string | null,
    sessionId: string,
  ): Promise<boolean>;
}
