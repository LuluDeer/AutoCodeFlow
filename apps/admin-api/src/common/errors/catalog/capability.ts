import type { ErrorCodeDef } from "../error-code-def";

/** LANG-ERR-01 · 能力注册域错误码分片（ADR-040 capability 注册表）。 */
export const CAPABILITY_CODES = {
  CAPABILITY_NOT_FOUND: {
    status: 404,
    zh: "能力不存在",
    en: "Capability not found",
  },
  /**
   * R38 / P0-4：安装行不存在，或调用者看不到这一行（两条路径同一个码）。
   *
   * 合成一条是刻意的：把"没有这一行"与"这不是你的安装"分开报，等于告诉调用者
   * 某个标识确实存在——那正是安装行的作用域隔离要藏的信息。
   */
  CAPABILITY_INSTALLATION_NOT_FOUND: {
    status: 404,
    zh: "安装记录不存在或无权访问",
    en: "Installation not found or not accessible",
  },
  /**
   * R38 / P0-4：安装目标（项目/数字员工）不可达，或调用者无权向该目标安装。
   *
   * 用 404 而不是 403：项目/员工标识本身是"存在性"信息，403 会把它变成一次枚举
   * 探测（"这个 id 存在但你没权限"）。目标不存在与无权访问共用同一响应。
   */
  CAPABILITY_INSTALL_SCOPE_DENIED: {
    status: 404,
    zh: "安装目标不存在或无权安装",
    en: "Install target not found or not permitted",
  },
  /**
   * R38 / P0-4：要求的版本装不了。
   *
   * 当前只有注册表当前版本可装（P0-2 的不可变版本历史尚未落地）：显式要求一个
   * 不等于当前版本的号时如实拒绝，而不是接受一个无从回放的"安装版本"。
   */
  CAPABILITY_INSTALL_VERSION_UNAVAILABLE: {
    status: 409,
    zh: "该版本不可安装（当前只能安装注册表的当前版本）",
    en: "Version not installable (only the current registry version can be installed)",
  },
} as const satisfies Record<string, ErrorCodeDef>;
