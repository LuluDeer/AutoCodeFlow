/**
 * `strip-comments.mjs` 的类型声明。
 *
 * 为什么需要：`apps/admin-web` 的 i18n 源码守卫（R14）直接 import 这个共用件来剥注释，
 * 而 `tsc -b` 对跨 root 的 `.mjs` 相对 import 会报 TS7016（隐式 any）。补一份最小
 * 声明让类型面明确，避免调用方各自 `// @ts-expect-error` 或退回私有实现。
 */
export function stripComments(src: string): string;
export function stringLiteralRanges(src: string): Array<[number, number]>;
export function isInsideString(ranges: Array<[number, number]>, idx: number): boolean;
export function stripSqlLineComments(src: string): string;
export function stripStringsKeepComments(src: string): string;

/** R16 · task-61：正则/除号判定的实现已抽到 `regex-literal.mjs`，此处保持 re-export 面。 */
export interface RegexContext {
  prevChar?: string;
  prevWord?: string;
}
export function isRegexStart(text: string, index: number, context?: RegexContext): boolean;
/** 返回闭合 `/` 之后的下标（end-exclusive）；不是正则 ⇒ -1。 */
export function regexEnd(text: string, index: number, context?: RegexContext): number;
