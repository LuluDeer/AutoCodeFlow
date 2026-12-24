import type { ErrorCodeDef } from "../error-code-def";

/**
 * Wave 6 分片：知识库网页导入（`knowledge-base/ingest`，W6-7）错误码。
 *
 * 归属：`modules/knowledge-base/ingest/`。
 * 新增码请改本分片，不要往合并点 `error-codes.ts` 塞条目。
 *
 * 文案口径：`zh` 是服务端兜底（裸 API / CLI / 日志要自足），`en` 只作前端
 * 英文词条源。占位符统一 `{{name}}`。
 *
 * 为什么 `detail` 是稳定机器码而不是人读句子：同一码对应多种拒绝原因
 * （SSRF 命中 / 协议非 http / 正文过短 / 非 HTML…），把原因做成稳定码后
 * 日志、审计、前端分支都能按码判断；人读文案由模板包裹，不必逐条造码。
 */
export const KB_INGEST_CODES = {
  /** URL 语法 / 协议 / 凭据形态非法，或命中外呼 SSRF 拒绝名单。 */
  KB_INGEST_INVALID_URL: {
    status: 400,
    zh: "网页地址不可导入：{{url}}（{{detail}}）",
    en: "This URL cannot be imported: {{url}} ({{detail}})",
  },
  /** 已通过地址校验，但抓取失败（网络错误 / 非 2xx / 重定向 / 超时）。 */
  KB_INGEST_FETCH_FAILED: {
    status: 502,
    zh: "抓取网页失败：{{url}}（{{detail}}）",
    en: "Failed to fetch the page: {{url}} ({{detail}})",
  },
  /** 响应体（或流式读取中的累计字节）超过 2MB 上限。 */
  KB_INGEST_TOO_LARGE: {
    status: 413,
    zh: "页面内容超过 {{maxBytes}} 字节上限，未导入",
    en: "The page exceeds the {{maxBytes}}-byte limit and was not imported",
  },
  /**
   * 非 HTML 内容，或正文可读文本少于 {{minLength}} 字（空壳页 / 纯脚本页）。
   * `detail` 形如 `CONTENT_TYPE_text/plain` / `BODY_TOO_SHORT_137_LT_200`。
   */
  KB_INGEST_UNSUPPORTED_CONTENT: {
    status: 415,
    zh: "页面内容不可导入：{{detail}}",
    en: "The page content cannot be imported: {{detail}}",
  },
  /** 来源行不存在，或不属于当前用户（不可见与不存在统一 404，防枚举）。 */
  KB_INGEST_NOT_FOUND: {
    status: 404,
    zh: "网页来源 #{{id}} 不存在或无权操作",
    en: "Web source #{{id}} does not exist or is not accessible",
  },
  /**
   * 已确认来源行存在，但当前主体无权执行该动作。
   * `detail` 是稳定机器码（`URL_OWNED_BY_ANOTHER_USER` /
   * `PURGE_REQUIRES_ADMIN`），不随语言变化。
   */
  KB_INGEST_FORBIDDEN: {
    status: 403,
    zh: "无权对该网页来源执行此操作（{{detail}}）",
    en: "Not allowed to perform this operation on this web source ({{detail}})",
  },
} as const satisfies Record<string, ErrorCodeDef>;

/** 本分片的错误码联合类型（`KbIngestError` 的入参，拼错即编译期报错）。 */
export type KbIngestErrorCode = keyof typeof KB_INGEST_CODES;
