import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 21（w21-spill）：大工具结果溢写存储错误码分片。
 *
 * 归属：`modules/agent/spill/`。新增码只改本分片；
 * 合并点 `error-codes.ts` 由 lead 统一接线。
 */
export const SPILL_CODES = {
  /** 定位符不是 `[SPILL:<id>]` 形状。 */
  SPILL_INVALID_LOCATOR: {
    status: 400,
    zh: "溢写定位符无效：应为 [SPILL:<id>] 形式",
    en: "Invalid spill locator; expected the form [SPILL:<id>]",
  },
  /** offset / limit 不是合法整数。 */
  SPILL_INVALID_READ_OPTIONS: {
    status: 400,
    zh: "溢写读取范围无效：offset 须为非负整数，limit 须为正整数",
    en: "Invalid spill read range: offset must be a non-negative integer and limit a positive integer",
  },
  /** 溢写内容不是文本。 */
  SPILL_INVALID_CONTENT: {
    status: 400,
    zh: "溢写内容必须是文本",
    en: "Spill content must be text",
  },
  /** 没有这条记录，或无权查看（同形，避免泄露其它会话的存在性）。 */
  SPILL_NOT_FOUND: {
    status: 404,
    zh: "溢写内容不存在或已过期",
    en: "Spill artifact not found or expired",
  },
  /** 配置的溢写根目录不是绝对路径。 */
  SPILL_DIRECTORY_INVALID: {
    status: 500,
    zh: "溢写目录配置无效：必须为绝对路径",
    en: "Invalid spill directory configuration: an absolute path is required",
  },
  /** 读写溢写文件失败。 */
  SPILL_STORAGE_FAILED: {
    status: 500,
    zh: "溢写内容读写出错",
    en: "Failed to read or write the spill artifact",
  },
} as const satisfies Record<string, ErrorCodeDef>;
