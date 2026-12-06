/**
 * P2-1 / P2-2 / P2-4：桌面端**出网 URL 策略**（纯函数，零 Electron / 零 I/O）。
 *
 * 为什么独立成模块：`ipc-handlers.ts` 已在 `scripts/source-size-baseline.json`
 * 里（`maxLines: 1305`，本轮外提后实测 1274 行非注释行），再往里面塞 URL 分类/白名单
 * 逻辑会直接破线。这里的判定同时被三处消费，必须单一事实源：
 *   · `config:test-connection`（P2-1）：渲染层可以「先测试再保存」，不能只认
 *     已保存 origin；未保存目标额外拒绝 loopback/私网/link-local/元数据地址；
 *   · `config:save` / `config:save-and-close-wizard` / `config:import`（P2-2）：
 *     adminApiUrl 的形状与危险主机段；
 *   · 工作台 `setWindowOpenHandler`（P2-4）：openExternal 只允许配置中台 origin
 *     的 https URL。
 *
 * 设计纪律：
 *   · **fail-closed**：解析失败、非 http(s)、带 userinfo、未知形态一律拒绝；
 *   · 私网/loopback 的判定只用于**未保存目标**与 adminApiUrl 的**危险段**：
 *     桌面执行器连的就是用户自己的中台，`http://192.168.x.x:3105` /
 *     `http://localhost:3105` 是主要部署形态（见 network-util.ts:149-151）。
 *     所以「已保存 adminApiUrl 的 origin」永远放行；只有向导里尚未保存的
 *     目标才按公网口径收窄，且 169.254/16（含 169.254.169.254 元数据）在
 *     adminApiUrl 语义里也直接拒绝（不存在合法的中台部署在 APIPA 段）。
 *   · DNS 解析后的地址检查放在 `connection-probe.ts`（真正发请求的地方），
 *     本模块只做字面量/主机名分类，保持 selftest 可纯函数驱动。
 */

/** URL 解析失败的稳定原因（调用方据此给用户可读错误，不回显原始 URL）。 */
export type HttpUrlRejectReason =
  | 'not-string'
  | 'invalid'
  | 'protocol'
  | 'userinfo'
  | 'host'
  | 'query'
  | 'hash';

export interface HttpUrlPolicyOptions {
  /** 只允许 https（P2-4 openExternal）；默认 http/https。 */
  httpsOnly?: boolean;
  /** 允许 URL 里带 userinfo（默认拒绝——凭据不该出现在 URL 里）。 */
  allowUserInfo?: boolean;
  /** 允许 query string（默认拒绝；adminApiUrl 拼 `/api/health` 时 query 会错位）。 */
  allowQuery?: boolean;
  /** 允许 hash（默认拒绝）。 */
  allowHash?: boolean;
}

export type ParsedHttpUrl =
  | { ok: true; url: URL }
  | { ok: false; reason: HttpUrlRejectReason };

/**
 * 解析并校验一个绝对 http(s) URL。所有出网入口的第一道闸。
 *
 * 注意：`new URL('http://evil')` 之后 `url.hostname` 已被 WHATWG 归一
 * （`2130706433` / `0x7f.0.0.1` / `0177.0.0.1` 都会变成 `127.0.0.1`），
 * 所以分类器拿到的是规范化后的主机名，别在调用方自己再做字符串前缀判断。
 */
export function parseHttpUrl(
  raw: unknown,
  options: HttpUrlPolicyOptions = {},
): ParsedHttpUrl {
  if (typeof raw !== 'string') return { ok: false, reason: 'not-string' };
  const text = raw.trim();
  if (text === '') return { ok: false, reason: 'invalid' };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  const protocolOk = options.httpsOnly
    ? url.protocol === 'https:'
    : url.protocol === 'http:' || url.protocol === 'https:';
  if (!protocolOk) return { ok: false, reason: 'protocol' };
  if (url.hostname === '') return { ok: false, reason: 'host' };
  if (!options.allowUserInfo && (url.username !== '' || url.password !== '')) {
    return { ok: false, reason: 'userinfo' };
  }
  if (!options.allowQuery && url.search !== '') return { ok: false, reason: 'query' };
  if (!options.allowHash && url.hash !== '') return { ok: false, reason: 'hash' };
  return { ok: true, url };
}

/** 主机名分类（IPv4 / IPv6 字面量 + 少量众所周知的本地/元数据主机名）。 */
export type HostCategory =
  | 'public'
  | 'private'
  | 'loopback'
  | 'link-local'
  | 'metadata'
  | 'unspecified'
  | 'multicast'
  | 'reserved'
  | 'unknown';

function parseIPv4(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums;
}

function classifyIPv4(octets: number[]): HostCategory {
  const [a, b, c, d] = octets;
  if (a === 0) return 'unspecified';
  if (a === 127) return 'loopback';
  if (a === 169 && b === 254) {
    return c === 169 && d === 254 ? 'metadata' : 'link-local';
  }
  if (a === 10) return 'private';
  if (a === 172 && b >= 16 && b <= 31) return 'private';
  if (a === 192 && b === 168) return 'private';
  // CGNAT / Tailscale 地址：不是公网，未保存目标按私网口径拒绝。
  if (a === 100 && b >= 64 && b <= 127) return 'private';
  // 198.18.0.0/15（benchmark / Clash fake-ip）。
  if (a === 198 && (b === 18 || b === 19)) return 'private';
  // 文档保留段（TEST-NET-1/2/3）。
  if (
    (a === 192 && b === 0 && c === 2) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  ) {
    return 'reserved';
  }
  if (a === 255 && b === 255 && c === 255 && d === 255) return 'reserved';
  if (a >= 224) return 'multicast';
  return 'public';
}

/** 解析 IPv6 文本为 16 字节；支持 `::` 压缩、zone id、嵌入的 IPv4 尾段。 */
function parseIPv6(rawHost: string): number[] | null {
  let host = rawHost.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  const zoneIndex = host.indexOf('%');
  if (zoneIndex >= 0) host = host.slice(0, zoneIndex);
  // 嵌入 IPv4 尾段（`::ffff:192.168.1.1`）先换成两个十六进制组。
  if (host.includes('.')) {
    const lastColon = host.lastIndexOf(':');
    if (lastColon < 0) return null;
    const v4 = parseIPv4(host.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    host = `${host.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = host.split('::');
  if (halves.length > 2) return null;
  const parseGroups = (part: string): number[] | null => {
    if (part === '') return [];
    const groups: number[] = [];
    for (const group of part.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      groups.push(parseInt(group, 16));
    }
    return groups;
  };
  const head = parseGroups(halves[0]);
  const tail = halves.length === 2 ? parseGroups(halves[1]) : [];
  if (head === null || tail === null) return null;
  let groups: number[];
  if (halves.length === 1) {
    groups = head;
  } else {
    const zeros = 8 - head.length - tail.length;
    if (zeros < 0) return null;
    groups = [...head, ...new Array<number>(zeros).fill(0), ...tail];
  }
  if (groups.length !== 8) return null;
  const bytes: number[] = [];
  for (const group of groups) {
    bytes.push((group >> 8) & 0xff, group & 0xff);
  }
  return bytes;
}

function classifyIPv6(bytes: number[]): HostCategory {
  const allZero = bytes.every((b) => b === 0);
  if (allZero) return 'unspecified';
  // ::1
  if (bytes.slice(0, 15).every((b) => b === 0) && bytes[15] === 1) return 'loopback';
  // ::ffff:a.b.c.d（IPv4-mapped）：按 IPv4 语义分类。
  if (
    bytes.slice(0, 10).every((b) => b === 0) &&
    bytes[10] === 0xff &&
    bytes[11] === 0xff
  ) {
    return classifyIPv4([bytes[12], bytes[13], bytes[14], bytes[15]]);
  }
  // fe80::/10 link-local
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return 'link-local';
  // fc00::/7 unique local
  if ((bytes[0] & 0xfe) === 0xfc) return 'private';
  // ff00::/8 multicast
  if (bytes[0] === 0xff) return 'multicast';
  return 'public';
}

/**
 * 主机名分类。DNS 域名一律先归 `public`（字面量无法判断解析结果）；
 * `connection-probe.ts` 在真正发请求前会用 dns.lookup 再核一遍。
 */
export function classifyHostname(rawHost: string): HostCategory {
  if (typeof rawHost !== 'string') return 'unknown';
  const host = rawHost.trim().toLowerCase().replace(/\.+$/, '');
  if (host === '') return 'unknown';
  if (host === 'localhost' || host.endsWith('.localhost')) return 'loopback';
  if (
    host === 'metadata' ||
    host === 'metadata.google.internal' ||
    host.endsWith('.metadata.google.internal') ||
    host === 'instance-data' ||
    host === 'instance-data.ec2.internal'
  ) {
    return 'metadata';
  }
  const v4 = parseIPv4(host);
  if (v4) return classifyIPv4(v4);
  if (host.includes(':')) {
    const v6 = parseIPv6(host);
    return v6 ? classifyIPv6(v6) : 'unknown';
  }
  return 'public';
}

/** 未保存目标是否属于「绝不该被浏览器外探测」的本地/内网段。 */
export function isPrivateOrLocalHost(rawHost: string): boolean {
  const category = classifyHostname(rawHost);
  return category !== 'public' && category !== 'unknown';
}

/** adminApiUrl 里绝不允许出现的地址段（APIPA 元数据 / 未指定 / 多播 / 保留）。 */
export function isForbiddenAdminApiHost(rawHost: string): boolean {
  const category = classifyHostname(rawHost);
  return (
    category === 'metadata' ||
    category === 'link-local' ||
    category === 'unspecified' ||
    category === 'multicast' ||
    category === 'reserved'
  );
}

export type AdminApiUrlVerdict =
  | { ok: true; value: string }
  | { ok: false; error: string };

/**
 * P2-2：`config:save` 的 adminApiUrl 语义校验。
 *
 * 要求：绝对 http(s)、无 userinfo / query / hash；拒绝 APIPA/元数据段。
 * **不禁止私网 / loopback**：`http://192.168.x.x:3105` / `http://localhost:3105`
 * 是桌面执行器的主要部署形态（见 network-util.ts 同段注释）。origin 变更的
 * 二次确认不在本函数表达——现有 `config:save` 返回契约没有确认通道，调用方
 * （config-write-policy）只记 warn 并保留。
 */
export function validateAdminApiUrl(raw: unknown): AdminApiUrlVerdict {
  if (typeof raw !== 'string') return { ok: false, error: 'adminApiUrl 必须是字符串' };
  const value = raw.trim();
  if (value === '') return { ok: true, value: '' };
  const parsed = parseHttpUrl(value);
  if (!parsed.ok) {
    switch (parsed.reason) {
      case 'protocol':
        return { ok: false, error: 'adminApiUrl 仅支持 http/https 协议' };
      case 'userinfo':
        return { ok: false, error: 'adminApiUrl 不得包含用户名/密码（userinfo）' };
      case 'query':
        return { ok: false, error: 'adminApiUrl 不得包含 query 参数（?）' };
      case 'hash':
        return { ok: false, error: 'adminApiUrl 不得包含 hash（#）' };
      case 'host':
        return { ok: false, error: 'adminApiUrl 缺少主机名' };
      default:
        return { ok: false, error: 'adminApiUrl 必须是绝对 http(s) URL' };
    }
  }
  if (isForbiddenAdminApiHost(parsed.url.hostname)) {
    return {
      ok: false,
      error: 'adminApiUrl 不得指向链路本地/元数据地址（如 169.254.169.254）',
    };
  }
  return { ok: true, value };
}

/** 取 URL 的 origin（解析失败返回 null，绝不抛）。 */
export function urlOrigin(raw: unknown): string | null {
  const parsed = parseHttpUrl(raw);
  return parsed.ok ? parsed.url.origin : null;
}

/** P2-4：目标必须是 https，且与配置中台**同源**（origin 全等）。 */
export function isHttpsSameOrigin(rawUrl: unknown, baseUrl: unknown): boolean {
  const target = parseHttpUrl(rawUrl, { httpsOnly: true, allowQuery: true, allowHash: true });
  const base = parseHttpUrl(baseUrl, { allowQuery: true, allowHash: true });
  return target.ok && base.ok && target.url.origin === base.url.origin;
}

export type ConnectionTestUrlVerdict =
  | { allowed: true; url: URL; savedOrigin: boolean }
  | {
      allowed: false;
      reason: 'invalid-url' | 'unsupported-protocol' | 'private-target';
      protocol?: string;
    };

/**
 * P2-1：`config:test-connection` 的目标判定。
 *
 * UI（Wizard / ConfigPage）允许「先测试再保存」，所以不能只认已保存 origin：
 *   · 目标 origin === 已保存 adminApiUrl 的 origin ⇒ **放行**（这是正常部署
 *     形态，允许 localhost / 192.168 等私网）；
 *   · 其它目标 ⇒ 必须通过公网口径（拒绝 loopback / 私网 / link-local /
 *     元数据 / multicast / reserved 字面量；域名在 connection-probe 里做 DNS
 *     解析后的地址复核）。
 */
export function evaluateConnectionTestUrl(
  rawUrl: unknown,
  savedAdminApiUrl: unknown,
): ConnectionTestUrlVerdict {
  const parsed = parseHttpUrl(rawUrl);
  if (!parsed.ok) {
    if (parsed.reason === 'protocol') {
      let protocol = '';
      if (typeof rawUrl === 'string') {
        try {
          protocol = new URL(rawUrl.trim()).protocol;
        } catch {
          protocol = '';
        }
      }
      return { allowed: false, reason: 'unsupported-protocol', protocol };
    }
    return { allowed: false, reason: 'invalid-url' };
  }
  const saved = parseHttpUrl(savedAdminApiUrl);
  if (saved.ok && parsed.url.origin === saved.url.origin) {
    return { allowed: true, url: parsed.url, savedOrigin: true };
  }
  if (isPrivateOrLocalHost(parsed.url.hostname)) {
    return { allowed: false, reason: 'private-target' };
  }
  return { allowed: true, url: parsed.url, savedOrigin: false };
}
