import { AppError } from "../../../common/errors/app-error";
// 凭据掩码复用出站咽喉的既有实现（不另写一份，避免两处口径漂移）。
import { stripUserinfo } from "../../../common/utils/safe-http.util";

/** 来源 URL 长度上限（与 `kb_sources.url` 列宽同口径）。 */
export const KB_SOURCE_URL_MAX_LENGTH = 2048;

/** 只允许这两种协议（其余一律拒绝，含 file / ftp / javascript / data）。 */
const ALLOWED_PROTOCOLS: readonly string[] = ["http:", "https:"];

/**
 * W6-7：URL **白名单层**校验与规范化（纯函数，先于任何网络动作）。
 *
 * 这一层只做「形态 / 协议 / 凭据」判定，**不做** SSRF 地址判定——那部分是
 * `safe-http.util` 的职责（DNS + 拒绝表 + IP 钉扎），由 fetcher 调用。
 * 两层分开的理由：本层零 IO，可在 DTO 之外单独单测；`safe-http` 需要 DNS。
 *
 * 规范化：去掉 fragment（`#section` 只对浏览器有意义，同一页面不应因为锚点
 * 不同而占两条来源）。主机名大小写 / 默认端口由 WHATWG URL 自动归一。
 *
 * 失败一律抛 `KB_INGEST_INVALID_URL`（400），`detail` 是稳定机器码。
 */
export function normalizeSourceUrl(raw: unknown): string {
  const input = typeof raw === "string" ? raw.trim() : "";
  if (!input) {
    throw new AppError("KB_INGEST_INVALID_URL", {
      url: "(empty)",
      detail: "URL_EMPTY",
    });
  }
  if (input.length > KB_SOURCE_URL_MAX_LENGTH) {
    throw new AppError("KB_INGEST_INVALID_URL", {
      url: stripUserinfo(input.slice(0, 256)),
      detail: "URL_TOO_LONG",
    });
  }

  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new AppError("KB_INGEST_INVALID_URL", {
      url: stripUserinfo(input),
      detail: "URL_MALFORMED",
    });
  }

  if (!ALLOWED_PROTOCOLS.includes(url.protocol)) {
    throw new AppError("KB_INGEST_INVALID_URL", {
      url: stripUserinfo(input),
      detail: "PROTOCOL_NOT_ALLOWED",
    });
  }
  if (url.username || url.password) {
    throw new AppError("KB_INGEST_INVALID_URL", {
      url: stripUserinfo(input),
      detail: "URL_HAS_CREDENTIALS",
    });
  }
  if (!url.hostname) {
    throw new AppError("KB_INGEST_INVALID_URL", {
      url: stripUserinfo(input),
      detail: "URL_HOST_MISSING",
    });
  }

  url.hash = "";
  return url.toString();
}

/**
 * 来源归属键：`users.id` 是整数，而列口径是 varchar(64)（切片约定）。
 * 统一在一处转换，避免读 / 写两侧各写一遍 `String(user.id)` 而漂移。
 */
export function ownerKeyOf(userId: number): string {
  return String(userId);
}
