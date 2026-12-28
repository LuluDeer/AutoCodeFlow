/**
 * W44-6（r78 G1）：文本类会话附件的凭据/密钥模式脱敏器。
 *
 * 业务人员把日志、配置文件、CSV/JSON 报表粘贴进数字员工对话时，常无意夹带
 * API Key、Bearer Token、PEM 私钥块或数据库连接串口令。入库落盘与跨轮
 * `read_attachment` 回读前先做一次模式脱敏，同时尽量保留原始键名与行结构，
 * 避免破坏 CSV/JSON/日志的可读性。
 */

import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";

export interface AttachmentRedactionResult {
  /** 脱敏后的文本内容。 */
  text: string;
  /** 是否至少命中了一条脱敏规则。 */
  redacted: boolean;
  /** 命中的规则名称（去重、升序），记录进 metadata 便于审计与前端提示。 */
  matchedRules: string[];
}

interface RedactionRule {
  readonly name: string;
  readonly pattern: RegExp;
  readonly replace: string | ((match: string, ...args: string[]) => string);
}

const ALREADY_REDACTED_RE = /^\[REDACTED(?:_[A-Z0-9_]+)?\]$/i;

/**
 * 候选 PEM 护甲块与候选 AWS 密钥词元（**不是规则本身**）：是否真为私钥 /
 * 已知前缀密钥一律由共享实现 `sanitizeSecrets` 裁决，本文件不保留第二份规则字面量。
 */
const PEM_BLOCK_CANDIDATE_RE =
  /-----BEGIN [^-]*-----[\s\S]*?-----END [^-]*-----/g;
const AWS_KEY_CANDIDATE_RE = /\b[A-Z0-9]{18}\b/g;

function applyCanonicalSecretRules(
  input: string,
  matched: Set<string>,
): string {
  const pemRedacted = input.replace(PEM_BLOCK_CANDIDATE_RE, (block) => {
    if (sanitizeSecrets(block) !== "[REDACTED_PEM]") return block;
    matched.add("pem_private_key");
    return "[REDACTED_PRIVATE_KEY]";
  });
  return pemRedacted.replace(AWS_KEY_CANDIDATE_RE, (token) => {
    if (sanitizeSecrets(token) !== "[REDACTED]") return token;
    matched.add("aws_access_key");
    return "[REDACTED_AWS_KEY]";
  });
}

const REDACTION_RULES: readonly RedactionRule[] = [
  {
    name: "authorization_header",
    pattern:
      /((?:proxy-)?authorization\s*[:=]\s*["']?)(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
    replace: "$1$2 [REDACTED]",
  },
  {
    name: "bearer_token",
    pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/g,
    replace: "Bearer [REDACTED]",
  },
  {
    name: "anthropic_api_key",
    pattern: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g,
    replace: "[REDACTED_API_KEY]",
  },
  {
    name: "openai_api_key",
    pattern: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
    replace: "[REDACTED_API_KEY]",
  },
  {
    name: "github_token",
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g,
    replace: "[REDACTED_TOKEN]",
  },
  {
    name: "slack_token",
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    replace: "[REDACTED_TOKEN]",
  },
  {
    name: "platform_api_key",
    pattern: /\bacf_[A-Za-z0-9_-]{16,}\b/g,
    replace: "[REDACTED_API_KEY]",
  },
  {
    name: "url_credentials",
    pattern:
      /(\b(?:postgres(?:ql)?|mysql|mariadb|redis|rediss|mongodb(?:\+srv)?|amqps?|https?):\/\/)([^:@/\s]{1,128}):([^@/\s]{1,256})@/gi,
    replace: "$1$2:[REDACTED]@",
  },
  {
    name: "kv_secret_assignment",
    pattern:
      /((?:["']?(?<![A-Za-z0-9_.-])[A-Za-z0-9_.-]{0,64}(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret[_-]?key|client[_-]?secret|private[_-]?key|auth[_-]?token|db[_-]?pass(?:word)?|password|passwd)["']?)\s*[:=]\s*)(["']?)([^\s"',;}{]{8,})(\2)/gi,
    replace: (
      full: string,
      prefix: string,
      quote: string,
      value: string,
      closingQuote: string,
    ): string => {
      if (ALREADY_REDACTED_RE.test(value)) return full;
      return `${prefix}${quote}[REDACTED]${closingQuote}`;
    },
  },
];

/**
 * 对文本附件内容执行凭据模式脱敏。
 * 保持幂等：对已脱敏文本再次执行不会重复误判 `redacted=true`。
 */
export function redactAttachmentText(input: string): AttachmentRedactionResult {
  if (!input) {
    return { text: "", redacted: false, matchedRules: [] };
  }

  let current = input;
  const matched = new Set<string>();
  current = applyCanonicalSecretRules(current, matched);

  for (const rule of REDACTION_RULES) {
    const next =
      typeof rule.replace === "string"
        ? current.replace(rule.pattern, rule.replace)
        : current.replace(rule.pattern, rule.replace);
    if (next !== current) {
      matched.add(rule.name);
      current = next;
    }
  }

  const matchedRules = [...matched].sort();
  return {
    text: current,
    redacted: matchedRules.length > 0,
    matchedRules,
  };
}
