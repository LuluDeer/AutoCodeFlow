import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
// 只读复用既有出站分类与恒拒表（不改动 safe-http.util.ts / address-category.util.ts）。
import {
  classifyAddressRisk,
  isMetadataAddress,
} from "../../common/utils/safe-http.util";
import { isLoopbackHostname } from "../../common/utils/address-category.util";

/**
 * R40-W2：入站 MCP 服务器 URL 的出站安全校验。
 *
 * ## 与既有 webhook 闸（`assertSafeHttpUrl`）的差异
 *
 * 既有 webhook 姿态：`allowPrivateNetwork` 只解锁 `private-lan`，回环/链路本地/
 * 受限段任何开关状态都拒。MCP 面允许 ADMIN 显式登记**本机** MCP（如本地起的
 * 调试用 MCP server），故本面把回环也纳入开关解锁范围；但以下类别在任何开关
 * 状态下恒拒：
 *   · 云元数据地址（契约恒拒表 `METADATA_ADDRESSES`，含 169.254.169.254）；
 *   · 链路本地 / CGNAT / benchmark / 未指定 / 组播 / 保留段。
 *
 * 判定顺序：① 协议/形状 → ② 恒拒表先于分类 → ③ IP 字面量直判 → ④ 主机名
 * 先拦 localhost 系，再 DNS 解析并逐条核对答案（防 DNS rebinding 首跳）。
 * 重定向由调用方 `maxRedirects: 0` 拒绝，这里只校验首跳。
 */

/** 开关开启时可解锁的风险类别（私网 + 回环）。其余类别恒拒。 */
const UNLOCKABLE_WHEN_PRIVATE = new Set(["private-lan", "loopback"]);

/**
 * 校验 MCP 服务器 URL。通过返回归一化后的 `URL`；失败抛带稳定码的 `AppError`。
 *
 * @param rawUrl 登记的 URL（字符串）
 * @param allowPrivateNetwork 是否允许私网/回环目标（仅 ADMIN 开启）
 */
export async function validateMcpServerUrl(
  rawUrl: string,
  allowPrivateNetwork: boolean,
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new AppError(ErrorCode.MCP_CLIENT_URL_INVALID, { url: rawUrl });
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new AppError(ErrorCode.MCP_CLIENT_PROTOCOL_NOT_HTTP, {
      protocol: url.protocol,
    });
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host) throw new AppError(ErrorCode.MCP_CLIENT_HOST_MISSING);
  if (url.username || url.password) {
    // B-2：凭据进 URL 会经日志/错误报告泄漏；凭据走 Bearer Token 字段。
    throw new AppError(ErrorCode.MCP_CLIENT_CREDENTIALS_IN_URL);
  }

  const deny = (risk: string | null): never => {
    throw new AppError(ErrorCode.MCP_CLIENT_HOST_DENIED, {
      host,
      risk: risk ?? "unknown",
    });
  };

  const checkIp = (addr: string): void => {
    if (isMetadataAddress(addr)) {
      // 恒拒表先于分类：云元数据任何开关状态都拒绝。
      throw new AppError(ErrorCode.MCP_CLIENT_RESOLVED_TO_BLOCKED, {
        host,
        address: addr,
      });
    }
    const risk = classifyAddressRisk(addr);
    if (risk === "public") return;
    if (
      allowPrivateNetwork &&
      risk !== null &&
      UNLOCKABLE_WHEN_PRIVATE.has(risk)
    ) {
      return;
    }
    deny(risk);
  };

  if (isIP(host)) {
    checkIp(host);
    return url;
  }

  // localhost 系主机名先于 DNS 拒绝（否则解析到公网即旁路）。
  if (isLoopbackHostname(host)) {
    if (!allowPrivateNetwork) {
      throw new AppError(ErrorCode.MCP_CLIENT_HOST_DENIED, {
        host,
        risk: "loopback",
      });
    }
    return url;
  }

  let addrs: { address: string }[];
  try {
    addrs = await lookup(host, { all: true });
  } catch (err) {
    throw new AppError(ErrorCode.MCP_CLIENT_HOST_UNRESOLVABLE, {
      host,
      message: err instanceof Error ? err.message : String(err),
    });
  }
  if (addrs.length === 0) {
    throw new AppError(ErrorCode.MCP_CLIENT_HOST_UNRESOLVABLE, { host });
  }
  for (const a of addrs) checkIp(a.address);
  return url;
}

/** 自定义静态 Header 的禁用键（凭据 / 传输层控制键不许由表单注入）。 */
const FORBIDDEN_HEADER_KEYS = new Set([
  "authorization",
  "cookie",
  "host",
  "content-length",
  "content-type",
  "accept",
]);

/** Header 键形态：字母/数字/连字符，1-64 字符。 */
const HEADER_KEY_RE = /^[A-Za-z0-9-]{1,64}$/;

/** 单条 Header 值上限（防表单塞进超大静态头）。 */
const MAX_HEADER_VALUE_LENGTH = 1024;

/**
 * 校验一组自定义静态 Header。
 *
 * 规则：键必须匹配 `^[A-Za-z0-9-]{1,64}$`；`Authorization` / `Cookie` / `Host`
 * 等传输层或凭据键一律拒绝（凭据走独立的 Bearer Token secret 字段）；值必须是
 * 字符串且封顶 1024 字符。返回归一化后的小写键 Header 表。
 */
export function validateStaticHeaders(
  headers: Record<string, unknown> | undefined,
): Record<string, string> {
  if (!headers) return {};
  const out: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(headers)) {
    const key = String(rawKey).trim().toLowerCase();
    if (!HEADER_KEY_RE.test(rawKey)) {
      throw new AppError(ErrorCode.MCP_CLIENT_HEADER_INVALID, {
        reason: `header key "${rawKey}" is malformed`,
      });
    }
    if (FORBIDDEN_HEADER_KEYS.has(key)) {
      throw new AppError(ErrorCode.MCP_CLIENT_HEADER_INVALID, {
        reason: `header "${rawKey}" is not allowed`,
      });
    }
    if (typeof rawValue !== "string") {
      throw new AppError(ErrorCode.MCP_CLIENT_HEADER_INVALID, {
        reason: `header "${rawKey}" value must be a string`,
      });
    }
    if (rawValue.length > MAX_HEADER_VALUE_LENGTH) {
      throw new AppError(ErrorCode.MCP_CLIENT_HEADER_INVALID, {
        reason: `header "${rawKey}" value exceeds ${MAX_HEADER_VALUE_LENGTH} chars`,
      });
    }
    out[key] = rawValue;
  }
  return out;
}
