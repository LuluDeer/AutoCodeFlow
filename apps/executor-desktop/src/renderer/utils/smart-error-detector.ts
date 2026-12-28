/**
 * INNOV-1 · 本地异常哨兵（Smart Error Detector）纯函数规则引擎。
 *
 * 面向一线研发/运维在桌面端高频粘贴终端、IDE 或日志报错堆栈的场景：
 *   1. 纯本地规则瞬间识别 7 类典型异常（零网络请求、零外部依赖、可由裸 Node ESM 直跑）；
 *   2. 对普通聊天文本、业务代码、SQL、YAML 配置、INFO 日志严格返回 null（零误报）；
 *   3. 在提取 headline、生成 sanitizedSnippet 与双语排障提示词之前，强制执行本地凭据脱敏
 *      （Bearer / acf_* / sk-* / eyJ* JWT / URL userinfo / password= / token= / PEM 等），
 *      并统计 redactionCount 透明告知用户已自动保护多少处敏感信息；
 *   4. 内置超长日志输入边界保护与安全截断，防止超大剪贴板阻塞渲染线程或截断出半截密钥。
 */

export type ErrorCategory =
  | 'k8s'
  | 'database'
  | 'network'
  | 'typescript'
  | 'runtime_stack'
  | 'http_5xx'
  | 'oom_exit';

export type DetectionConfidence = 'high' | 'medium';

export interface DetectedErrorSnippet {
  category: ErrorCategory;
  confidence: DetectionConfidence;
  headline: string;
  redactionCount: number;
  sanitizedSnippet: string;
  suggestedPromptZh: string;
  suggestedPromptEn: string;
}

export interface RedactionResult {
  text: string;
  redactionCount: number;
}

export interface DetectErrorOptions {
  /** sanitizedSnippet 最大字符长度（默认 2000）。 */
  maxSnippetLength?: number;
  /** headline 最大字符长度（默认 120）。 */
  maxHeadlineLength?: number;
}

export const REDACTED_PLACEHOLDER = '[REDACTED]';
export const DEFAULT_MAX_SNIPPET_LENGTH = 2000;
export const DEFAULT_MAX_HEADLINE_LENGTH = 120;
export const MAX_INPUT_SCAN_LENGTH = 24_000;

const MIN_SNIPPET_LIMIT = 80;
const MIN_HEADLINE_LIMIT = 24;

export const ERROR_CATEGORY_LABELS: Readonly<
  Record<ErrorCategory, { readonly zh: string; readonly en: string }>
> = {
  k8s: { zh: 'Kubernetes 异常', en: 'Kubernetes' },
  database: { zh: '数据库报错', en: 'Database' },
  network: { zh: '网络连接异常', en: 'Network' },
  typescript: { zh: 'TypeScript 类型错误', en: 'TypeScript' },
  runtime_stack: { zh: '运行时堆栈', en: 'Runtime Stack' },
  http_5xx: { zh: 'HTTP 5xx 故障', en: 'HTTP 5xx' },
  oom_exit: { zh: '内存溢出 / 进程强杀', en: 'OOM / Exit 137' },
};

export function getCategoryLabel(category: ErrorCategory, locale: 'zh' | 'en'): string {
  return ERROR_CATEGORY_LABELS[category][locale];
}

// ── 1. 本地凭据脱敏器（零网络、防重复计数） ────────────────────────────────────

const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

const URL_USERINFO_RE =
  /(\b(?:https?|postgres(?:ql)?|mysql|mariadb|redis(?:s)?|mongodb(?:\+srv)?|amqp(?:s)?|sftp|ftp|mssql|ldap(?:s)?):\/\/)([^\s:@/"'`<>]+:[^\s@/"'`<>]+)(@)/gi;

const BEARER_TOKEN_RE = /(\bBearer[ \t]+)([A-Za-z0-9._~+/=-]{8,})/gi;

const JWT_TOKEN_RE =
  /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g;

const ACF_TOKEN_RE = /\bacf_[A-Za-z0-9_-]{6,}\b/g;

const SK_TOKEN_RE =
  /\bsk(?:-[A-Za-z0-9_-]{8,}|_(?:live|test)_[A-Za-z0-9_-]{8,})\b/g;

const VENDOR_TOKEN_RE =
  /\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,})\b/g;

const SECRET_KEY_NAMES =
  '(?:x[_-]?api[_-]?key|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|id[_-]?token|session[_-]?token|csrf[_-]?token|bearer[_-]?token|executor[_-]?token|client[_-]?secret|signing[_-]?secret|jwt[_-]?secret|private[_-]?key|pgpassword|db[_-]?pass(?:word)?|redis[_-]?pass(?:word)?|mysql[_-]?pass(?:word)?|password|passwd|pwd|secret[_-]?key|secret|token)';

const QUOTED_KV_SECRET_RE = new RegExp(
  `(["']?\\b${SECRET_KEY_NAMES}\\b["']?\\s*(?:(?<![=!<>])=(?!=)|:)\\s*)(["'])((?:\\\\.|(?!\\2)[^\\n]){1,256})\\2`,
  'gi',
);

const UNQUOTED_KV_SECRET_RE = new RegExp(
  `(\\b${SECRET_KEY_NAMES}\\b\\s*)((?<![=!<>])=(?!=)|:)(\\s*)(?!\\[REDACTED\\])([^\\s"',;&)}\\]\\n]{3,256})`,
  'gi',
);

const NON_SECRET_LITERALS = new Set([
  'null',
  'undefined',
  'true',
  'false',
  'none',
  'empty',
  'redacted',
  '[redacted]',
]);

const COLON_PROSE_WORDS = new Set([
  ...NON_SECRET_LITERALS,
  'required',
  'missing',
  'invalid',
  'expired',
  'failed',
  'mismatch',
  'rejected',
  'denied',
  'unexpected',
  'revoked',
  'malformed',
  'error',
  'ok',
  'enabled',
  'disabled',
  'string',
  'number',
  'boolean',
  'object',
  'unknown',
]);

function isPlaceholderLike(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed === REDACTED_PLACEHOLDER || trimmed.startsWith(REDACTED_PLACEHOLDER)) return true;
  if (/^\*+$/.test(trimmed) || /^\.{3,}$/.test(trimmed)) return true;
  if (/^<[^>\s]{1,40}>$/.test(trimmed)) return true;
  if (/^\$\{[A-Za-z0-9_.-]{1,64}\}$/.test(trimmed)) return true;
  return false;
}

/**
 * 纯本地敏感凭据脱敏：返回打码后文本与精确脱敏次数（同一凭据不重复计数）。
 */
export function redactSensitiveText(input: string): RedactionResult {
  if (typeof input !== 'string' || input.length === 0) {
    return { text: '', redactionCount: 0 };
  }

  let redactionCount = 0;
  let text = input;

  text = text.replace(PEM_PRIVATE_KEY_RE, () => {
    redactionCount += 1;
    return REDACTED_PLACEHOLDER;
  });

  text = text.replace(
    URL_USERINFO_RE,
    (match: string, scheme: string, creds: string, atSign: string) => {
      if (isPlaceholderLike(creds)) return match;
      redactionCount += 1;
      return `${scheme}${REDACTED_PLACEHOLDER}${atSign}`;
    },
  );

  text = text.replace(
    BEARER_TOKEN_RE,
    (match: string, prefix: string, token: string) => {
      if (isPlaceholderLike(token)) return match;
      redactionCount += 1;
      return `${prefix}${REDACTED_PLACEHOLDER}`;
    },
  );

  text = text.replace(JWT_TOKEN_RE, () => {
    redactionCount += 1;
    return REDACTED_PLACEHOLDER;
  });

  text = text.replace(ACF_TOKEN_RE, () => {
    redactionCount += 1;
    return REDACTED_PLACEHOLDER;
  });

  text = text.replace(SK_TOKEN_RE, () => {
    redactionCount += 1;
    return REDACTED_PLACEHOLDER;
  });

  text = text.replace(VENDOR_TOKEN_RE, () => {
    redactionCount += 1;
    return REDACTED_PLACEHOLDER;
  });

  text = text.replace(
    QUOTED_KV_SECRET_RE,
    (match: string, prefix: string, quote: string, value: string) => {
      const lower = value.trim().toLowerCase();
      if (value.trim().length < 3 || isPlaceholderLike(value) || NON_SECRET_LITERALS.has(lower)) {
        return match;
      }
      redactionCount += 1;
      return `${prefix}${quote}${REDACTED_PLACEHOLDER}${quote}`;
    },
  );

  text = text.replace(
    UNQUOTED_KV_SECRET_RE,
    (match: string, keyPrefix: string, sep: string, spaces: string, value: string) => {
      const lower = value.trim().toLowerCase();
      if (isPlaceholderLike(value)) return match;
      if (sep === ':' && COLON_PROSE_WORDS.has(lower)) return match;
      if (sep === '=' && NON_SECRET_LITERALS.has(lower)) return match;
      redactionCount += 1;
      return `${keyPrefix}${sep}${spaces}${REDACTED_PLACEHOLDER}`;
    },
  );

  return { text, redactionCount };
}

// ── 2. 7 类异常规则定义与置信度仲裁 ──────────────────────────────────────────

interface CategoryMatch {
  category: ErrorCategory;
  confidence: DetectionConfidence;
  headlinePattern: RegExp;
  preferLastMatchingLine?: boolean;
}

/** 优先级：同类置信度下更具体的故障域优先（例如 ECONNREFUSED 堆栈归 network 而非泛化 runtime_stack）。 */
const CATEGORY_PRIORITY: readonly ErrorCategory[] = [
  'typescript',
  'k8s',
  'oom_exit',
  'database',
  'http_5xx',
  'network',
  'runtime_stack',
];

// 对话式提问守卫：单行以问号结尾且含常见问答语气、无日志结构时，不触发误报
const CONVERSATIONAL_QUESTION_RE =
  /^(?:请问|帮我|麻烦|怎么|如何|为什么|啥是|什么是|解释一下|what\s+(?:is|does|are)|how\s+(?:do|to|can)|why\s+(?:is|does|did)|can\s+you\s+explain|explain\b)/i;

const STRUCTURED_LOG_SIGNAL_RE =
  /(?:\b(?:ERROR|FATAL|PANIC|CRITICAL)\s*:|\bHTTP\/(?:1\.[01]|2(?:\.0)?|3)\s+5\d\d\b|\berror\s+TS\d{4,5}\s*:|Traceback \(most recent call last\):|\bException in thread\b|^\s+at\s+\S+.*:\d+:\d+|\b\d{1,3}(?:\.\d{1,3}){3}:\d{2,5}\b|\b0\/\d+\s+(?:CrashLoopBackOff|ImagePullBackOff|OOMKilled)\b|\bSQLSTATE\b)/m;

function isLikelyConversationalQuestion(text: string): boolean {
  if (text.includes('\n')) return false;
  if (!/[?？]\s*$/.test(text)) return false;
  if (STRUCTURED_LOG_SIGNAL_RE.test(text)) return false;
  return CONVERSATIONAL_QUESTION_RE.test(text);
}

// -- TypeScript 诊断 --
const TS_HIGH_RE =
  /(?:\berror\s+TS\d{4,5}\s*:|\bTS\d{4,5}\s*:\s*(?:Type|Argument|Cannot|Property|Object|Parameter|Element|Module|Namespace|Expected|Left-hand|Conversion|Interface|Class|Function|Variable|Generic|No overload)\b)/;
const TS_MEDIUM_RE =
  /(?:\.tsx?\(\d+,\d+\)\s*:\s*error\b|\.tsx?:\d+:\d+\s*-\s*error\b)/;

// -- Kubernetes 故障 --
const K8S_HIGH_RE =
  /(?:\b(?:CrashLoopBackOff|ImagePullBackOff|ErrImagePull|CreateContainerConfigError|CreateContainerError|InvalidImageName|RunContainerError)\b|\b(?:FailedScheduling|FailedMount|FailedAttachVolume|FailedCreatePodSandBox|Back-off restarting failed container|Back-off pulling image)\b|\b(?:Liveness|Readiness|Startup)\s+probe\s+failed\b|\bError from server\s*\((?:NotFound|Forbidden|BadRequest|Invalid|Conflict|Timeout|InternalError|Unauthorized|TooManyRequests)\)\s*:|\b(?:kubectl|kubelet|kube-apiserver|helm)\b[^\n]{0,120}\b(?:failed|error|forbidden|unauthorized|context deadline exceeded|Evicted)\b)/i;
const K8S_MEDIUM_RE =
  /\bWarning\s+(?:BackOff|Failed|Unhealthy|FailedSync|Evicted)\b[^\n]{0,120}\b(?:pod|container|kubelet|default-scheduler)\b/i;

// -- OOM / Exit 137 / 内存耗尽 --
const OOM_HIGH_RE =
  /(?:\bOOMKilled\b|\bOOMKilling\b|\bOut of memory:\s*Killed process\b|\b(?:exited\s+with\s+(?:code|status)\s+137|exit\s+(?:code|status)\s*(?:(?<![=!<>])=(?!=)|:)?\s*137)\b|\bFATAL\s+ERROR\s*:[^\n]*(?:JavaScript heap out of memory|Reached heap limit|Allocation failed)|\bjava\.lang\.OutOfMemoryError\b|\bfatal\s+error:\s*runtime:\s*out of memory\b|\b(?:container|docker|pod)\b[^\n]{0,80}\b(?:exit(?:ed)?\s+(?:with\s+)?(?:code|status)?\s*137|SIGKILL|OOM)\b)/i;
const OOM_MEDIUM_RE =
  /(?:\b(?:exited\s+with\s+(?:code|status)\s+(?:139|134)|exit\s+(?:code|status)\s*(?:(?<![=!<>])=(?!=)|:)?\s*(?:139|134))\b|\bMemoryError\s*:|\b(?:Killed|Terminated)\b[^\n]{0,60}(?:\bsignal\s+9\b|\bSIGKILL\b|\bOOM\b))/i;

// -- 数据库报错 --
const PG_SQLSTATES =
  '(?:22P02|42703|42P01|23505|23503|23502|40P01|40001|53300|57P01|28P01|08006|08001|42601|22001|22003|22007)';
const DB_HIGH_RE = new RegExp(
  `(?:\\b(?:ERROR|FATAL|PANIC)\\s*:\\s*(?:${PG_SQLSTATES}\\s*:|[^\\n]{0,140}\\b${PG_SQLSTATES}\\b)|\\bSQLSTATE(?:\\[${PG_SQLSTATES}\\]|\\s*[:=]?\\s*${PG_SQLSTATES}\\b)|\\b(?:ERROR|FATAL)\\s*:\\s*(?:invalid input syntax for type|column\\s+"[^"]+"\\s+(?:of relation\\s+"[^"]+"\\s+)?does not exist|relation\\s+"[^"]+"\\s+does not exist|duplicate key value violates unique constraint|violates foreign key constraint|violates not-null constraint|deadlock detected|too many clients already|password authentication failed for user|syntax error at or near)\\b|\\b(?:pq:|pg:|psycopg2\\.|asyncpg\\.|QueryFailedError:|PrismaClientKnownRequestError|SequelizeDatabaseError|OperationalError:\\s*\\(|IntegrityError:)|\\bERROR\\s+\\d{4}\\s*\\([0-9A-Z]{5}\\)\\s*:|\\bER_(?:DUP_ENTRY|NO_SUCH_TABLE|BAD_FIELD_ERROR|ACCESS_DENIED_ERROR|LOCK_DEADLOCK|CON_COUNT_ERROR|PARSE_ERROR)\\b|\\bSQLITE_(?:BUSY|LOCKED|CONSTRAINT|CORRUPT|ERROR|READONLY)\\b|\\b(?:MongoServerError|MongoNetworkError|ReplyError:\\s*(?:NOAUTH|ERR|WRONGTYPE|OOM|MISCONF|CLUSTERDOWN))\\b)`,
  'i',
);
const DB_MEDIUM_RE =
  /(?:\bPG::[A-Z][A-Za-z]+Error\b|\borg\.postgresql\.util\.PSQLException\b|\bcom\.mysql\.[^\s]*Exception\b)/;

// -- HTTP 5xx --
const HTTP_5XX_HIGH_RE =
  /(?:\bHTTP\/(?:1\.[01]|2(?:\.0)?|3)\s+50[0234]\b|\b(?:500\s+Internal\s+Server\s+Error|502\s+Bad\s+Gateway|503\s+Service\s+(?:Temporarily\s+)?Unavailable|504\s+Gateway\s+Time-?out)\b|\b(?:status(?:Code)?\s*(?:(?<![=!<>])=(?!=)|:)\s*50[0234]\b|Request failed with status code 50[0234]\b|upstream timed out[^\n]{0,120}504\b)|\b(?:nginx|envoy|cloudflare|haproxy|traefik|caddy)\b[^\n]{0,100}\b50[0234]\b)/i;
const HTTP_5XX_MEDIUM_RE =
  /(?:\bupstream prematurely closed connection\b|\bno live upstreams\b|\bupstream connect error or disconnect\/reset before headers\b)/i;

// -- 网络连接 / DNS / TLS --
const NETWORK_HIGH_RE =
  /(?:\b(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|EPIPE|EADDRINUSE|EPROTO|ERR_TLS_CERT_ALTNAME_INVALID|CERT_HAS_EXPIRED|UNABLE_TO_VERIFY_LEAF_SIGNATURE|DEPTH_ZERO_SELF_SIGNED_CERT|ERR_CONNECTION_REFUSED)\b|\bdial\s+tcp\s+[^\n]+:\s*(?:connect:\s*connection refused|i\/o timeout|no such host)\b|\b(?:ConnectionRefusedError|urllib3\.exceptions\.(?:MaxRetryError|NewConnectionError)|requests\.exceptions\.(?:ConnectionError|ConnectTimeout|ReadTimeout)|FetchError:)\b)/i;
const NETWORK_MEDIUM_RE =
  /(?:\bSSL_ERROR_[A-Z_]+\b|\bTLS handshake timeout\b|\bx509:\s*certificate\b|\bconnection refused\b[^\n]{0,80}(?:\d{1,3}(?:\.\d{1,3}){3}|localhost|:\d{2,5}))/i;

// -- 运行时堆栈（Node / Python / Java / Go / Rust） --
const NODE_ERROR_HEADER_RE =
  /(?:^|\n)\s*(?:Uncaught\s+)?(?:TypeError|ReferenceError|RangeError|SyntaxError|URIError|EvalError|AggregateError|AssertionError|UnhandledPromiseRejection|Error)\s*:\s*\S/;
const NODE_STACK_FRAME_RE =
  /^\s+at\s+(?:async\s+)?(?:[^\n]+\s+\([^\n]+:\d+:\d+\)|(?:file:\/\/|\/|[A-Za-z]:\\|node:|\S+\.\w+)[^\s]*:\d+:\d+)/gm;

const PYTHON_TRACEBACK_RE = /Traceback \(most recent call last\):/;
const PYTHON_FILE_LINE_RE = /^\s*File\s+"[^"]+",\s+line\s+\d+(?:,\s+in\s+\S+)?/m;
const PYTHON_EXCEPTION_LINE_RE = /^[A-Za-z_][\w.]*(?:Error|Exception)\s*:\s*.+$/m;

const JAVA_HEADER_RE =
  /(?:Exception in thread\s+"[^"]+"|Caused by:\s+[\w.$]+(?:Exception|Error)|\b[\w.$]+(?:Exception|Error)\s*:\s*\S)/;
const JAVA_STACK_FRAME_RE =
  /^\s+at\s+[\w.$<>]+\([\w.$]+\.(?:java|kt|scala|groovy):\d+\)/gm;

const GO_PANIC_RE = /^panic:\s+\S/m;
const GO_GOROUTINE_RE = /\bgoroutine\s+\d+\s+\[[^\]]+\]:/;
const GO_FRAME_RE = /\.go:\d+(?:\s+\+0x[0-9a-f]+)?/;

const RUST_PANIC_RE = /thread\s+'[^']+'\s+panicked\s+at\b/;

const RUNTIME_UNCAUGHT_SINGLE_RE =
  /^\s*Uncaught\s+(?:TypeError|ReferenceError|RangeError|SyntaxError|URIError|Error)\s*:\s*\S+/m;

function countGlobalMatches(pattern: RegExp, text: string): number {
  let count = 0;
  pattern.lastIndex = 0;
  while (pattern.exec(text) !== null) {
    count += 1;
    if (count >= 2) break;
  }
  pattern.lastIndex = 0;
  return count;
}

function matchRuntimeStack(text: string): CategoryMatch | null {
  const nodeFrames = countGlobalMatches(NODE_STACK_FRAME_RE, text);
  if ((NODE_ERROR_HEADER_RE.test(text) && nodeFrames >= 1) || nodeFrames >= 2) {
    return {
      category: 'runtime_stack',
      confidence: 'high',
      headlinePattern: NODE_ERROR_HEADER_RE,
    };
  }

  if (
    PYTHON_TRACEBACK_RE.test(text) ||
    (PYTHON_FILE_LINE_RE.test(text) && PYTHON_EXCEPTION_LINE_RE.test(text))
  ) {
    return {
      category: 'runtime_stack',
      confidence: 'high',
      headlinePattern: PYTHON_EXCEPTION_LINE_RE,
      preferLastMatchingLine: true,
    };
  }

  const javaFrames = countGlobalMatches(JAVA_STACK_FRAME_RE, text);
  if ((JAVA_HEADER_RE.test(text) && javaFrames >= 1) || javaFrames >= 2) {
    return {
      category: 'runtime_stack',
      confidence: 'high',
      headlinePattern: JAVA_HEADER_RE,
    };
  }

  if (
    (GO_PANIC_RE.test(text) && (GO_GOROUTINE_RE.test(text) || GO_FRAME_RE.test(text))) ||
    (GO_GOROUTINE_RE.test(text) && GO_FRAME_RE.test(text))
  ) {
    return {
      category: 'runtime_stack',
      confidence: 'high',
      headlinePattern: GO_PANIC_RE,
    };
  }

  if (RUST_PANIC_RE.test(text)) {
    return {
      category: 'runtime_stack',
      confidence: 'high',
      headlinePattern: RUST_PANIC_RE,
    };
  }

  if (RUNTIME_UNCAUGHT_SINGLE_RE.test(text)) {
    return {
      category: 'runtime_stack',
      confidence: 'medium',
      headlinePattern: RUNTIME_UNCAUGHT_SINGLE_RE,
    };
  }

  return null;
}

function evaluateCandidates(text: string): CategoryMatch[] {
  const matches: CategoryMatch[] = [];

  if (TS_HIGH_RE.test(text)) {
    matches.push({ category: 'typescript', confidence: 'high', headlinePattern: TS_HIGH_RE });
  } else if (TS_MEDIUM_RE.test(text)) {
    matches.push({ category: 'typescript', confidence: 'medium', headlinePattern: TS_MEDIUM_RE });
  }

  if (K8S_HIGH_RE.test(text)) {
    matches.push({ category: 'k8s', confidence: 'high', headlinePattern: K8S_HIGH_RE });
  } else if (K8S_MEDIUM_RE.test(text)) {
    matches.push({ category: 'k8s', confidence: 'medium', headlinePattern: K8S_MEDIUM_RE });
  }

  if (OOM_HIGH_RE.test(text)) {
    matches.push({ category: 'oom_exit', confidence: 'high', headlinePattern: OOM_HIGH_RE });
  } else if (OOM_MEDIUM_RE.test(text)) {
    matches.push({ category: 'oom_exit', confidence: 'medium', headlinePattern: OOM_MEDIUM_RE });
  }

  if (DB_HIGH_RE.test(text)) {
    matches.push({ category: 'database', confidence: 'high', headlinePattern: DB_HIGH_RE });
  } else if (DB_MEDIUM_RE.test(text)) {
    matches.push({ category: 'database', confidence: 'medium', headlinePattern: DB_MEDIUM_RE });
  }

  if (HTTP_5XX_HIGH_RE.test(text)) {
    matches.push({ category: 'http_5xx', confidence: 'high', headlinePattern: HTTP_5XX_HIGH_RE });
  } else if (HTTP_5XX_MEDIUM_RE.test(text)) {
    matches.push({
      category: 'http_5xx',
      confidence: 'medium',
      headlinePattern: HTTP_5XX_MEDIUM_RE,
    });
  }

  if (NETWORK_HIGH_RE.test(text)) {
    matches.push({ category: 'network', confidence: 'high', headlinePattern: NETWORK_HIGH_RE });
  } else if (NETWORK_MEDIUM_RE.test(text)) {
    matches.push({ category: 'network', confidence: 'medium', headlinePattern: NETWORK_MEDIUM_RE });
  }

  const runtimeMatch = matchRuntimeStack(text);
  if (runtimeMatch) {
    matches.push(runtimeMatch);
  }

  return matches;
}

function selectBestMatch(matches: readonly CategoryMatch[]): CategoryMatch | null {
  if (matches.length === 0) return null;
  let best = matches[0];
  for (let i = 1; i < matches.length; i += 1) {
    const candidate = matches[i];
    if (candidate.confidence === 'high' && best.confidence !== 'high') {
      best = candidate;
      continue;
    }
    if (candidate.confidence !== best.confidence) continue;
    if (CATEGORY_PRIORITY.indexOf(candidate.category) < CATEGORY_PRIORITY.indexOf(best.category)) {
      best = candidate;
    }
  }
  return best;
}

// ── 3. 超长输入保护、摘要提取与安全截断 ──────────────────────────────────────

function boundRawInput(normalized: string): string {
  if (normalized.length <= MAX_INPUT_SCAN_LENGTH) return normalized;
  const half = Math.floor(MAX_INPUT_SCAN_LENGTH / 2) - 32;
  let headEnd = half;
  const headBreak = normalized.lastIndexOf('\n', headEnd);
  if (headBreak > half * 0.6) headEnd = headBreak;

  let tailStart = normalized.length - half;
  const tailBreak = normalized.indexOf('\n', tailStart);
  if (tailBreak >= 0 && tailBreak < normalized.length - half * 0.6) {
    tailStart = tailBreak + 1;
  }

  const omitted = Math.max(0, tailStart - headEnd);
  return `${normalized.slice(0, headEnd)}\n... [omitted ${omitted} chars] ...\n${normalized.slice(tailStart)}`;
}

function extractHeadline(
  redactedText: string,
  match: CategoryMatch,
  maxHeadlineLength: number,
): string {
  const lines = redactedText
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) return '';

  let chosen: string | null = null;
  if (match.preferLastMatchingLine) {
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (match.headlinePattern.test(lines[i])) {
        chosen = lines[i];
        break;
      }
    }
  } else {
    for (const line of lines) {
      if (match.headlinePattern.test(line)) {
        chosen = line;
        break;
      }
    }
  }

  const rawHeadline = chosen ?? lines[0];
  if (rawHeadline.length <= maxHeadlineLength) return rawHeadline;
  return `${rawHeadline.slice(0, maxHeadlineLength - 1).trimEnd()}…`;
}

function avoidSplittingRedactedMarker(text: string, cutIndex: number): number {
  const markerStart = text.lastIndexOf(REDACTED_PLACEHOLDER, cutIndex);
  if (
    markerStart >= 0 &&
    markerStart < cutIndex &&
    markerStart + REDACTED_PLACEHOLDER.length > cutIndex
  ) {
    return markerStart;
  }
  return cutIndex;
}

function truncateRedactedSnippet(
  redactedText: string,
  match: CategoryMatch,
  maxSnippetLength: number,
): string {
  if (redactedText.length <= maxSnippetLength) return redactedText;

  // 若关键异常行落在尾部（如长日志末尾的 Python Traceback / Docker exit 137），保留首尾上下文
  if (match.preferLastMatchingLine && maxSnippetLength >= 240) {
    const markerEstimate = 32;
    const budget = maxSnippetLength - markerEstimate;
    const headBudget = Math.floor(budget * 0.38);
    const tailBudget = budget - headBudget;

    let headCut = avoidSplittingRedactedMarker(redactedText, headBudget);
    const headNl = redactedText.lastIndexOf('\n', headCut);
    if (headNl > headBudget * 0.5) headCut = headNl;

    let tailStart = redactedText.length - tailBudget;
    const tailMarkerStart = redactedText.lastIndexOf(REDACTED_PLACEHOLDER, tailStart);
    if (
      tailMarkerStart >= 0 &&
      tailMarkerStart < tailStart &&
      tailMarkerStart + REDACTED_PLACEHOLDER.length > tailStart
    ) {
      tailStart = tailMarkerStart + REDACTED_PLACEHOLDER.length;
    }
    const tailNl = redactedText.indexOf('\n', tailStart);
    if (tailNl >= 0 && redactedText.length - (tailNl + 1) >= tailBudget * 0.5) {
      tailStart = tailNl + 1;
    }

    const omitted = Math.max(1, tailStart - headCut);
    const marker = `\n... [truncated ${omitted} chars] ...\n`;
    const candidate = `${redactedText.slice(0, headCut)}${marker}${redactedText.slice(tailStart)}`;
    if (candidate.length <= maxSnippetLength) return candidate;
  }

  const suffix = `\n... [truncated ${Math.max(1, redactedText.length - maxSnippetLength)} chars]`;
  const rawCut = Math.max(1, maxSnippetLength - suffix.length);
  let cut = avoidSplittingRedactedMarker(redactedText, rawCut);
  const lastNl = redactedText.lastIndexOf('\n', cut);
  if (lastNl > rawCut * 0.65) cut = lastNl;
  const result = `${redactedText.slice(0, cut).trimEnd()}${suffix}`;
  if (result.length <= maxSnippetLength) return result;
  return `${redactedText.slice(0, Math.max(1, maxSnippetLength - 1))}…`;
}

// ── 4. 面向数字员工的结构化排障提示词生成 ────────────────────────────────────

const PROMPT_FOCUS_BY_CATEGORY: Readonly<
  Record<ErrorCategory, { readonly zh: string; readonly en: string }>
> = {
  k8s: {
    zh: '请重点定位 Pod 启动/调度/探针/镜像或配置根因，给出排查用的 kubectl 命令与最小修复方案。',
    en: 'Focus on pod lifecycle, probes, image pull, scheduling, or config root cause, and provide targeted kubectl checks and a minimal fix.',
  },
  database: {
    zh: '请重点解析错误码/SQLSTATE、字段或约束冲突原因，给出安全验证 SQL 与迁移/查询修复建议。',
    en: 'Explain the SQLSTATE/error code, schema or constraint mismatch, safe read-only verification queries, and a concrete migration or query fix.',
  },
  network: {
    zh: '请重点排查目标地址/端口连通性、DNS 解析、代理或 TLS 证书配置，给出本地验证命令与修复步骤。',
    en: 'Diagnose endpoint reachability, port/DNS resolution, proxy, or TLS configuration, and list verification commands plus fix steps.',
  },
  typescript: {
    zh: '请重点解释类型不匹配的根因，在不引入 any 或弱化类型安全的前提下给出精确修改方案。',
    en: 'Explain the exact type mismatch and provide a type-safe fix without introducing any or weakening type checks.',
  },
  runtime_stack: {
    zh: '请沿调用栈定位直接触发点与上游根因，给出最小代码修复补丁及防回归单测思路。',
    en: 'Trace the stack frames to pinpoint the immediate trigger and upstream root cause, then propose a minimal code patch and regression test.',
  },
  http_5xx: {
    zh: '请重点区分网关超时、上游崩溃与连接重置，给出上游日志排查路径、重试/超时参数及修复建议。',
    en: 'Distinguish gateway timeout, upstream crash, and connection reset; provide upstream log checks, timeout/retry tuning, and concrete remediation.',
  },
  oom_exit: {
    zh: '请重点分析容器内存上限（cgroup/requests/limits）与进程堆内存泄漏可能，给出内存分析步骤与配额/代码优化方案。',
    en: 'Analyze container memory limits (cgroup/limits) vs heap leak causes, and recommend profiling commands plus memory limit or code fixes.',
  },
};

function buildSuggestedPrompts(
  category: ErrorCategory,
  sanitizedSnippet: string,
  redactionCount: number,
): { suggestedPromptZh: string; suggestedPromptEn: string } {
  const label = ERROR_CATEGORY_LABELS[category];
  const focus = PROMPT_FOCUS_BY_CATEGORY[category];
  const redactionNoteZh =
    redactionCount > 0 ? `（已在本地自动脱敏 ${redactionCount} 处敏感信息）` : '';
  const redactionNoteEn =
    redactionCount > 0
      ? ` (${redactionCount} sensitive ${redactionCount === 1 ? 'item' : 'items'} locally redacted)`
      : '';

  const suggestedPromptZh = [
    `请帮我诊断以下【${label.zh}】报错${redactionNoteZh}：`,
    `1. 根因分析：${focus.zh}`,
    '2. 请按「可能根因 → 验证命令/检查点 → 修复方案」结构化输出。',
    '',
    '```text',
    sanitizedSnippet,
    '```',
  ].join('\n');

  const suggestedPromptEn = [
    `Please diagnose the following [${label.en}] error${redactionNoteEn}:`,
    `1. Root cause: ${focus.en}`,
    '2. Structure the response as: Root Cause -> Verification Checks -> Concrete Fix.',
    '',
    '```text',
    sanitizedSnippet,
    '```',
  ].join('\n');

  return { suggestedPromptZh, suggestedPromptEn };
}

// ── 5. 主入口 ────────────────────────────────────────────────────────────────

/**
 * 纯本地识别剪贴板或粘贴文本中的典型异常日志。
 * 普通聊天文字、源码片段、正常 INFO 日志、配置文本严格返回 null（零误报）。
 */
export function detectErrorSnippet(
  rawText: string | null | undefined,
  options: DetectErrorOptions = {},
): DetectedErrorSnippet | null {
  if (typeof rawText !== 'string') return null;

  const normalized = rawText.replace(/\r\n?/g, '\n').trim();
  if (normalized.length < 8) return null;
  if (isLikelyConversationalQuestion(normalized)) return null;

  const bounded = boundRawInput(normalized);
  const candidates = evaluateCandidates(bounded);
  const best = selectBestMatch(candidates);
  if (!best) return null;

  const maxSnippetLength = Math.max(
    MIN_SNIPPET_LIMIT,
    Math.floor(options.maxSnippetLength ?? DEFAULT_MAX_SNIPPET_LENGTH),
  );
  const maxHeadlineLength = Math.max(
    MIN_HEADLINE_LIMIT,
    Math.floor(options.maxHeadlineLength ?? DEFAULT_MAX_HEADLINE_LENGTH),
  );

  // 强制先全量本地脱敏，再提取 headline、截断 snippet 与拼接排障提示词
  const { text: redactedText, redactionCount } = redactSensitiveText(bounded);
  const headline = extractHeadline(redactedText, best, maxHeadlineLength);
  const sanitizedSnippet = truncateRedactedSnippet(redactedText, best, maxSnippetLength);
  const { suggestedPromptZh, suggestedPromptEn } = buildSuggestedPrompts(
    best.category,
    sanitizedSnippet,
    redactionCount,
  );

  return {
    category: best.category,
    confidence: best.confidence,
    headline,
    redactionCount,
    sanitizedSnippet,
    suggestedPromptZh,
    suggestedPromptEn,
  };
}
