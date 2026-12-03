/**
 * `mcp-tool-sources.mjs` 的类型声明。
 *
 * 为什么需要：`packages/mcp-server/src/__tests__/admin-hints.test.ts` 直接 import
 * 这个共用件取 `EXPECTED_TOOL_COUNT`。跨 root 的相对 `.mjs` import 在 `tsc -b`
 * 下需要声明文件，否则报 TS7016（隐式 any）。本文件由 `check:shared-lib-declarations`
 * 守卫要求存在（R16 · task-61）。
 */
export function isRealRepoRoot(rootDir: string): boolean;
export const EXPECTED_TOOL_COUNT: number;
export function toolSourceText(rootDir: string, options?: { enforce?: boolean }): string;
export function toolSourceFiles(rootDir: string): string[];
