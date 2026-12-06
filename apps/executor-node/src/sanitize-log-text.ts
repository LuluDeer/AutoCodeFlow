/**
 * 单行文本日志的注入防护：把会破坏「一行一条日志」语义的控制字符转成
 * 可见转义文本（保留可读内容，不删除）。
 *
 * 与 admin-api 的 `common/utils/execution-summary.util.ts#sanitizeLogText`
 * 同语义，但**跨包边界不共享实现**：executor-node 是独立部署单元，
 * 不 import admin-api 源码（admin-api 的 util 本轮不改动）。
 *
 * - `\n` / `\r` / `\t` → 字面 `\n` / `\r` / `\t`（伪造日志行是主要威胁）。
 * - `\x1b`（ANSI 转义/终端控制）、`\x00`（NUL 截断）、`\x0b`/`\x0c` 等 C0/DEL/C1
 *   由 `\p{Cc}` 覆盖，双向控制符（U+202E 等）由 `\p{Cf}` 覆盖，统一 → `\xNN`/`\uNNNN`。
 * - 不做截断：长度口径由调用点决定，本函数只做「控制字符 → 可读」。
 */
const LOG_CONTROL_CHAR_RE = /[\p{Cc}\p{Cf}]/gu;

function escapeLogControlChar(ch: string): string {
  switch (ch) {
    case '\n':
      return '\\n';
    case '\r':
      return '\\r';
    case '\t':
      return '\\t';
    default:
      break;
  }
  const cp = ch.codePointAt(0) ?? 0;
  return cp <= 0xff
    ? `\\x${cp.toString(16).padStart(2, '0')}`
    : `\\u${cp.toString(16).padStart(4, '0')}`;
}

/** 任意（可能用户可控、也可能缺省的）文本进单行日志前的净化。 */
export function sanitizeLogText(text: string | null | undefined): string {
  // 与模板字面量 `${text}` 同语义：undefined/null 落成 "undefined"/"null"，
  // 不因为净化本身把原本能记下的请求变成 500。
  return String(text).replace(LOG_CONTROL_CHAR_RE, escapeLogControlChar);
}
