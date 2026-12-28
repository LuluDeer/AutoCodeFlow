/**
 * 授权白名单（`credential_grants.allow`）的**纯判定**：零依赖、可单测。
 *
 * ## 为什么白名单要单独一个纯函数
 *
 * 它是「凭据能打到哪台主机」的唯一收窄点，而收窄点最怕两件事：①判定散在
 * controller/service 两处各自演化（一边收 `host:port`、一边只收 host，于是「带端口的
 * 白名单」在某一侧静默失效）；②判定依赖 IO（DNS）而不能在单测里覆盖。故这里只做
 * **形态与逐字比较**，DNS/内网判定留给 `assertSafeHttpUrl`（服务层在解密前调用）。
 *
 * ## 规范化口径
 *
 * 接受两种写法（任务书 §端点 5）：`host[:port]` 与 `http(s)://host[:port]`。
 * 规范化后统一成 `host` / `host:port`：小写、去 scheme、去默认端口（80 / 443）。
 *
 * - **去默认端口**是有意的：`jira.example.com`、`https://jira.example.com`、
 *   `https://jira.example.com:443` 是同一台主机的三种写法，用户不该因为多打了个
 *   `:443` 就被自己的白名单拦住。
 * - **scheme 不参与规范化**：白名单管的是「打哪台主机」，「是否加密」由出站闸与
 *   provider 契约决定。把 scheme 拉进白名单会造出「https 授权后 http 也放行」这种
 *   更难推理的矩阵。
 * - **IPv6 字面量不收**：`[::1]` 在 SSRF 闸里恒拒，收进白名单只会让用户以为授权成功。
 *   只接受字母数字/点/连字符组成的 hostname 与点分 IPv4。
 * - `*`、路径、查询串、userinfo、空白一律拒：白名单不是模式匹配面（P0-1 的
 *   `redirectUris` 精确匹配同口径）。
 */

/** 主机名单项的最大长度（DNS 名字上限 253）。 */
const MAX_HOST_LENGTH = 253;

/** 一个可解析的主机目标：小写 host + 显式端口（默认端口已归一为 null）。 */
export interface HostTarget {
  host: string;
  port: number | null;
}

interface ParsedRaw {
  host: string;
  port: number | null;
}

const HOST_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;
const SCHEME_RE = /^([a-z][a-z0-9+.-]*):\/\//i;

/**
 * 把一段输入拆成 host + port。任何一处不合规返回 `null`（调用方一律按「拒」处理，
 * 没有「看不出来就放行」的分支）。
 */
function parseRaw(raw: unknown): ParsedRaw | null {
  if (typeof raw !== "string") return null;
  let rest = raw.trim().toLowerCase();
  if (rest.length === 0 || rest.length > MAX_HOST_LENGTH + 8) return null;
  // 只接受 http/https；其它 scheme（`file:`、`gopher:`…）不是「主机白名单」的形态。
  const scheme = SCHEME_RE.exec(rest);
  if (scheme) {
    const name = scheme[1];
    if (name !== "http" && name !== "https") return null;
    rest = rest.slice(scheme[0].length);
  }
  // 路径/查询/片段/userinfo 都在这里被拒（白名单是逐字比较，不是前缀匹配）。
  if (/[\/?#@\s]/.test(rest)) return null;
  const colon = rest.indexOf(":");
  let host = colon >= 0 ? rest.slice(0, colon) : rest;
  let port: number | null = null;
  if (colon >= 0) {
    const portText = rest.slice(colon + 1);
    if (!/^\d{1,5}$/.test(portText)) return null;
    const n = Number(portText);
    if (n < 1 || n > 65535) return null;
    port = n;
  }
  // 去掉单个尾点（`jira.example.com.` 是合法 FQDN 写法），其余形态必须严格匹配。
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (host.length === 0 || host.length > MAX_HOST_LENGTH) return null;
  if (!HOST_RE.test(host)) return null;
  if (host.includes("..")) return null;
  // 80 / 443 视为默认端口：归一成「无端口」，让三种常见写法等价。
  if (port === 80 || port === 443) port = null;
  return { host, port };
}

/** 规范化后的可比较形态：`host` 或 `host:port`。 */
export function canonicalHost(target: HostTarget): string {
  return target.port === null ? target.host : `${target.host}:${target.port}`;
}

/** 解析一个「主机目标」（授权时的 `allow` 项、解密时的 `host` 入参共用）。 */
export function parseHostTarget(raw: unknown): HostTarget | null {
  return parseRaw(raw);
}

/**
 * 规范化一整批 `allow` 项。返回被拒的原始项（去重、保序），由调用方整请求拒。
 *
 * 为什么返回「被拒清单」而不是抛错：错误码与文案属于 HTTP 面（`VALIDATION_FAILED`
 * 的 `detail` 要列出到底哪一项不合格），纯函数不该知道错误码。
 */
export function normalizeAllowEntries(entries: readonly unknown[]): {
  normalized: string[];
  invalid: string[];
} {
  const normalized: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const parsed = parseRaw(entry);
    if (!parsed) {
      invalid.push(typeof entry === "string" ? entry : String(entry));
      continue;
    }
    const canonical = canonicalHost(parsed);
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    normalized.push(canonical);
  }
  return { normalized, invalid };
}

/**
 * 「这份授权是否允许打到该 host」——逐字比较规范化后的形态。
 *
 * 空 `allow` 恒 false（空集不构成授权证据）；`host` 解析失败恒 false
 * （fail-closed：看不出目标就不放行）。
 */
export function grantAllowsHost(
  allow: readonly string[] | null | undefined,
  host: unknown,
): boolean {
  if (!allow || allow.length === 0) return false;
  const target = parseRaw(host);
  if (!target) return false;
  const want = canonicalHost(target);
  for (const entry of allow) {
    const parsed = parseRaw(entry);
    if (parsed && canonicalHost(parsed) === want) return true;
  }
  return false;
}

/**
 * 把 host 目标还原成 `assertSafeHttpUrl` 可校验的绝对 URL。
 *
 * 无显式 scheme 时按 `https` 猜：凭据出站默认走 TLS，且 SSRF 判定只看地址不看
 * scheme（http/https 同判），故这个选择不会放宽任何一条拒绝。
 */
export function hostTargetToUrl(host: unknown): string | null {
  const target = parseRaw(host);
  if (!target) return null;
  const raw = String(host).trim().toLowerCase();
  const scheme = SCHEME_RE.exec(raw);
  const prefix = scheme ? `${scheme[1]}://` : "https://";
  return `${prefix}${canonicalHost(target)}/`;
}
