// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1363 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * INNOV-10 · 离线应急 SOP 手册保险箱（Offline Emergency Runbook Vault）。
 *
 * 定位：解决中台不可达 / 内网 VPN 断连时的应急盲区，在桌面端本地镜像缓存用户钉选的
 * 核心 SOP 手册（最多 50 份、单份正文 ≤ 64 KB UTF-8）：
 *   1. 写入前强制经过纯本地凭据脱敏引擎，清洗 Bearer / Basic / JWT / PEM 私钥 /
 *      连接串账密 / 云厂商与平台 Token / 密码键值对与 CLI 凭据参数，绝不缓存明文机密；
 *      同时保留 `${ENV}` / `$VAR` / `<PLACEHOLDER>` / `{{var}}` 模板占位符供运维直接复用。
 *   2. 记录 `syncedAt`、`contentSha256`（纯 JS FIPS 180-4 同步计算，防篡改核验）与
 *      `staleAfterHours`（默认超过 72 小时自动标记「建议联网刷新」）。
 *   3. 提供纯本地毫秒级全文检索 `searchOfflineRunbooks(entries, query)` 与 Markdown
 *      步骤 / 代码块结构提取器（支持一键提取可复制应急命令与高危步骤识别）。
 */

export const OFFLINE_RUNBOOK_VAULT_STORAGE_KEY = 'acf.desktop.offlineRunbookVault.v1';
export const MAX_VAULT_ENTRIES = 50;
export const MAX_ENTRY_CONTENT_BYTES = 64 * 1024;
export const DEFAULT_STALE_AFTER_HOURS = 72;
export const MIN_STALE_AFTER_HOURS = 1;
export const MAX_STALE_AFTER_HOURS = 24 * 365;
export const REDACTED_PLACEHOLDER = '[REDACTED]';

export const MAX_ID_LEN = 80;
export const MAX_TITLE_LEN = 120;
export const MAX_SUMMARY_LEN = 240;
export const MAX_CATEGORY_LEN = 40;
export const MAX_VERSION_LEN = 40;
export const MAX_TAGS = 10;
export const MAX_TAG_LEN = 32;
export const MAX_SOURCE_REF_LEN = 240;

const MS_PER_HOUR = 3_600_000;
const TRUNCATION_NOTICE = '\n\n<!-- truncated to 64 KB offline cache limit -->';
const MAX_RAW_CONTENT_SCAN_CHARS = 512 * 1024;

export type RunbookSeverity = 'sev0' | 'sev1' | 'sev2' | 'sev3' | 'standard';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface RedactionResult {
  text: string;
  redactionCount: number;
}

export interface OfflineRunbookEntry {
  /** SOP 唯一标识 */
  id: string;
  /** SOP 标题（已脱敏） */
  title: string;
  /** 适用故障场景 / 简要摘要（已脱敏） */
  summary: string;
  /** Markdown 正文（已脱敏，且 UTF-8 长度 ≤ 64 KB） */
  content: string;
  /** SOP 版本号（如 v2.3.0 / r14） */
  version: string;
  /** 分类标签（如 k8s / database / network / gateway / general） */
  category: string;
  /** 应急优先级 */
  severity: RunbookSeverity;
  /** 检索标签 */
  tags: readonly string[];
  /** 是否用户钉选 */
  pinned: boolean;
  /** 最近同步时间戳（epoch ms） */
  syncedAt: number;
  /** 超过该小时数后标记为「建议联网刷新」（默认 72） */
  staleAfterHours: number;
  /** 脱敏定界后 content 的 SHA-256 十六进制摘要（64 位小写 hex） */
  contentSha256: string;
  /** content 的 UTF-8 字节大小 */
  contentBytes: number;
  /** 写入脱敏时清除的敏感凭据总数 */
  redactionCount: number;
  /** 正文是否因超过 64 KB 上限被安全截断 */
  truncated: boolean;
  /** 可选来源路径 / 引用标识（已脱敏） */
  sourceRef?: string;
}

export interface UpsertRunbookInput {
  id: string;
  title: string;
  content: string;
  summary?: string;
  version?: string;
  category?: string;
  severity?: RunbookSeverity;
  tags?: readonly string[];
  pinned?: boolean;
  syncedAt?: number;
  staleAfterHours?: number;
  sourceRef?: string;
}

export interface UpsertRunbookResult {
  entries: OfflineRunbookEntry[];
  saved: OfflineRunbookEntry | null;
  updated: boolean;
  evictedIds: readonly string[];
  redactionCount: number;
  truncated: boolean;
  error?: 'invalid-id' | 'empty-title' | 'empty-content';
}

export interface RemoveRunbookResult {
  entries: OfflineRunbookEntry[];
  removed: boolean;
}

export interface RunbookFreshness {
  stale: boolean;
  ageHours: number;
  staleAfterHours: number;
  overdueHours: number;
  recommendationZh: string;
  recommendationEn: string;
}

export interface ExtractedCodeBlock {
  id: string;
  index: number;
  language: string;
  code: string;
  stepIndex: number | null;
  stepTitle: string | null;
  runnable: boolean;
  lineCount: number;
}

export interface ExtractedRunbookStep {
  index: number;
  id: string;
  title: string;
  body: string;
  codeBlocks: readonly ExtractedCodeBlock[];
  caution: boolean;
}

export interface ExtractedRunbookStructure {
  steps: readonly ExtractedRunbookStep[];
  codeBlocks: readonly ExtractedCodeBlock[];
  totalCommands: number;
}

export type RunbookSearchMatchField =
  | 'title'
  | 'id'
  | 'tags'
  | 'category'
  | 'summary'
  | 'command'
  | 'content';

export interface RunbookSearchResult {
  entry: OfflineRunbookEntry;
  score: number;
  matchedFields: readonly RunbookSearchMatchField[];
  matchedTerms: readonly string[];
  excerpt: string;
}

export interface SearchOfflineRunbooksOptions {
  category?: string;
  severity?: RunbookSeverity;
  onlyStale?: boolean;
  onlyPinned?: boolean;
  now?: number;
  limit?: number;
}

export interface VaultSummaryStats {
  totalCount: number;
  maxEntries: number;
  pinnedCount: number;
  staleCount: number;
  totalContentBytes: number;
  totalRedactions: number;
}

const VALID_SEVERITIES = new Set<RunbookSeverity>([
  'sev0',
  'sev1',
  'sev2',
  'sev3',
  'standard',
]);

export const RUNBOOK_SEVERITY_LABELS: Readonly<
  Record<RunbookSeverity, { readonly zh: string; readonly en: string }>
> = {
  sev0: { zh: 'SEV0 灾难', en: 'SEV0' },
  sev1: { zh: 'SEV1 紧急', en: 'SEV1' },
  sev2: { zh: 'SEV2 重要', en: 'SEV2' },
  sev3: { zh: 'SEV3 一般', en: 'SEV3' },
  standard: { zh: '常规 SOP', en: 'Standard' },
};

// ── 1. UTF-8 字节计量与安全截断 ──────────────────────────────────────────────

/** 计算字符串的精确 UTF-8 字节长度（不依赖 Node Buffer，浏览器/Node 结果完全一致）。 */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function encodeUtf8Bytes(text: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    let code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i += 1;
      }
    }
    if (code <= 0x7f) {
      bytes.push(code);
    } else if (code <= 0x7ff) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code <= 0xffff) {
      bytes.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

function sliceByUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  let bytes = 0;
  let end = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    let stepChars = 1;
    let charBytes = 3;
    if (code <= 0x7f) {
      charBytes = 1;
    } else if (code <= 0x7ff) {
      charBytes = 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        charBytes = 4;
        stepChars = 2;
      }
    }
    if (bytes + charBytes > maxBytes) break;
    bytes += charBytes;
    end = i + stepChars;
    if (stepChars === 2) i += 1;
  }
  return text.slice(0, end);
}

function avoidSplittingRedactedMarker(fullText: string, cutIndex: number): number {
  const marker = REDACTED_PLACEHOLDER;
  const searchStart = Math.max(0, cutIndex - marker.length + 1);
  const markerStart = fullText.indexOf(marker, searchStart);
  if (markerStart >= 0 && markerStart < cutIndex && markerStart + marker.length > cutIndex) {
    return markerStart;
  }
  return cutIndex;
}

/**
 * 将正文按 UTF-8 字节上限安全截断（默认 64 KB），不拆断代理对与 `[REDACTED]` 标记，
 * 保证返回值 `utf8ByteLength(text) <= maxBytes`。
 */
export function truncateToUtf8Bytes(
  text: string,
  maxBytes = MAX_ENTRY_CONTENT_BYTES,
): { text: string; bytes: number; truncated: boolean } {
  const safeMax = Math.max(64, Math.floor(maxBytes));
  const currentBytes = utf8ByteLength(text);
  if (currentBytes <= safeMax) {
    return { text, bytes: currentBytes, truncated: false };
  }

  const noticeBytes = utf8ByteLength(TRUNCATION_NOTICE);
  const bodyBudget = Math.max(0, safeMax - noticeBytes);
  let clipped = sliceByUtf8Bytes(text, bodyBudget);
  const safeCut = avoidSplittingRedactedMarker(text, clipped.length);
  if (safeCut < clipped.length) {
    clipped = text.slice(0, safeCut);
  }
  const trimmedTail = clipped.replace(/[ \t]+$/g, '');
  const result = `${trimmedTail}${TRUNCATION_NOTICE}`;
  const finalText = utf8ByteLength(result) <= safeMax ? result : sliceByUtf8Bytes(text, safeMax);
  return {
    text: finalText,
    bytes: utf8ByteLength(finalText),
    truncated: true,
  };
}

// ── 2. 纯 JS FIPS 180-4 SHA-256（同步、零外部依赖） ───────────────────────────

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr32(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

/** 计算 UTF-8 文本的 FIPS 180-4 SHA-256 十六进制摘要（64 位小写 hex）。 */
export function computeSha256Hex(text: string): string {
  const input = encodeUtf8Bytes(text);
  const bitLen = input.length * 8;
  const paddedLen = Math.ceil((input.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(input);
  padded[input.length] = 0x80;

  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const s0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, '0'))
    .join('');
}

// ── 3. 本地凭据脱敏引擎（写入前强制清洗，永不落地明文机密） ────────────────────

const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

const URL_USERINFO_RE =
  /(\b(?:https?|postgres(?:ql)?|mysql|mariadb|redis(?:s)?|mongodb(?:\+srv)?|amqp(?:s)?|sftp|ftp|mssql|ldap(?:s)?):\/\/)([^\s:@/"'`<>]+:[^\s@/"'`<>]+)(@)/gi;

const BASIC_AUTH_RE = /(\bBasic[ \t]+)([A-Za-z0-9+/=]{8,})/gi;

const BEARER_TOKEN_RE = /(\bBearer[ \t]+)([A-Za-z0-9._~+/=-]{8,})/gi;

const JWT_TOKEN_RE =
  /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g;

const ACF_TOKEN_RE = /\bacf_[A-Za-z0-9_-]{6,}\b/g;

const SK_TOKEN_RE =
  /\bsk(?:-[A-Za-z0-9_-]{8,}|_(?:live|test)_[A-Za-z0-9_-]{8,})\b/g;

const VENDOR_TOKEN_RE =
  /\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,})\b/g;

const CLI_QUOTED_SECRET_FLAG_RE =
  /(--(?:password|passwd|pass|token|api[-_]?key|apikey|secret|auth[-_]?token|client[-_]?secret|access[-_]?token|private[-_]?key)(?:=|[ \t]+))(["'])((?:\\.|(?!\2)[^\n]){1,256})\2/gi;

const CLI_UNQUOTED_SECRET_FLAG_RE =
  /(--(?:password|passwd|pass|token|api[-_]?key|apikey|secret|auth[-_]?token|client[-_]?secret|access[-_]?token|private[-_]?key)(=|[ \t]+))([^\s"'`\\;|&)}\]\n]{3,256})/gi;

const URL_QUERY_SECRET_RE =
  /([?&](?:access_token|refresh_token|auth_token|api_key|apikey|token|password|passwd|secret|client_secret|x-amz-signature|sig)=)([^&#\s"'`<>]{3,256})/gi;

const SECRET_KEY_NAMES =
  '(?:x[_-]?api[_-]?key|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|id[_-]?token|session[_-]?token|csrf[_-]?token|bearer[_-]?token|executor[_-]?token|client[_-]?secret|signing[_-]?secret|jwt[_-]?secret|private[_-]?key|aws[_-]?secret[_-]?access[_-]?key|aws[_-]?session[_-]?token|github[_-]?token|npm[_-]?token|pgpassword|mysql[_-]?pwd|rediscli[_-]?auth|db[_-]?pass(?:word)?|redis[_-]?pass(?:word)?|mysql[_-]?pass(?:word)?|password|passwd|pwd|secret[_-]?key|secret|token)';

const QUOTED_KV_SECRET_RE = new RegExp(
  `(["']?\\b${SECRET_KEY_NAMES}\\b["']?\\s*(?:(?<![=!<>])=(?!=)|:)\\s*)(["'])((?:\\\\.|(?!\\2)[^\\n]){1,256})\\2`,
  'gi',
);

const UNQUOTED_KV_SECRET_RE = new RegExp(
  `(\\b${SECRET_KEY_NAMES}\\b\\s*)((?<![=!<>])=(?!=)|:)(\\s*)([^\\s"',;&)}\\]\\n\`]{3,256})`,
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
  'optional',
]);

function isPlaceholderLike(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed === REDACTED_PLACEHOLDER || trimmed.includes(REDACTED_PLACEHOLDER)) return true;
  if (/^\*+$/.test(trimmed) || /^\.{3,}$/.test(trimmed)) return true;
  if (/^<[^>\s]{1,48}>$/.test(trimmed)) return true;
  if (/^\$\{[A-Za-z0-9_.:-]{1,64}\}$/.test(trimmed)) return true;
  if (/^\$[A-Za-z_][A-Za-z0-9_]{1,63}$/.test(trimmed)) return true;
  if (/^\{\{\s*[A-Za-z0-9_.-]{1,64}\s*\}\}$/.test(trimmed)) return true;
  if (/^%[A-Za-z0-9_]{1,48}%$/.test(trimmed)) return true;
  return false;
}

/**
 * 纯本地敏感凭据脱敏：在写入离线保险箱前自动清洗明文凭据，
 * 同一凭据不重复计数，并保留合法模板占位符（`${VAR}` / `$VAR` / `<TOKEN>` / `{{var}}`）。
 */
export function redactRunbookSecrets(input: string): RedactionResult {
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
      const parts = creds.split(':');
      if (parts.length === 2 && isPlaceholderLike(parts[1])) return match;
      redactionCount += 1;
      return `${scheme}${REDACTED_PLACEHOLDER}${atSign}`;
    },
  );

  text = text.replace(
    BASIC_AUTH_RE,
    (match: string, prefix: string, creds: string) => {
      if (isPlaceholderLike(creds)) return match;
      redactionCount += 1;
      return `${prefix}${REDACTED_PLACEHOLDER}`;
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
    URL_QUERY_SECRET_RE,
    (match: string, prefix: string, value: string) => {
      if (isPlaceholderLike(value)) return match;
      if (NON_SECRET_LITERALS.has(value.trim().toLowerCase())) return match;
      redactionCount += 1;
      return `${prefix}${REDACTED_PLACEHOLDER}`;
    },
  );

  text = text.replace(
    CLI_QUOTED_SECRET_FLAG_RE,
    (match: string, prefix: string, quote: string, value: string) => {
      if (isPlaceholderLike(value)) return match;
      if (NON_SECRET_LITERALS.has(value.trim().toLowerCase())) return match;
      redactionCount += 1;
      return `${prefix}${quote}${REDACTED_PLACEHOLDER}${quote}`;
    },
  );

  text = text.replace(
    CLI_UNQUOTED_SECRET_FLAG_RE,
    (match: string, prefix: string, _sep: string, value: string) => {
      if (isPlaceholderLike(value)) return match;
      if (value.startsWith('-')) return match;
      if (NON_SECRET_LITERALS.has(value.trim().toLowerCase())) return match;
      redactionCount += 1;
      return `${prefix}${REDACTED_PLACEHOLDER}`;
    },
  );

  text = text.replace(
    QUOTED_KV_SECRET_RE,
    (match: string, prefix: string, quote: string, value: string) => {
      if (isPlaceholderLike(value)) return match;
      if (NON_SECRET_LITERALS.has(value.trim().toLowerCase())) return match;
      redactionCount += 1;
      return `${prefix}${quote}${REDACTED_PLACEHOLDER}${quote}`;
    },
  );

  text = text.replace(
    UNQUOTED_KV_SECRET_RE,
    (match: string, keyPart: string, sep: string, spaces: string, value: string) => {
      if (isPlaceholderLike(value)) return match;
      const lower = value.trim().toLowerCase();
      if (sep === ':' && COLON_PROSE_WORDS.has(lower)) return match;
      if (NON_SECRET_LITERALS.has(lower)) return match;
      // 跳过纯占位路径或已脱敏前缀
      if (value.startsWith('--')) return match;
      redactionCount += 1;
      return `${keyPart}${sep}${spaces}${REDACTED_PLACEHOLDER}`;
    },
  );

  return { text, redactionCount };
}

// ── 4. 字段清洗、规范化与完整性校验 ──────────────────────────────────────────

function clipSingleLine(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  const collapsed = value.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  return collapsed.length > maxLen ? collapsed.slice(0, maxLen) : collapsed;
}

function sanitizeId(value: unknown): string {
  if (typeof value !== 'string') return '';
  const cleaned = value
    .trim()
    .replace(/[^A-Za-z0-9._:-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleaned) return '';
  return cleaned.length > MAX_ID_LEN ? cleaned.slice(0, MAX_ID_LEN) : cleaned;
}

function clampStaleAfterHours(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_STALE_AFTER_HOURS;
  }
  const rounded = Math.round(value * 100) / 100;
  return Math.min(MAX_STALE_AFTER_HOURS, Math.max(MIN_STALE_AFTER_HOURS, rounded));
}

function sanitizeTimestamp(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return Math.max(0, Math.floor(Number.isFinite(fallback) ? fallback : 0));
}

function sanitizeSeverity(value: unknown): RunbookSeverity {
  if (typeof value === 'string' && VALID_SEVERITIES.has(value as RunbookSeverity)) {
    return value as RunbookSeverity;
  }
  return 'standard';
}

function deriveSummaryFromContent(content: string): string {
  const lines = content.split('\n');
  let inFence = false;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^(?:```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !trimmed) continue;
    if (/^#{1,6}\s+/.test(trimmed)) continue;
    if (/^<!--[\s\S]*-->$/.test(trimmed)) continue;
    const plain = trimmed
      .replace(/^[-*+]\s+/, '')
      .replace(/^\d+[.)]\s+/, '')
      .replace(/`([^`]+)`/g, '$1');
    if (plain.length >= 4) {
      return clipSingleLine(plain, MAX_SUMMARY_LEN);
    }
  }
  return '';
}

function sortVaultEntries(entries: readonly OfflineRunbookEntry[]): OfflineRunbookEntry[] {
  return [...entries].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.syncedAt !== b.syncedAt) return b.syncedAt - a.syncedAt;
    return a.id.localeCompare(b.id);
  });
}

function pickEvictionVictimIndex(
  entries: readonly OfflineRunbookEntry[],
  protectedId: string,
): number {
  // 优先淘汰未钉选且 syncedAt 最老的条目；若全部已钉选，则淘汰除新写入项外 syncedAt 最老的条目
  let victimIdx = -1;
  let victimPinned = true;
  let victimSyncedAt = Number.POSITIVE_INFINITY;

  for (let i = 0; i < entries.length; i += 1) {
    const item = entries[i];
    if (item.id === protectedId) continue;

    if (victimIdx === -1) {
      victimIdx = i;
      victimPinned = item.pinned;
      victimSyncedAt = item.syncedAt;
      continue;
    }

    if (victimPinned && !item.pinned) {
      victimIdx = i;
      victimPinned = false;
      victimSyncedAt = item.syncedAt;
      continue;
    }

    if (victimPinned === item.pinned && item.syncedAt < victimSyncedAt) {
      victimIdx = i;
      victimSyncedAt = item.syncedAt;
    }
  }

  return victimIdx;
}

function buildSanitizedEntry(
  input: UpsertRunbookInput,
  fallbackNow: number,
  priorRedactionCount = 0,
  priorTruncated = false,
): { entry: OfflineRunbookEntry | null; error?: 'invalid-id' | 'empty-title' | 'empty-content' } {
  const id = sanitizeId(input.id);
  if (!id) return { entry: null, error: 'invalid-id' };

  const rawTitle = typeof input.title === 'string' ? input.title : '';
  const redactedTitle = redactRunbookSecrets(rawTitle);
  const title = clipSingleLine(redactedTitle.text, MAX_TITLE_LEN);
  if (!title) return { entry: null, error: 'empty-title' };

  const rawContent =
    typeof input.content === 'string'
      ? input.content.replace(/\r\n?/g, '\n').trim()
      : '';
  if (!rawContent) return { entry: null, error: 'empty-content' };

  const boundedScan =
    rawContent.length > MAX_RAW_CONTENT_SCAN_CHARS
      ? rawContent.slice(0, MAX_RAW_CONTENT_SCAN_CHARS)
      : rawContent;
  const scanClipped = rawContent.length > MAX_RAW_CONTENT_SCAN_CHARS;

  const redactedContent = redactRunbookSecrets(boundedScan);
  const bounded = truncateToUtf8Bytes(redactedContent.text, MAX_ENTRY_CONTENT_BYTES);

  const rawSummary = typeof input.summary === 'string' ? input.summary : '';
  const redactedSummary = redactRunbookSecrets(rawSummary);
  const summary =
    clipSingleLine(redactedSummary.text, MAX_SUMMARY_LEN) ||
    deriveSummaryFromContent(bounded.text) ||
    title;

  let tagsRedactions = 0;
  const tags: string[] = [];
  if (Array.isArray(input.tags)) {
    const seenTags = new Set<string>();
    for (const rawTag of input.tags) {
      if (typeof rawTag !== 'string') continue;
      const redTag = redactRunbookSecrets(rawTag);
      tagsRedactions += redTag.redactionCount;
      const cleanTag = clipSingleLine(redTag.text, MAX_TAG_LEN);
      if (!cleanTag) continue;
      const key = cleanTag.toLowerCase();
      if (seenTags.has(key)) continue;
      seenTags.add(key);
      tags.push(cleanTag);
      if (tags.length >= MAX_TAGS) break;
    }
  }

  let sourceRef: string | undefined;
  let sourceRefRedactions = 0;
  if (typeof input.sourceRef === 'string' && input.sourceRef.trim()) {
    const redRef = redactRunbookSecrets(input.sourceRef);
    sourceRefRedactions = redRef.redactionCount;
    const cleanRef = clipSingleLine(redRef.text, MAX_SOURCE_REF_LEN);
    if (cleanRef) sourceRef = cleanRef;
  }

  const version = clipSingleLine(input.version, MAX_VERSION_LEN) || 'v1';
  const category = clipSingleLine(input.category, MAX_CATEGORY_LEN) || 'general';
  const severity = sanitizeSeverity(input.severity);
  const pinned = typeof input.pinned === 'boolean' ? input.pinned : true;
  const syncedAt = sanitizeTimestamp(input.syncedAt, fallbackNow);
  const staleAfterHours = clampStaleAfterHours(input.staleAfterHours);
  const contentSha256 = computeSha256Hex(bounded.text);

  const freshRedactions =
    redactedTitle.redactionCount +
    redactedContent.redactionCount +
    redactedSummary.redactionCount +
    tagsRedactions +
    sourceRefRedactions;

  const entry: OfflineRunbookEntry = {
    id,
    title,
    summary,
    content: bounded.text,
    version,
    category,
    severity,
    tags,
    pinned,
    syncedAt,
    staleAfterHours,
    contentSha256,
    contentBytes: bounded.bytes,
    redactionCount: freshRedactions > 0 ? freshRedactions : Math.max(0, Math.floor(priorRedactionCount)),
    truncated: bounded.truncated || scanClipped || priorTruncated,
    ...(sourceRef ? { sourceRef } : {}),
  };

  return { entry };
}

function sanitizeStoredEntry(raw: unknown): OfflineRunbookEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Partial<Record<keyof OfflineRunbookEntry, unknown>>;
  const priorRedaction =
    typeof src.redactionCount === 'number' && Number.isFinite(src.redactionCount)
      ? Math.max(0, Math.floor(src.redactionCount))
      : 0;
  const priorTruncated = src.truncated === true;

  const built = buildSanitizedEntry(
    {
      id: typeof src.id === 'string' ? src.id : '',
      title: typeof src.title === 'string' ? src.title : '',
      content: typeof src.content === 'string' ? src.content : '',
      summary: typeof src.summary === 'string' ? src.summary : undefined,
      version: typeof src.version === 'string' ? src.version : undefined,
      category: typeof src.category === 'string' ? src.category : undefined,
      severity: sanitizeSeverity(src.severity),
      tags: Array.isArray(src.tags)
        ? src.tags.filter((t): t is string => typeof t === 'string')
        : undefined,
      pinned: typeof src.pinned === 'boolean' ? src.pinned : true,
      syncedAt: typeof src.syncedAt === 'number' ? src.syncedAt : 0,
      staleAfterHours:
        typeof src.staleAfterHours === 'number' ? src.staleAfterHours : DEFAULT_STALE_AFTER_HOURS,
      sourceRef: typeof src.sourceRef === 'string' ? src.sourceRef : undefined,
    },
    0,
    priorRedaction,
    priorTruncated,
  );
  return built.entry;
}

/** 校验条目的正文 SHA-256 指纹是否与存储内容完全一致。 */
export function verifyRunbookIntegrity(entry: OfflineRunbookEntry): boolean {
  if (!entry || typeof entry.content !== 'string' || typeof entry.contentSha256 !== 'string') {
    return false;
  }
  return computeSha256Hex(entry.content) === entry.contentSha256;
}

/** 清洗并定界保险箱条目数组：去重、二次纵深脱敏、强制 ≤ 50 条与 ≤ 64 KB。 */
export function sanitizeVaultEntries(raw: unknown): OfflineRunbookEntry[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, OfflineRunbookEntry>();
  for (const item of raw) {
    const clean = sanitizeStoredEntry(item);
    if (!clean) continue;
    const prev = byId.get(clean.id);
    if (!prev || clean.syncedAt >= prev.syncedAt) {
      byId.set(clean.id, clean);
    }
  }
  const list = sortVaultEntries(Array.from(byId.values()));
  while (list.length > MAX_VAULT_ENTRIES) {
    const victimIdx = pickEvictionVictimIndex(list, '');
    if (victimIdx < 0) break;
    list.splice(victimIdx, 1);
  }
  return sortVaultEntries(list);
}

/** 容错解析本地存储 JSON：损坏 JSON / 非数组 / 脏字段均安全降级。 */
export function parseVaultEntriesJson(raw: string | null | undefined): OfflineRunbookEntry[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return sanitizeVaultEntries(parsed);
  } catch {
    return [];
  }
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadOfflineRunbooks(storage?: StorageLike | null): OfflineRunbookEntry[] {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return [];
  try {
    return parseVaultEntriesJson(target.getItem(OFFLINE_RUNBOOK_VAULT_STORAGE_KEY));
  } catch {
    return [];
  }
}

export function saveOfflineRunbooks(
  entries: readonly OfflineRunbookEntry[],
  storage?: StorageLike | null,
): OfflineRunbookEntry[] {
  const sanitized = sanitizeVaultEntries(entries);
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return sanitized;
  try {
    target.setItem(OFFLINE_RUNBOOK_VAULT_STORAGE_KEY, JSON.stringify(sanitized));
  } catch {
    // 忽略受限环境或配额溢出异常，保持内存状态与界面可用
  }
  return sanitized;
}

/**
 * 写入或更新一条离线 SOP：
 *   - 自动本地脱敏凭据；
 *   - 单份正文严格 ≤ 64 KB UTF-8；
 *   - 自动记录 `syncedAt`、`contentSha256`、`staleAfterHours`；
 *   - 超过 50 份时按「优先淘汰未钉选最旧 → 全部钉选时淘汰最旧」淘汰并回执 `evictedIds`。
 */
export function upsertOfflineRunbook(
  existing: readonly OfflineRunbookEntry[] | unknown,
  input: UpsertRunbookInput,
  now = Date.now(),
): UpsertRunbookResult {
  const current = sanitizeVaultEntries(existing);
  const existingItem = current.find((item) => item.id === sanitizeId(input?.id));

  const mergedInput: UpsertRunbookInput = {
    ...input,
    pinned:
      typeof input?.pinned === 'boolean'
        ? input.pinned
        : existingItem
          ? existingItem.pinned
          : true,
    staleAfterHours:
      typeof input?.staleAfterHours === 'number'
        ? input.staleAfterHours
        : existingItem
          ? existingItem.staleAfterHours
          : DEFAULT_STALE_AFTER_HOURS,
  };

  const built = buildSanitizedEntry(mergedInput, now);
  if (!built.entry) {
    return {
      entries: current,
      saved: null,
      updated: false,
      evictedIds: [],
      redactionCount: 0,
      truncated: false,
      error: built.error,
    };
  }

  const saved = built.entry;
  const updated = Boolean(existingItem);
  const next = updated
    ? current.map((item) => (item.id === saved.id ? saved : item))
    : [saved, ...current];

  const evictedIds: string[] = [];
  while (next.length > MAX_VAULT_ENTRIES) {
    const victimIdx = pickEvictionVictimIndex(next, saved.id);
    if (victimIdx < 0) break;
    const [victim] = next.splice(victimIdx, 1);
    if (victim) evictedIds.push(victim.id);
  }

  return {
    entries: sortVaultEntries(next),
    saved,
    updated,
    evictedIds,
    redactionCount: saved.redactionCount,
    truncated: saved.truncated,
  };
}

export function upsertOfflineRunbookInStorage(
  input: UpsertRunbookInput,
  storage?: StorageLike | null,
  now = Date.now(),
): UpsertRunbookResult {
  const current = loadOfflineRunbooks(storage);
  const result = upsertOfflineRunbook(current, input, now);
  if (result.saved) {
    saveOfflineRunbooks(result.entries, storage);
  }
  return result;
}

export function removeOfflineRunbook(
  existing: readonly OfflineRunbookEntry[] | unknown,
  id: string,
): RemoveRunbookResult {
  const current = sanitizeVaultEntries(existing);
  const normalizedId = sanitizeId(id);
  if (!normalizedId) return { entries: current, removed: false };
  const next = current.filter((item) => item.id !== normalizedId);
  return {
    entries: next,
    removed: next.length < current.length,
  };
}

export function removeOfflineRunbookFromStorage(
  id: string,
  storage?: StorageLike | null,
): RemoveRunbookResult {
  const current = loadOfflineRunbooks(storage);
  const result = removeOfflineRunbook(current, id);
  if (result.removed) {
    saveOfflineRunbooks(result.entries, storage);
  }
  return result;
}

// ── 5. 过旧检测（默认超 72h 自动标「建议联网刷新」）与汇总统计 ───────────────

export function evaluateRunbookFreshness(
  entry: Pick<OfflineRunbookEntry, 'syncedAt' | 'staleAfterHours'>,
  now = Date.now(),
): RunbookFreshness {
  const safeNow = sanitizeTimestamp(now, Date.now());
  const safeSyncedAt = sanitizeTimestamp(entry.syncedAt, 0);
  const staleAfterHours = clampStaleAfterHours(entry.staleAfterHours);
  const ageMs = Math.max(0, safeNow - safeSyncedAt);
  const ageHours = ageMs / MS_PER_HOUR;
  const stale = ageMs > staleAfterHours * MS_PER_HOUR;
  const overdueHours = stale ? ageHours - staleAfterHours : 0;

  return {
    stale,
    ageHours,
    staleAfterHours,
    overdueHours,
    recommendationZh: stale ? '建议联网刷新' : '缓存较新',
    recommendationEn: stale ? 'Refresh online recommended' : 'Fresh cache',
  };
}

export function isRunbookStale(
  entry: Pick<OfflineRunbookEntry, 'syncedAt' | 'staleAfterHours'>,
  now = Date.now(),
): boolean {
  return evaluateRunbookFreshness(entry, now).stale;
}

export function summarizeVault(
  entries: readonly OfflineRunbookEntry[],
  now = Date.now(),
): VaultSummaryStats {
  let pinnedCount = 0;
  let staleCount = 0;
  let totalContentBytes = 0;
  let totalRedactions = 0;

  for (const entry of entries) {
    if (entry.pinned) pinnedCount += 1;
    if (isRunbookStale(entry, now)) staleCount += 1;
    totalContentBytes += entry.contentBytes;
    totalRedactions += entry.redactionCount;
  }

  return {
    totalCount: entries.length,
    maxEntries: MAX_VAULT_ENTRIES,
    pinnedCount,
    staleCount,
    totalContentBytes,
    totalRedactions,
  };
}

// ── 6. Markdown 步骤与代码块提取器（一键提取可复制应急命令） ──────────────────

const RUNNABLE_LANGUAGES = new Set([
  'bash',
  'sh',
  'shell',
  'zsh',
  'console',
  'terminal',
  'shellsession',
  'cmd',
  'bat',
  'powershell',
  'ps1',
  'sql',
  'kubectl',
]);

const RUNNABLE_COMMAND_PREFIX_RE =
  /^(?:\$\s+)?(?:sudo\s+)?(?:kubectl|helm|docker|nerdctl|crictl|systemctl|journalctl|service|curl|wget|psql|pg_ctl|pg_isready|mysql|mysqldump|redis-cli|nginx|haproxy|envoy|git|ssh|scp|rsync|lsof|ss|netstat|dig|nslookup|nc|telnet|ping|traceroute|mtr|kill|pkill|top|ps|df|du|free|tail|grep|awk|sed|cat|export|acf)\b/m;

const CAUTION_PATTERN_RE =
  /(?:\brm\s+-[a-z]*r[a-z]*f|\bdrop\s+(?:table|database|schema|index)\b|\btruncate\s+table\b|\bdelete\s+from\b|\bkubectl\s+(?:delete|drain|cordon|rollout\s+undo)\b|\bkill\s+-9\b|\b(?:reboot|shutdown|poweroff|failover|switchover|flushall|flushdb)\b|主从切换|强杀|回滚|摘流|清空缓存|停服|强制重启)/i;

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*$/;
const NUMBERED_STEP_RE = /^(\d+)[.)、]\s+(.+)$/;
const FENCE_OPEN_RE = /^\s*(`{3,}|~{3,})\s*([A-Za-z0-9_+.-]*)\s*$/;

interface MutableStep {
  title: string;
  bodyLines: string[];
  codeBlocks: ExtractedCodeBlock[];
}

function normalizeStepTitle(raw: string): string {
  return raw
    .replace(/^(?:步骤\s*[0-9一二三四五六七八九十]+[：:.\s]*|step\s*\d+[：:.\s-]*|\d+[.)、]\s*)/i, '')
    .trim() || raw.trim();
}

function isCodeBlockRunnable(language: string, code: string): boolean {
  if (RUNNABLE_LANGUAGES.has(language)) return true;
  if (language === 'text' || language === 'plain' || language === '') {
    return RUNNABLE_COMMAND_PREFIX_RE.test(code);
  }
  return false;
}

function isStepCaution(title: string, body: string, blocks: readonly ExtractedCodeBlock[]): boolean {
  if (CAUTION_PATTERN_RE.test(title) || CAUTION_PATTERN_RE.test(body)) return true;
  return blocks.some((b) => CAUTION_PATTERN_RE.test(b.code));
}

function hasMarkdownStepHeadings(lines: readonly string[]): boolean {
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let headingCount = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!inFence) {
      const open = line.match(FENCE_OPEN_RE);
      if (open) {
        inFence = true;
        fenceChar = open[1][0];
        fenceLen = open[1].length;
        continue;
      }
      const m = trimmed.match(HEADING_RE);
      if (m && m[1].length >= 2) {
        headingCount += 1;
        if (headingCount >= 1) return true;
      }
    } else if (trimmed.startsWith(fenceChar.repeat(fenceLen)) && trimmed.replace(new RegExp(`^${fenceChar}+`), '').trim() === '') {
      inFence = false;
    }
  }
  return false;
}

/**
 * 从 Markdown SOP 正文提取结构化步骤与可复制代码块：
 *   - 正确追踪 ```` ``` ```` 与 `~~~` 围栏状态，绝不把 bash `# 注释` 误判为标题；
 *   - 优先按 `##`/`###` 标题切分步骤，无二级标题时自动识别顶层编号步骤（`1. ...` / `2. ...`）；
 *   - 自动标注代码块语言、`runnable`（可复制执行命令）与步骤 `caution`（高危操作提示）。
 */
export function extractRunbookStructure(content: string): ExtractedRunbookStructure {
  if (typeof content !== 'string' || !content.trim()) {
    return { steps: [], codeBlocks: [], totalCommands: 0 };
  }

  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const useHeadingMode = hasMarkdownStepHeadings(lines);

  const mutableSteps: MutableStep[] = [];
  const allBlocks: ExtractedCodeBlock[] = [];

  let currentStep: MutableStep | null = null;
  let docTitleFallback: string | null = null;

  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let fenceLang = 'text';
  let fenceLines: string[] = [];

  const ensureStep = (fallbackTitle: string): MutableStep => {
    if (!currentStep) {
      currentStep = {
        title: fallbackTitle,
        bodyLines: [],
        codeBlocks: [],
      };
      mutableSteps.push(currentStep);
    }
    return currentStep;
  };

  const flushFence = (): void => {
    const code = fenceLines.join('\n').replace(/^\n+|\n+$/g, '');
    if (code.length > 0) {
      const targetStep = currentStep;
      const stepIndex = targetStep ? mutableSteps.indexOf(targetStep) + 1 : null;
      const stepTitle = targetStep ? targetStep.title : docTitleFallback;
      const index = allBlocks.length + 1;
      const language = fenceLang || 'text';
      const block: ExtractedCodeBlock = {
        id: `cmd-${index}`,
        index,
        language,
        code,
        stepIndex,
        stepTitle,
        runnable: isCodeBlockRunnable(language, code),
        lineCount: code.split('\n').length,
      };
      allBlocks.push(block);
      if (targetStep) {
        targetStep.codeBlocks.push(block);
      } else {
        const created = ensureStep(docTitleFallback || '应急命令');
        const createdIndex = mutableSteps.indexOf(created) + 1;
        const attached: ExtractedCodeBlock = {
          ...block,
          stepIndex: createdIndex,
          stepTitle: created.title,
        };
        allBlocks[allBlocks.length - 1] = attached;
        created.codeBlocks.push(attached);
      }
    }
    inFence = false;
    fenceChar = '';
    fenceLen = 0;
    fenceLang = 'text';
    fenceLines = [];
  };

  for (const line of lines) {
    if (inFence) {
      const trimmed = line.trim();
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(trimmed)) {
        flushFence();
      } else {
        fenceLines.push(line);
      }
      continue;
    }

    const fenceOpen = line.match(FENCE_OPEN_RE);
    if (fenceOpen) {
      inFence = true;
      fenceChar = fenceOpen[1][0];
      fenceLen = fenceOpen[1].length;
      fenceLang = (fenceOpen[2] || 'text').toLowerCase();
      fenceLines = [];
      continue;
    }

    const trimmed = line.trim();
    if (/^<!--[\s\S]*-->$/.test(trimmed)) continue;

    const headingMatch = trimmed.match(HEADING_RE);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const headingText = headingMatch[2].trim();
      if (level === 1 && useHeadingMode) {
        if (!docTitleFallback) docTitleFallback = headingText;
        continue;
      }
      if (useHeadingMode || level >= 1) {
        currentStep = {
          title: normalizeStepTitle(headingText),
          bodyLines: [],
          codeBlocks: [],
        };
        mutableSteps.push(currentStep);
        continue;
      }
    }

    if (!useHeadingMode && !line.startsWith(' ') && !line.startsWith('\t')) {
      const numMatch = trimmed.match(NUMBERED_STEP_RE);
      if (numMatch) {
        currentStep = {
          title: normalizeStepTitle(numMatch[2]),
          bodyLines: [],
          codeBlocks: [],
        };
        mutableSteps.push(currentStep);
        continue;
      }
    }

    if (trimmed.length > 0) {
      const step = ensureStep(docTitleFallback || '处置说明');
      step.bodyLines.push(trimmed);
    } else if (currentStep && currentStep.bodyLines.length > 0) {
      const lastLine = currentStep.bodyLines[currentStep.bodyLines.length - 1];
      if (lastLine !== '') currentStep.bodyLines.push('');
    }
  }

  // 未闭合的代码块也做兜底提取，避免截断 SOP 丢失应急命令
  if (inFence) {
    flushFence();
  }

  const steps: ExtractedRunbookStep[] = [];
  for (let i = 0; i < mutableSteps.length; i += 1) {
    const rawStep = mutableSteps[i];
    const body = rawStep.bodyLines.join('\n').trim();
    if (!body && rawStep.codeBlocks.length === 0 && !rawStep.title) continue;
    const stepIndex = steps.length + 1;
    const normalizedBlocks = rawStep.codeBlocks.map((blk) => ({
      ...blk,
      stepIndex,
      stepTitle: rawStep.title,
    }));
    steps.push({
      index: stepIndex,
      id: `step-${stepIndex}`,
      title: rawStep.title,
      body,
      codeBlocks: normalizedBlocks,
      caution: isStepCaution(rawStep.title, body, normalizedBlocks),
    });
  }

  const finalBlocks: ExtractedCodeBlock[] = [];
  for (const step of steps) {
    for (const blk of step.codeBlocks) {
      finalBlocks.push(blk);
    }
  }

  return {
    steps,
    codeBlocks: finalBlocks,
    totalCommands: finalBlocks.filter((b) => b.runnable).length,
  };
}

export function extractRunbookSteps(content: string): readonly ExtractedRunbookStep[] {
  return extractRunbookStructure(content).steps;
}

export function extractRunbookCodeBlocks(content: string): readonly ExtractedCodeBlock[] {
  return extractRunbookStructure(content).codeBlocks;
}

// ── 7. 纯本地毫秒级全文检索 ──────────────────────────────────────────────────

function tokenizeSearchQuery(query: string): string[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];
  const rawTokens = normalized.split(/[\s,，;；|/]+/).filter(Boolean);
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const token of rawTokens) {
    if (seen.has(token)) continue;
    seen.add(token);
    tokens.push(token);
    if (tokens.length >= 12) break;
  }
  return tokens;
}

function countOccurrencesCapped(haystackLower: string, needleLower: string, cap: number): number {
  if (!needleLower) return 0;
  let count = 0;
  let pos = 0;
  while (count < cap) {
    const idx = haystackLower.indexOf(needleLower, pos);
    if (idx < 0) break;
    count += 1;
    pos = idx + needleLower.length;
  }
  return count;
}

function extractCommandTextLower(content: string): string {
  const lines = content.split('\n');
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  const parts: string[] = [];

  for (const line of lines) {
    if (!inFence) {
      const open = line.match(FENCE_OPEN_RE);
      if (open) {
        inFence = true;
        fenceChar = open[1][0];
        fenceLen = open[1].length;
      }
    } else {
      const trimmed = line.trim();
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(trimmed)) {
        inFence = false;
      } else if (trimmed) {
        parts.push(trimmed.toLowerCase());
      }
    }
  }
  return parts.join('\n');
}

function buildSearchExcerpt(entry: OfflineRunbookEntry, terms: readonly string[]): string {
  if (terms.length === 0) {
    return clipSingleLine(entry.summary || entry.content, 140);
  }
  const source = `${entry.summary}\n${entry.content}`;
  const lower = source.toLowerCase();

  let bestIdx = -1;
  let bestLen = 0;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx >= 0 && (bestIdx < 0 || idx < bestIdx)) {
      bestIdx = idx;
      bestLen = term.length;
    }
  }

  if (bestIdx < 0) {
    return clipSingleLine(entry.summary || entry.content, 140);
  }

  const start = Math.max(0, bestIdx - 44);
  const end = Math.min(source.length, bestIdx + bestLen + 96);
  const snippet = source.slice(start, end).replace(/\s+/g, ' ').trim();
  const prefix = start > 0 ? '…' : '';
  const suffix = end < source.length ? '…' : '';
  return `${prefix}${snippet}${suffix}`;
}

/**
 * 纯本地毫秒级全文检索：
 *   - 支持中英文关键词与多词组合 AND 匹配；
 *   - 按标题 > ID > 标签 > 分类 > 摘要 > 代码块命令 > 正文加权排序；
 *   - 附加精确命中字段与上下文摘要片段。
 */
export function searchOfflineRunbooks(
  entries: readonly OfflineRunbookEntry[],
  query: string,
  options: SearchOfflineRunbooksOptions = {},
): RunbookSearchResult[] {
  const {
    category,
    severity,
    onlyStale = false,
    onlyPinned = false,
    now = Date.now(),
    limit,
  } = options;

  const categoryFilter = category ? category.trim().toLowerCase() : '';
  const filtered: OfflineRunbookEntry[] = [];

  for (const entry of entries) {
    if (categoryFilter && entry.category.toLowerCase() !== categoryFilter) continue;
    if (severity && entry.severity !== severity) continue;
    if (onlyPinned && !entry.pinned) continue;
    if (onlyStale && !isRunbookStale(entry, now)) continue;
    filtered.push(entry);
  }

  const phrase = typeof query === 'string' ? query.trim().toLowerCase() : '';
  const terms = tokenizeSearchQuery(phrase);

  if (terms.length === 0) {
    const ordered = sortVaultEntries(filtered);
    const sliced = typeof limit === 'number' && limit > 0 ? ordered.slice(0, limit) : ordered;
    return sliced.map((entry) => ({
      entry,
      score: 0,
      matchedFields: [],
      matchedTerms: [],
      excerpt: buildSearchExcerpt(entry, []),
    }));
  }

  const hits: RunbookSearchResult[] = [];

  for (const entry of filtered) {
    const titleLower = entry.title.toLowerCase();
    const idLower = entry.id.toLowerCase();
    const categoryLower = entry.category.toLowerCase();
    const tagsLower = entry.tags.map((t) => t.toLowerCase());
    const summaryLower = entry.summary.toLowerCase();
    const contentLower = entry.content.toLowerCase();
    const commandLower = contentLower.includes('```') || contentLower.includes('~~~')
      ? extractCommandTextLower(entry.content)
      : '';

    let score = 0;
    let allTermsMatched = true;
    const fieldSet = new Set<RunbookSearchMatchField>();
    const matchedTerms: string[] = [];

    for (const term of terms) {
      let termScore = 0;

      if (titleLower.includes(term)) {
        termScore += titleLower.startsWith(term) ? 38 : 30;
        fieldSet.add('title');
      }
      if (idLower.includes(term)) {
        termScore += 24;
        fieldSet.add('id');
      }
      if (tagsLower.some((t) => t.includes(term))) {
        termScore += 22;
        fieldSet.add('tags');
      }
      if (categoryLower.includes(term)) {
        termScore += 16;
        fieldSet.add('category');
      }
      if (summaryLower.includes(term)) {
        termScore += 14;
        fieldSet.add('summary');
      }
      if (commandLower && commandLower.includes(term)) {
        termScore += 12;
        fieldSet.add('command');
      }
      const contentHits = countOccurrencesCapped(contentLower, term, 5);
      if (contentHits > 0) {
        termScore += 8 + Math.min(4, contentHits - 1) * 1.5;
        fieldSet.add('content');
      }

      if (termScore === 0) {
        allTermsMatched = false;
        break;
      }
      matchedTerms.push(term);
      score += termScore;
    }

    if (!allTermsMatched) continue;

    // 完整短语命中加权（多词查询效果显著）
    if (terms.length > 1) {
      if (titleLower.includes(phrase)) score += 45;
      else if (summaryLower.includes(phrase)) score += 20;
      else if (commandLower && commandLower.includes(phrase)) score += 18;
      else if (contentLower.includes(phrase)) score += 12;
    }

    if (entry.pinned) score += 2;

    hits.push({
      entry,
      score,
      matchedFields: Array.from(fieldSet),
      matchedTerms,
      excerpt: buildSearchExcerpt(entry, matchedTerms),
    });
  }

  hits.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.entry.pinned !== b.entry.pinned) return a.entry.pinned ? -1 : 1;
    if (b.entry.syncedAt !== a.entry.syncedAt) return b.entry.syncedAt - a.entry.syncedAt;
    return a.entry.id.localeCompare(b.entry.id);
  });

  return typeof limit === 'number' && limit > 0 ? hits.slice(0, limit) : hits;
}
