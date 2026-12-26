/**
 * R34-N3 / R35 N3：CLI 输出面的凭据清洗。
 *
 * `packages/mcp-server` 已有 `redactUrlUserInfo`（值级 URL userinfo 打码）与
 * `sanitizeErrorText`（ANSI/C0/C1 折叠），但 acf-cli 是独立发布的 ESM 包
 * （`rootDir: src`、发布物只有 `dist`），不能跨包导入。这里内联**同语义**的
 * 纯函数，供 client（人读错误）、config（config show）、ui（--json 错误体）
 * 共用一份判据，避免三处各写一套而漂移。
 *
 * R35 N3：`--json` 错误体的 `params` 是任意嵌套对象（可能来自后端响应或 SDK
 * 挂载的 err.params）。`redactErrorDetail` 把键级 `[redacted]` 与值级 URL
 * userinfo 打码合成同一趟遍历；环、深度与非 plain object 一律有界处理。
 *
 * R36 S1：错误文本（message / 递归字符串叶子）除 URL userinfo 外，还识别裸
 * `Bearer <token>`（大小写不敏感，保留原前缀）与裸 JWT（三段 base64url，header
 * 与 payload 均以 `eyJ` 开头）→ `[redacted]`。普通长词、版本号、路径不变。
 */

/** 敏感键值的统一掩码（与 URL userinfo 的 `[redacted]` 同形）。 */
export const REDACTED = '[redacted]';

/** 与 mcp-server 同名常量一致：打码后保留 `[redacted]@` 结构。 */
export const REDACTED_USERINFO = REDACTED;

/** 深度超限的整枝占位（fail-closed）；与环占位分开便于定位。 */
export const DEPTH_LIMIT = '[depth-limit]';
export const CIRCULAR = '[circular]';
/** 非 plain object 不递归、不原样放行；具体类型不在错误详情里复刻。 */
export const UNSERIALIZABLE = '[unserializable]';
/** 根 depth=0；depth > MAX_DEPTH 的整枝（含标量叶子）都替换为 DEPTH_LIMIT。 */
export const MAX_DEPTH = 12;

/**
 * URL userinfo 打码（`scheme://user:pass@host` → `scheme://[redacted]@host`）。
 *
 * 判据与 mcp-server `redactUrlUserInfo` 逐条一致：
 *  - 只认 `scheme://userinfo@`；scheme 不设白名单（http/ssh/git+ssh/postgres/…）；
 *  - userinfo 取 `//` 之后到 `@` 的最长片段，`/`、`?`、`#`、空白、`[]`、`,`、`;`
 *    一出现即停止，避免跨过 path/query 把普通文本里的邮箱吃掉；
 *  - 只替换 userinfo，host/port/path/query/hash 逐字保留；
 *  - `mailto:a@b.com`、裸写 `user@example.com`、scp-like `git@host:path` 不命中；
 *  - 已打码的 `[redacted]` / `%5Bredacted%5D` 幂等（字符类排除 `[`/`]` + 显式兜底）。
 *
 * 性能：无 `@` 走 `includes('@')` 快路径；正则无嵌套量词，长文本不回溯爆炸。
 */
const URL_USERINFO_RE = /([a-z][a-z0-9+.-]*:\/\/)([^\s/?#\[\],;]+)@/gi;

/** 只做 URL userinfo 打码（R34-N3 判据，逐字未改）。 */
function redactUrlUserInfoOnly(text: string): string {
  if (!text.includes('@')) return text;
  return text.replace(
    URL_USERINFO_RE,
    (whole: string, scheme: string, userinfo: string) =>
      userinfo.toLowerCase() === '%5bredacted%5d'
        ? whole
        : `${scheme}${REDACTED_USERINFO}@`,
  );
}

// ── R36 S1：错误文本里的裸 Bearer / JWT ─────────────────────────────────────

/**
 * `Bearer <token>`：大小写不敏感，保留原前缀（`Bearer ` 的大小写与空白）。
 * token 字符集按 RFC 6750 的 b64token：`ALPHA / DIGIT / "-" / "." / "_" / "~" /
 * "+" / "/"`，允许尾随 `=` 填充。`[` / `<` 不在字符集内，所以已经打码的
 * `Bearer [redacted]` 与占位形态 `Bearer <token>` 不会再次命中（幂等）。
 */
const BEARER_TOKEN_RE = /(\bBearer[ \t]+)[A-Za-z0-9._~+/-]+=*/gi;

/**
 * 裸 JWT：三段 base64url，header 与 payload 均以 `eyJ` 开头（JSON `{"` 的
 * base64url 前缀）。前后用 base64url 字符的 lookaround 锚定，避免把更长
 * base64url 串的中间片段当成 JWT；第三段允许为空（alg:none 无签名 JWT 也是凭据）。
 * 普通长词没有点、版本号（1.2.3）与路径不匹配 `eyJ…eyJ…` 形状，不会被误伤。
 */
const JWT_RE =
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]*\.eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*(?![A-Za-z0-9_-])/g;

/**
 * 本平台 API Key（`acf_<body ≥ 8 chars>`，大小写敏感：全大写环境变量名
 * `ACF_API_KEY` / `ACF_TOKEN` 不受影响）。前向 lookbehind 排除字母/数字/下划线/
 * 连字符，避免误伤普通标识符；已打码的 `[redacted]` 不含 `acf_`（幂等）。
 */
const ACF_API_KEY_RE = /(?<![A-Za-z0-9_-])acf_[A-Za-z0-9._-]{8,}/g;

/**
 * SSE 建流短效票据查询参数（`?ticket=<val>` / `&ticket=<val>` / `ticket=<val>`）：
 * 防止 axios / 网络流报错把带 `?ticket=...` 的完整 URL 打印到终端或 NDJSON。
 * 负向前瞻排除已打码的 `[redacted]` 与文档占位 `<...>`（幂等）。
 */
const SSE_TICKET_PARAM_RE = /(\bticket=)(?!\[redacted\]|<[^>\s]+>)[^&\s"'#)\]]+/gi;

/**
 * R36 S1 + BUG-PLAT-13：文本凭据统一打码
 * （URL userinfo → 裸 Bearer → 裸 JWT → 本平台 `acf_` API Key → SSE `ticket=`）。
 *
 * 幂等：已打码的 `[redacted]` 不再命中任何一条规则。只做字符串替换，不 trim、
 * 不折叠空白——调用方（formatApiError）随后仍走 sanitizeErrorText。
 */
export function redactCredentialText(text: string): string {
  let out = redactUrlUserInfoOnly(text);
  if (out.toLowerCase().includes('bearer')) {
    out = out.replace(BEARER_TOKEN_RE, (_whole: string, prefix: string) => prefix + REDACTED);
  }
  if (out.includes('eyJ')) out = out.replace(JWT_RE, REDACTED);
  if (out.includes('acf_')) out = out.replace(ACF_API_KEY_RE, REDACTED);
  if (out.toLowerCase().includes('ticket=')) {
    out = out.replace(SSE_TICKET_PARAM_RE, (_whole: string, prefix: string) => prefix + REDACTED);
  }
  return out;
}

/**
 * 兼容导出（R34-N3 起的名字）：R36 起文本凭据统一由 `redactCredentialText`
 * 承担，`formatApiError` 等既有调用点经由本函数同样获得裸 Bearer/JWT 打码；
 * URL userinfo 的判据与输出逐字不变。
 */
export function redactUrlUserInfo(text: string): string {
  return redactCredentialText(text);
}

// ── R35 N3：错误详情深度脱敏 ───────────────────────────────────────────────

/**
 * 键名归一化：小写 + 去掉所有非字母数字。
 *
 * 与 mcp-server `redactSensitive` 同一口径：`access_token` / `access-token` /
 * `Access Token` / `AccessToken` 折叠为同一个 `accesstoken`。
 */
function normalizeSensitiveKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * 凭据词干（归一化后**包含**即命中）。沿用 mcp-server 的词干表，另加
 * `cookie`（同时覆盖 `Cookie` 与归一化后的 `setcookie` / `Set-Cookie`）。
 *
 * `token` / `secret` 是短泛义词干，需配合下方元信息例外，避免误伤
 * `maxTokens` / `tokenCount` / `secretName` 这类计数与描述字段。
 */
const SENSITIVE_STEMS = [
  'password',
  'passwd',
  'secret',
  'apikey',
  'privatekey',
  'accesstoken',
  'refreshtoken',
  'tokenhash',
  'clientsecret',
  'webhooksecret',
  'credential',
  'authorization',
  'cookie',
  'token',
] as const;

/** `token` 允许的计数/描述前缀（`maxTokens` / `totalTokensIn` / `inputTokens` …）。 */
const TOKEN_PREFIX_QUALIFIERS = [
  'count',
  'counts',
  'num',
  'total',
  'max',
  'min',
  'limit',
  'size',
  'length',
  'used',
  'usage',
  'remaining',
  'reserved',
  'budget',
  'quota',
  'in',
  'out',
  'input',
  'output',
  'prompt',
  'completion',
  'before',
  'after',
] as const;

/** `token` 允许的计数/描述后缀（`tokenCount` / `tokensUsed` / `tokenType` …）。 */
const TOKEN_SUFFIX_QUALIFIERS = [
  'count',
  'counts',
  'num',
  'total',
  'max',
  'min',
  'limit',
  'size',
  'length',
  'used',
  'usage',
  'remaining',
  'reserved',
  'budget',
  'quota',
  'in',
  'out',
  'before',
  'after',
  'rotation',
  'epoch',
  'name',
  'names',
  'label',
  'type',
  'kind',
] as const;

/** `secret` 只允许「名字/类型」后缀；`secretCount` / `secretInput` 仍要剥。 */
const SECRET_SUFFIX_QUALIFIERS = ['name', 'names', 'label', 'type', 'kind'] as const;

/** 限定词按长度降序：`input` 必须先于 `in` 命中，`output` 先于 `out`。 */
function longestFirst(list: readonly string[]): readonly string[] {
  return [...list].sort((a, b) => b.length - a.length);
}

const TOKEN_PREFIX_LONGEST_FIRST = longestFirst(TOKEN_PREFIX_QUALIFIERS);
const TOKEN_SUFFIX_LONGEST_FIRST = longestFirst(TOKEN_SUFFIX_QUALIFIERS);
const SECRET_SUFFIX_LONGEST_FIRST = longestFirst(SECRET_SUFFIX_QUALIFIERS);

type SoftStem = 'token' | 'secret';

function isSoftStem(stem: string): stem is SoftStem {
  return stem === 'token' || stem === 'secret';
}

/**
 * 去掉允许位置上的元信息限定词后，是否恰好只剩 `stem`（单复数）。
 * 与 mcp-server `isMetadataOnlyKey` 同语义；限定词只可能在首尾，4 轮封顶。
 */
function isMetadataOnlyKey(normalized: string, stem: SoftStem): boolean {
  const prefixes: readonly string[] = stem === 'token' ? TOKEN_PREFIX_LONGEST_FIRST : [];
  const suffixes: readonly string[] =
    stem === 'token' ? TOKEN_SUFFIX_LONGEST_FIRST : SECRET_SUFFIX_LONGEST_FIRST;
  let rest = normalized;
  let stripped = false;
  for (let round = 0; round < 4; round += 1) {
    const prefix = prefixes.find((q) => rest.length > q.length && rest.startsWith(q));
    if (prefix) {
      rest = rest.slice(prefix.length);
      stripped = true;
      continue;
    }
    const suffix = suffixes.find((q) => rest.length > q.length && rest.endsWith(q));
    if (suffix) {
      rest = rest.slice(0, -suffix.length);
      stripped = true;
      continue;
    }
    break;
  }
  if (!stripped) return false;
  return rest === stem || rest === `${stem}s`;
}

/**
 * 唯一键名判据：顶层与任意嵌套层共用。
 *
 * 1. 归一化后不含任何凭据词干 ⇒ 不剥；
 * 2. 命中任一**无条件**词干（password / apikey / cookie / credential …）⇒ 剥；
 * 3. 只剩 `token` / `secret` ⇒ 仅当所有命中词干都满足元信息例外才放行
 *    （`secretToken` 这类双词干键必须两边都成立，否则剥）。
 */
function isSensitiveKey(key: string): boolean {
  const normalized = normalizeSensitiveKey(key);
  if (normalized.length === 0) return false;
  const matched = SENSITIVE_STEMS.filter((stem) => normalized.includes(stem));
  if (matched.length === 0) return false;
  const soft = matched.filter(isSoftStem);
  if (soft.length !== matched.length) return true;
  return !soft.every((stem) => isMetadataOnlyKey(normalized, stem));
}

/** 严格 plain object：Object 字面量 / Object.create(null)，不含 Date/Error/Buffer。 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  try {
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  } catch {
    return false;
  }
}

/**
 * R35 N3：错误详情（`--json` 的 `params`）深度脱敏纯函数。
 *
 * - plain object / array 递归；字符串叶子复用 `redactCredentialText`（URL
 *   userinfo + 裸 Bearer/JWT），其它基本类型原样保留；
 * - 敏感键名归一化后包含凭据词干 ⇒ 整值 `[redacted]`（不递归其内部）；
 *   正常字段（taskId / name / count / status / limit / message、token 计数与
 *   secret 名称/类型等元信息）逐字保留；
 * - 返回全新结构，不修改入参；
 * - 循环引用 → `[circular]`（按当前递归路径判环，共享的非环引用仍正常展开）；
 * - 根 depth=0，depth > MAX_DEPTH → 整枝 `[depth-limit]`（fail-closed）；
 * - Date / Error / Buffer / Map / 类实例等非 plain object → `[unserializable]`，
 *   不递归、不原样回传（Buffer/Error 原样回传可能把内容或 message 带进 JSON）。
 */
export function redactErrorDetail(
  value: unknown,
  depth = 0,
  seen = new WeakSet<object>(),
): unknown {
  if (depth > MAX_DEPTH) return DEPTH_LIMIT;
  if (typeof value === 'string') return redactCredentialText(value);
  if (value === null || typeof value !== 'object') {
    return typeof value === 'function' ? UNSERIALIZABLE : value;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return CIRCULAR;
    seen.add(value);
    try {
      return value.map((item) => redactErrorDetail(item, depth + 1, seen));
    } catch {
      return UNSERIALIZABLE;
    } finally {
      seen.delete(value);
    }
  }
  if (!isPlainObject(value)) return UNSERIALIZABLE;
  if (seen.has(value)) return CIRCULAR;
  seen.add(value);
  try {
    let entries: [string, unknown][];
    try {
      entries = Object.entries(value);
    } catch {
      return UNSERIALIZABLE;
    }
    const outEntries: [string, unknown][] = [];
    for (const [key, raw] of entries) {
      outEntries.push([
        key,
        isSensitiveKey(key) ? REDACTED : redactErrorDetail(raw, depth + 1, seen),
      ]);
    }
    // Object.fromEntries 用 CreateDataProperty，`__proto__` 只作普通自有键，不触发原型 setter。
    return Object.fromEntries(outEntries);
  } finally {
    seen.delete(value);
  }
}
