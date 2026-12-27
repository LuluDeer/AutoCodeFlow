/**
 * R110（SEC-MCP-REDACT）：工具出参的**凭据剥除**（防御纵深）。
 *
 * ## 为什么 MCP 侧要自己再挡一层
 *
 * 上游（admin-api）已经做了三件事：`webhookSecret` / `tokenHash` 的 `select: false`、响应 DTO 显式排除、
 * `env` 的 `maskReadSurface()`。R107-A1 逐项核对过，**当前是干净的**。
 *
 * 但 MCP 侧此前是 `JSON_CONTENT(data)` **逐字透传** —— 也就是说：干净的保证**完全依赖上游**。
 * 而上游的保证是三处彼此独立的约定（实体列、DTO、掩码函数），任何一处新增面时漏一次，
 * 凭据就**直接进 LLM 上下文**（然后可能被写进日志、被复述、被存进对话历史）。
 *
 * > 防御纵深的意义不是「上游会错」，而是「上游错了之后还有一层」。
 *
 * ## 判据（SEC-MCP-REDACT 漏网审计后：**一份**归一化判据，顶层键与 `env` 子键共用）
 *
 * 旧实现有**两条**判据：顶层键 = 小写后**精确**匹配一个集合；`env` 子键 = 另一条正则。
 * 两条判据对同一个键名给出相反结论（`access_token` 放顶层不剥、放 `env` 里剥），
 * 且精确匹配吃不到任何变体（snake_case / kebab-case / 前后缀），实测 17/19 个变体漏。
 * 现在只有一条：`isSensitiveKey()`（见下），两个位置都调它。
 *
 * - **归一化**：小写 + 去掉所有非字母数字 ⇒ `access_token` / `access-token` /
 *   `Access Token` / `AccessToken` 折叠成同一个 `accesstoken`；
 * - **包含式命中**：归一化串包含任一「凭据词干」即剥 —— 这样 `webhookSecretOld` /
 *   `currentPassword` / `tokenValue` 这类加了前后缀的键也命中（精确匹配的漏网面）；
 * - **元信息例外（防误剥，**只**对 `token` / `secret` 两个短泛义词干、且**位置敏感**）**：
 *   见下方 `TOKEN_PREFIX_QUALIFIERS` / `TOKEN_SUFFIX_QUALIFIERS` /
 *   `SECRET_SUFFIX_QUALIFIERS`。其余词干（password / apikey / privatekey / credential …）
 *   **无条件剥** —— 否则 `passwordInput` 剥掉尾词就剩 `password`，会被误判成「关于
 *   密码的元信息」而放行（上一版的真实缺陷）；
 * - **有界递归 + fail-closed**：深度上限（超限整枝替换为 `[depth-limit]`，绝不原样放行）+
 *   访问过集合（防循环引用把工具调用打挂）；
 * - **不改原对象**：返回新结构，避免影响调用方后续逻辑。
 */

/**
 * 归一化键名：小写 + 去掉所有非字母数字。
 *
 * 这一层是**唯一的**口径入口：snake_case / kebab-case / 空格 / 点号 / 大小写漂移
 * 都在这里折叠掉，判据本身只认归一化后的形态（不再有「精确匹配一套、正则一套」）。
 */
function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * 凭据词干（归一化后**包含**即命中）。
 *
 * 选「词干」而不是「完整键名」，是为了覆盖真实出参里出现的前后缀变体：
 * `webhookSecretOld` / `currentPassword` / `passwordHash` / `tokenValue` /
 * `x-api-key`（⇒ `xapikey`）。旧实现用完整键名精确匹配，这些一律漏网。
 *
 * `token` / `secret` 这类短词干**必须**配合下面的元信息例外，否则会把
 * `maxTokens` / `tokenCount` 这类计数键误剥。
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

/**
 * **例外只对两个短泛义词干生效**：`token` / `secret`。
 *
 * 其余词干（`password` / `passwd` / `apikey` / `privatekey` / `accesstoken` /
 * `refreshtoken` / `tokenhash` / `clientsecret` / `webhooksecret` / `credential` /
 * `authorization` / `cookie`）**一律无条件剥**，不进任何例外分支 —— 它们的语义就是「凭据本身」，
 * 不存在「关于它的计数」。这条边界是上一版的缺陷修正：上一版用一个全局限定词表，
 * `passwordInput` 剥掉尾词 `input` 后恰好剩 `password`，被判成「关于密码的元信息」
 * 而放行；`apiKeyInput` / `privateKeyInput` / `credentialInput` 同理 —— 但它们都是
 * **装凭据的输入字段**，必须剥。方向永远是「多剥」。
 */

/**
 * `token` 允许的**前缀**限定词（`maxTokens` / `totalTokensIn` / `inputTokens` …）。
 *
 * 出处（真实字段，剥掉会让 agent 失去排障能力）：
 *  - `maxTokens`：`apps/admin-api/src/modules/agent/dto/agent-response.dto.ts:312`
 *    （AgentBudgetResponseDto，经 `agent_session_get` 的 `budgetJson` 出参）、
 *    `apps/admin-api/src/modules/agent/entities/agent-session.entity.ts:132`；
 *  - `totalTokensIn` / `totalTokensOut`：`agent-response.dto.ts:102,105`、
 *    `agent-session.entity.ts:263,266`（AgentSessionDto，经 `agent_session_get` 出参）；
 *  - `promptTokens` / `completionTokens`：`apps/executor-desktop/src/renderer/local-agent/types.ts:58,59`
 *    （执行器侧 LLM 用量）；
 *  - `inputTokens` / `outputTokens`：命名约定同族（`input` 必须先于 `in` 命中，见下），
 *    仓库内暂未出现在 MCP 出参里 —— 记为**未来面**，按同一命名约定钉住。
 */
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

/**
 * `token` 允许的**后缀**限定词（`tokenCount` / `tokensUsed` / `tokensBefore` /
 * `tokenRotationEpoch` …）。
 *
 * 出处（真实字段）：`tokensIn` / `tokensOut`：`agent-response.dto.ts:164,167`、
 * `agent-step.entity.ts:92,95`（AgentStepDto）；`tokensBefore` / `tokensAfter`：
 * `agent-session.entity.ts:86,87`（AgentContextFoldLedgerEntry，列
 * `agent-session.entity.ts:335`，经 `agent_session_get` 出参）；
 * `tokenRotationEpoch`：`apps/admin-api/src/modules/executor/entities/executor.entity.ts:69`
 * （经 `get_executor` 出参）。`tokenCount` / `tokensUsed` / `tokenLimit` / `tokenType`
 * 仓库内暂不存在 —— **未来面**，按命名约定钉住（计数/名字/类型）。
 *
 * ⚠️ `input` / `output` **刻意不在后缀表里**：`inputTokens` 是计数（放行），
 * 而 `tokenInput` 是「装 token 的输入字段」（必须剥）。位置敏感就是这条边界。
 */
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

/**
 * `secret` **只允许后缀**，且只收「名字/类型」这一小撮：`secretName` / `secretType`
 * 是「密钥配的是哪一个」的元信息（未来面，按命名约定钉住）。
 *
 * 刻意**不允许**任何前缀，也**不允许** `count` / `input` / `output` 等后缀：
 * `secretInput` 是装密钥的输入字段、`secretCount` 可能被误读成计数 —— 这两类一律剥
 * （与 `token` 的宽表不同：`secret` 没有「用量/预算」那种真实计数场景）。
 */
const SECRET_SUFFIX_QUALIFIERS = ['name', 'names', 'label', 'type', 'kind'] as const;

/**
 * 精确放行的非凭据词法/元数据复数键（归一化后精确相等，不放宽单数形态或其它词干）：
 *  - `matchedtokens`：`Bm25ToolMatchDto.matchedTokens`（tool-search-microcompact.dto.ts），
 *    为 Okapi BM25 词法检索命中的词元数组（unigrams/bigrams），不是认证令牌；
 *    单数 `matchedToken` 与 `matchedAccessToken` 仍按敏感键照剥。
 */
const EXACT_SAFE_METADATA_KEYS = new Set<string>(['matchedtokens']);

/** 限定词按**长度降序**匹配：`input` 必须先于 `in` 命中，否则 `inputTokens` 会被
 * 切成 `puttokens`（剥完不是词干）⇒ 计数键被误剥。同理 `output` 先于 `out`。 */
function longestFirst(list: readonly string[]): readonly string[] {
  return [...list].sort((a, b) => b.length - a.length);
}

const TOKEN_PREFIX_LONGEST_FIRST = longestFirst(TOKEN_PREFIX_QUALIFIERS);
const TOKEN_SUFFIX_LONGEST_FIRST = longestFirst(TOKEN_SUFFIX_QUALIFIERS);
const SECRET_SUFFIX_LONGEST_FIRST = longestFirst(SECRET_SUFFIX_QUALIFIERS);

/** 允许走「元信息例外」的短泛义词干（其余词干无条件剥，见文件上方说明）。 */
type SoftStem = 'token' | 'secret';

function isSoftStem(stem: string): stem is SoftStem {
  return stem === 'token' || stem === 'secret';
}

/**
 * 归一化键名去掉**允许位置**上的元信息限定词后，是否**恰好**是 `stem`（单复数）。
 *
 * 例（`token`）：`maxtokens` → 前缀 `max` → `tokens` ⇒ 元信息键，不剥；
 *     `totaltokensin` → 前缀 `total` + 后缀 `in` → `tokens` ⇒ 不剥；
 *     `tokeninput` → `input` 不是允许的后缀 ⇒ 照剥；
 *     `tokenrotationepoch` → 后缀 `epoch` → 后缀 `rotation` → `token` ⇒ 不剥。
 * 例（`secret`）：`secretname` → 后缀 `name` → `secret` ⇒ 不剥；
 *     `secretcount` / `secretinput` → 后缀不在白名单 ⇒ 照剥。
 */
function isMetadataOnlyKey(normalized: string, stem: SoftStem): boolean {
  const prefixes: readonly string[] = stem === 'token' ? TOKEN_PREFIX_LONGEST_FIRST : [];
  const suffixes: readonly string[] =
    stem === 'token' ? TOKEN_SUFFIX_LONGEST_FIRST : SECRET_SUFFIX_LONGEST_FIRST;
  let rest = normalized;
  let stripped = false;
  // 限定词只可能出现在首/尾，正常 1-2 轮收敛；4 轮只是病态输入的上限（每轮必然变短）。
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
 * **唯一**的键名判据：顶层键、`env` 子键、任意嵌套层级的键都走这一份。
 *
 * 一致性本身就是判据的一部分：同一个键名无论出现在哪一层，结论必须相同
 * （旧实现的两条判据在 `access_token` 上给出相反结论，见文件头注）。
 *
 * 判定顺序（方向：**多剥**）：
 *  1. 归一化串不含任何凭据词干 ⇒ 不剥；
 *  2. 命中**任一**无条件词干（password / apikey / privatekey / …）⇒ 立即剥，
 *     不再看任何限定词（`passwordInput` / `apiKeyInput` 因此恢复剥除）；
 *  3. 只剩 `token` / `secret` ⇒ 仅当**每个**命中词干都满足「位置敏感的元信息例外」
 *     才放行（`secretToken` 这类双词干键必须两边都成立，否则剥）。
 */
function isSensitiveKey(key: string): boolean {
  const normalized = normalizeKey(key);
  if (normalized.length === 0) return false;
  if (EXACT_SAFE_METADATA_KEYS.has(normalized)) return false;
  const matched = SENSITIVE_STEMS.filter((stem) => normalized.includes(stem));
  if (matched.length === 0) return false;
  const soft = matched.filter(isSoftStem);
  // 命中任何无条件词干（password / apikey / privatekey / credential …）⇒ 立即剥。
  if (soft.length !== matched.length) return true;
  return !soft.every((stem) => isMetadataOnlyKey(normalized, stem));
}

export const REDACTED = '[redacted]';

/**
 * 深度超限的截断标记。fail-closed：整枝替换，不让深层子树原样流进 LLM 上下文。
 * 与环标记 `[circular]` 分开，便于测试与调用方区分两种截断原因。
 */
export const DEPTH_LIMIT = '[depth-limit]';

/**
 * 递归深度上限：足够覆盖真实载荷；超限整枝截断（见 `DEPTH_LIMIT`），
 * 不在病态结构上原样放行——原样放行等于给深层凭据开后门。
 */
const MAX_DEPTH = 12;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 剥除敏感字段，返回**新**结构（不改原对象）。
 */
export function redactSensitive(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  // fail-closed：超限的容器整枝替换为 DEPTH_LIMIT。深层对象里可能藏着敏感叶子，
  // `return value` 会把整棵子树（含 token/password/secret）原样放进 LLM 上下文。
  // 基本类型保持原值：它们不是容器，且敏感键已在父层按 isSensitiveKey 处理完毕。
  if (depth > MAX_DEPTH) {
    return value !== null && typeof value === 'object' ? DEPTH_LIMIT : value;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    return value.map((item) => redactSensitive(item, depth + 1, seen));
  }
  if (!isPlainObject(value)) return value;
  if (seen.has(value)) return '[circular]';
  seen.add(value);

  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (isSensitiveKey(key)) {
      out[key] = raw === null || raw === undefined ? raw : REDACTED;
      continue;
    }
    if (normalizeKey(key) === 'env' && isPlainObject(raw)) {
      // `env` 是用户自己的配置（还可能是合法的非密值），所以只掩**键名像密钥**的那些，
      // 其余原样保留 —— 一刀切会把正常配置也涂掉，让 agent 失去排障能力。
      // 判据与顶层**同一个** isSensitiveKey（旧实现这里走另一条正则，两条判据不一致）。
      const env: Record<string, unknown> = {};
      for (const [envKey, envValue] of Object.entries(raw)) {
        env[envKey] = isSensitiveKey(envKey) && envValue !== null && envValue !== undefined
          ? REDACTED
          : redactSensitive(envValue, depth + 1, seen);
      }
      out[key] = env;
      continue;
    }
    out[key] = redactSensitive(raw, depth + 1, seen);
  }
  return out;
}

/**
 * R147（错误通道值级清洗）：**文本里 URL userinfo 的打码**。
 *
 * ## 为什么键级 `redactSensitive` 不够
 *
 * 键级只能识别「键名像凭据」的值；凭据还会以**值**的形态出现：
 * `https://user:pass@host/repo.git`、`postgres://u:p@db/x`、`ssh://git@host/x`。
 * 上游错误文案会回显请求值（`GIT_REPO_URL_CREDENTIALS` 的 `{{url}}`、
 * `SSRF_CREDENTIALS_IN_URL` 的 `{{url}}`…），这些值会随 `content[0].text`
 * **逐字节**进入 LLM 上下文。故错误通道在 text 与 params 两个面都做这一种最小变换。
 *
 * ## 判据（为什么不是「把整段文本过键级剥除」）
 *
 * 整段文本若按 JSON 键级处理，正常排障文案会被打乱（`token: ...` 之类的说明句
 * 也会被剥）。这里只认 **URL 的 userinfo 段**：
 *
 *  - 形状：`scheme://userinfo@`。`scheme` 只要求 `[a-z][a-z0-9+.-]*` —— **不设白名单**：
 *    仓库真实出现过的 scheme 有 http/https、ssh、git+ssh、postgres/postgresql
 *    （含 postgresql+psycopg2）、redis/rediss、mongodb、mysql、amqp、socks5/socks5h
 *    （`grep -rhoE '[a-z][a-z0-9+.-]*://[^/[:space:]"'\`]*@' apps packages scripts` 实测），
 *    白名单只会漏掉未来协议，而统一按 URL 语法处理不会误伤「无 userinfo」的普通 URL。
 *  - `userinfo` 取 `//` 之后到 `@` 的**最长**片段（`[^\s/?#\[\],;]+`）：`/`、`?`、`#`
 *    一出现就说明已进入 path/query/fragment，不能跨过去吃普通文本里的邮箱；排除
 *    `[`/`]` 让已打码的 `[redacted]` 天然不匹配（幂等），排除 `,`/`;` 防「URL 后紧跟
 *    逗号分隔的邮箱」被连读成 userinfo。
 *  - 只替换 userinfo 为 `[redacted]`，**host/port/path/query/hash 逐字保留**。
 *  - `mailto:a@b.com`（无 `//`）与文本里裸写的 `user@example.com`（无 scheme）不命中。
 *
 * ## 性能
 *
 * 正则形如 `([a-z][a-z0-9+.-]*:\/\/)([^\s/?#\[\],;]+)@`：字符类后只接一个 `@`，
 * **无嵌套量词、无回溯爆炸**；每个字符最多被消费/回退常数次。`redactUrlUserInfo`
 * 对不含 `@` 的字符串走 `includes('@')` 快路径，100KB 错误消息 + JSON 片段直接返回。
 *
 * ## 已知边界（无法靠正则安全覆盖）
 *
 *  - 裸写的 token / password（没有 `scheme://` 形态）不打码——无法与普通词元区分，
 *    整段熵判会误伤正常排障文本（sanitize-secrets 的教训），不在本层做。
 *  - 原始 `@` 出现在 userinfo（非法 URL 形态，如 `https://u:p@ss@host/x`）会按
 *    「最后一个 @ 之前都是 userinfo」打码，host 可能保留残缺片段；属于恶意/畸形
 *    输入，错误文案本身已不可解析。
 *  - scp-like `git@host:path`（无 `//`）不匹配：这种形态结构上不能带密码，且
 *    用户名不是凭据。
 */
const URL_USERINFO_RE = /([a-z][a-z0-9+.-]{0,31}:\/\/)([^\s/?#\[\],;]+)@/gi;

/** 文本里的 URL userinfo → `[redacted]`；无 `@` 或无 `://` 走快路径（长文本保护）。 */
export function redactUrlUserInfo(text: string): string {
  if (!text.includes('@') || !text.includes('://')) return text;
  return text.replace(
    URL_USERINFO_RE,
    (whole: string, scheme: string, userinfo: string) => {
      // `[redacted]` 已被字符类排除；这里兜住外部传入的编码形态（`%5B...%5D`）。
      if (userinfo.toLowerCase() === '%5bredacted%5d') return whole;
      return `${scheme}${REDACTED}@`;
    },
  );
}

/**
 * `Bearer <token>`（RFC 6750 b64token 字符集）：大小写不敏感，保留原 `Bearer ` 前缀。
 * `[` / `<` 不在字符集内，已打码的 `Bearer [redacted]` 与占位 `Bearer <token>` 幂等。
 */
const BEARER_TOKEN_RE = /(\bBearer[ \t]+)[A-Za-z0-9._~+/-]+=*/gi;

/**
 * 裸 JWT：三段 base64url，header 与 payload 均以 `eyJ` 开头（JSON `{"` 前缀）。
 */
const JWT_RE =
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]*\.eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*(?![A-Za-z0-9_-])/g;

/**
 * 平台 API Key（`acf_<body ≥ 8 chars>`，大小写敏感：不误伤 `ACF_API_KEY` 环境变量名）。
 */
const ACF_API_KEY_RE = /(?<![A-Za-z0-9_-])acf_[A-Za-z0-9._-]{8,}/g;

/**
 * 错误通道文本凭据统一清洗（URL userinfo → 裸 Bearer → 裸 JWT → `acf_` API Key）。
 *
 * 必须在任何长度截断（`sanitizeErrorText` 256/512 字符封顶）**之前**调用：
 * 否则横跨截断边界的 `https://user:pass@host`、`Bearer ...`、`acf_...` 或 JWT 会被
 * 截掉特征边界（如 `@` 或第三段），使下游脱敏漏网并把半截明文凭据送入 LLM 上下文。
 *
 * 幂等：已打码的 `[redacted]` 不再命中任何一条规则；无凭据文本逐字节不变。
 */
export function redactCredentialText(text: string): string {
  let out = redactUrlUserInfo(text);
  if (out.toLowerCase().includes('bearer')) {
    out = out.replace(BEARER_TOKEN_RE, (_whole: string, prefix: string) => prefix + REDACTED);
  }
  if (out.includes('eyJ')) {
    out = out.replace(JWT_RE, REDACTED);
  }
  if (out.includes('acf_')) {
    out = out.replace(ACF_API_KEY_RE, REDACTED);
  }
  return out;
}

/**
 * 对任意嵌套结构里的**字符串叶子**做 URL userinfo 打码（返回新结构，不改原值）。
 *
 * 用于 `structuredContent.params`：先经 `redactSensitive` 做键级剥除，再走本函数
 * 做值级打码。深度/环护栏与 `redactSensitive` 同口径（超深整枝 `[depth-limit]`，
 * 环 `[circular]`），保证病态载荷不会把错误通道打挂，也不会原样放行深层字符串。
 */
export function redactUrlUserInfoDeep(
  value: unknown,
  depth = 0,
  seen = new WeakSet<object>(),
): unknown {
  if (typeof value === 'string') return redactUrlUserInfo(value);
  if (depth > MAX_DEPTH) {
    return value !== null && typeof value === 'object' ? DEPTH_LIMIT : value;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    return value.map((item) => redactUrlUserInfoDeep(item, depth + 1, seen));
  }
  if (!isPlainObject(value)) return value;
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(value)) {
    out[key] = redactUrlUserInfoDeep(raw, depth + 1, seen);
  }
  return out;
}
