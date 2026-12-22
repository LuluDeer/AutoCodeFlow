/**
 * R34-N3：CLI 输出面的凭据清洗。
 *
 * `packages/mcp-server` 已有 `redactUrlUserInfo`（值级 URL userinfo 打码）与
 * `sanitizeErrorText`（ANSI/C0/C1 折叠），但 acf-cli 是独立发布的 ESM 包
 * （`rootDir: src`、发布物只有 `dist`），不能跨包导入。这里内联**同语义**的
 * 两个纯函数，供 client（人读错误）、config（config show）、ui（--json 错误体）
 * 共用一份判据，避免三处各写一套而漂移。
 */

/** 与 mcp-server 同名常量一致：打码后保留 `[redacted]@` 结构。 */
export const REDACTED_USERINFO = '[redacted]';

/**
 * URL userinfo 打码（`scheme://user:pass@host` → `scheme://[redacted]@host`）。
 *
 * 判据与 mcp-server `redactUrlUserInfo` 逐条一致：
 *  - 只认 `scheme://userinfo@`；scheme 不设白名单（http/ssh/git+ssh/postgres/…）；
 *  - userinfo 取 `//` 之后到 `@` 的最长片段，`/`、`?`、`#`、空白、`[]`、`,`、`;`
 *    一出现即停止，避免跨过 path/query 把普通文本里的邮箱吃掉；
 *  - 只替换 userinfo，host/port/path/query/hash 逐字保留；
 *  - `mailto:a@b.com`、裸写 `user@example.com`、scp-like `git@host:path` 不命中；
 *  - 已打码的 `[redacted]` / `%5Bredacted%5D` 幂等（字符类排除 `[`/`]` + 显式兜底）。
 *
 * 性能：无 `@` 走 `includes('@')` 快路径；正则无嵌套量词，长文本不回溯爆炸。
 */
const URL_USERINFO_RE = /([a-z][a-z0-9+.-]*:\/\/)([^\s/?#\[\],;]+)@/gi;

export function redactUrlUserInfo(text: string): string {
  if (!text.includes('@')) return text;
  return text.replace(
    URL_USERINFO_RE,
    (whole: string, scheme: string, userinfo: string) =>
      userinfo.toLowerCase() === '%5bredacted%5d'
        ? whole
        : `${scheme}${REDACTED_USERINFO}@`,
  );
}
