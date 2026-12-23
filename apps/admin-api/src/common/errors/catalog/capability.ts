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
  /**
   * R39 / P0-2：同一能力下版本号已发布且不可原地覆盖。
   *
   * 409 而不是"静默覆盖"是本切片的核心理由：正在用 v1.2.0 的项目不该因为发布者
   * 再发一次同号而被悄悄换掉内容。修订只有一条路——发新号。
   */
  CAPABILITY_VERSION_EXISTS: {
    status: 409,
    zh: "该版本已发布，不可原地覆盖（请发新版本号）",
    en: "Version already published; published versions are immutable (publish a new version)",
  },
  /**
   * R39 / P0-2：指定的版本号在该能力的历史里不存在（回滚/撤下都会用到）。
   *
   * 与 CAPABILITY_NOT_FOUND 分开是因为"能力在、版本不在"需要调用方改的是版本号，
   * 而不是换一个能力标识；两者的可操作建议完全不同。
   */
  CAPABILITY_VERSION_NOT_FOUND: {
    status: 404,
    zh: "该能力的版本不存在",
    en: "Capability version not found",
  },
  /**
   * R39 / P0-2：目标版本已被撤下，不可作为回滚目标。
   *
   * 撤下是"别再用这一份"的决定；把已撤版本请回来等于绕过该决定，故不提供 force 口子。
   */
  CAPABILITY_VERSION_YANKED: {
    status: 409,
    zh: "该版本已撤下，不能回滚到此版本",
    en: "Version has been yanked and cannot be rolled back to",
  },
  /**
   * R39 / P0-2：回滚期间能力内容被并发改动（内容指纹前置条件不成立）。
   *
   * 回滚是一条带前置条件的 UPDATE：命中 0 行说明读到的那份内容已经变了。此时必须
   * 失败而不是按旧快照覆盖——否则会把别人刚发的内容静默抹掉（ADR-026）。
   */
  CAPABILITY_ROLLBACK_CONFLICT: {
    status: 409,
    zh: "回滚冲突：该能力的内容已被并发修改，请重试",
    en: "Rollback conflict: capability content changed concurrently, retry",
  },
} as const satisfies Record<string, ErrorCodeDef>;
