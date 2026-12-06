/**
 * P3 硬化：主进程 IPC 入参的**最后一道**类型/长度闸。
 *
 * 为什么 preload 的 `bridge-args.ts` 不够：它只保护**正常桥路径**。渲染层一旦
 * 被注入，或未来新增 preload 漏用 helper，非字符串 / 超长值会原样到达 handler。
 * 主进程必须独立 fail-closed：绝不把 `"false"` / `1` / `null` 当真值，也不接收
 * 无上限字符串（否则一次 IPC 就能把超大载荷塞进主进程）。
 *
 * 零依赖纯函数（不 import electron / preload），selftest 可直接驱动；与
 * preload/bridge-args.asString 的「非法/超长即拒绝、**绝不截断**」口径一致——
 * 截断会把一个非法值修成另一个可能合法的值。
 */

/** 剪贴板正文上限：与 preload bridge-args.MAX_CLIPBOARD_ARG 同值（1 MiB）。 */
export const MAX_CLIPBOARD_TEXT_LENGTH = 1024 * 1024;

/** workbench:cancelAgentAssignment 的 assignmentId 上限（UUID 仅 36 字符）。 */
export const MAX_ASSIGNMENT_ID_LENGTH = 256;

export type ClipboardTextVerdict =
  | { ok: true; value: string }
  | { ok: false; error: string };

/** clipboard:write-text：正文必须是字符串且 ≤ 1 MiB（空串合法：复制空内容）。 */
export function validateClipboardText(raw: unknown): ClipboardTextVerdict {
  if (typeof raw !== 'string') {
    return { ok: false, error: '剪贴板内容必须是字符串' };
  }
  if (raw.length > MAX_CLIPBOARD_TEXT_LENGTH) {
    return { ok: false, error: '剪贴板内容超过 1 MiB 上限' };
  }
  return { ok: true, value: raw };
}

export type BooleanArgVerdict =
  | { ok: true; value: boolean }
  | { ok: false; error: string };

/** autolaunch:set：只认严格 boolean（`"false"` / 1 这类真值串一律拒绝）。 */
export function validateBooleanArg(raw: unknown, channel: string): BooleanArgVerdict {
  if (typeof raw !== 'boolean') {
    return { ok: false, error: `${channel} 要求 boolean 参数` };
  }
  return { ok: true, value: raw };
}

export type AssignmentIdVerdict =
  | { ok: true; value: string | undefined }
  | { ok: false; error: string };

/**
 * cancelAgentAssignment：`undefined` 合法（取消当前全部指派）；其余必须是
 * 1..256 字符的字符串。非法/超长一律拒绝——与 asString 同口径，不截断。
 */
export function normalizeAssignmentId(raw: unknown): AssignmentIdVerdict {
  if (raw === undefined) return { ok: true, value: undefined };
  if (typeof raw !== 'string' || raw.length === 0) {
    return { ok: false, error: 'assignmentId 必须是非空字符串' };
  }
  if (raw.length > MAX_ASSIGNMENT_ID_LENGTH) {
    return { ok: false, error: `assignmentId 超过 ${MAX_ASSIGNMENT_ID_LENGTH} 字符上限` };
  }
  return { ok: true, value: raw };
}
