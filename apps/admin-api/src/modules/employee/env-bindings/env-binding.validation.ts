import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { UserCredential } from "../../user-credentials/entities/user-credential.entity";

/** 环境变量键名正则：大写 ASCII 字母开头，后跟 1..63 位大写字母/数字/下划线（总长 2..64）。 */
export const ENV_KEY_RE = /^[A-Z][A-Z0-9_]{1,63}$/;

/** 非敏感明文配置值的最大长度（与表列 `varchar(1000)` 一致）。 */
export const MAX_PLAIN_VALUE_LENGTH = 1000;

/** 描述字段的最大长度（与表列 `varchar(240)` 一致）。 */
export const MAX_DESCRIPTION_LENGTH = 240;

/**
 * 禁止被数字员工环境变量覆盖的危险系统/运行时/平台保留变量名。
 *
 * 覆盖执行器白名单宿主变量、动态链接器注入点、解释器选项、TLS/代理劫持变量、
 * 以及平台内部密钥与任务作用域变量。
 */
export const FORBIDDEN_SYSTEM_ENV_KEYS: ReadonlySet<string> = new Set([
  // 宿主系统与 Shell 劫持面
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "TEMP",
  "TMP",
  "PWD",
  "OLDPWD",
  "IFS",
  "ENV",
  "BASH_ENV",
  "PROMPT_COMMAND",
  "CDPATH",
  "GLOBIGNORE",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "USERNAME",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  // 动态链接器与运行时代码注入面
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "LD_AUDIT",
  "LD_DEBUG",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "DYLD_FRAMEWORK_PATH",
  "NODE_OPTIONS",
  "NODE_PATH",
  "NODE_ENV",
  "NODE_EXTRA_CA_CERTS",
  "NODE_TLS_REJECT_UNAUTHORIZED",
  "UV_THREADPOOL_SIZE",
  "NPM_CONFIG_CACHE",
  "NPM_CONFIG_PREFIX",
  "NPM_TOKEN",
  "PYTHONPATH",
  "PYTHONHOME",
  "PYTHONSTARTUP",
  "PYTHONIOENCODING",
  "PYTHONUTF8",
  "RUBYOPT",
  "PERL5OPT",
  "JAVA_TOOL_OPTIONS",
  "JDK_JAVA_OPTIONS",
  "CLASSPATH",
  "GOPATH",
  "GOROOT",
  // 出站代理与 TLS 证书信任链劫持面
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "CURL_CA_BUNDLE",
  "REQUESTS_CA_BUNDLE",
  // 平台内部密钥与执行控制变量
  "SEC_SECRETS_KEY",
  "JWT_SECRET",
  "JWT_REFRESH_SECRET",
  "DATABASE_URL",
  "DB_PASSWORD",
  "REDIS_PASSWORD",
  "EXECUTOR_SHARED_TOKEN",
  "EXECUTOR_SECRET",
  "EXECUTION_CALLBACK_SECRET",
  "EXECUTION_ID",
  "TASK_ID",
  "TASK_NAME",
  "SCIM_TOKEN",
]);

/** 禁止占用的系统/平台保留前缀。 */
export const FORBIDDEN_ENV_KEY_PREFIXES: readonly string[] = [
  "LD_",
  "DYLD_",
  "NODE_",
  "PYTHON",
  "AUTOFLOW_",
  "ACF_",
  "SEC_",
];

/** 明显指向密钥/凭据的键名词段。 */
const SECRET_ENV_KEY_RE =
  /(?:^|_)(?:TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|CREDENTIALS|API_KEY|APIKEY|ACCESS_KEY|SECRET_KEY|PRIVATE_KEY|SIGNING_KEY|ENCRYPTION_KEY|MASTER_KEY|CLIENT_SECRET|AUTH_KEY|SESSION_KEY|APP_SECRET|WEBHOOK_SECRET|PAT|COOKIE)(?:$|_)/;

/** 与密钥相关的非敏感元数据后缀（例如 `OAUTH_TOKEN_URL` / `TOKEN_TTL_SECONDS`）。 */
const BENIGN_META_SUFFIX_RE =
  /_(?:URL|URI|ENDPOINT|HOST|PORT|TTL|SECONDS|MS|TIMEOUT|HEADER|NAME|TYPE|MODE|ENABLED|REGION|ISSUER|AUDIENCE|SCOPE|SCOPES|ALGORITHM|ALG|PREFIX|PATH|VERSION)$/;

/** `sanitizeSecrets` 之外补充拦截的常见平台/厂商令牌前缀或凭据头形态。 */
const EXTRA_SECRET_VALUE_PATTERNS: readonly { label: string; re: RegExp }[] = [
  { label: "encrypted_envelope", re: /^enc:v\d+:/i },
  {
    label: "stripe_key_prefix",
    re: /(?:^|[\s=:'"])(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{12,}/,
  },
  {
    label: "webhook_secret_prefix",
    re: /(?:^|[\s=:'"])whsec_[A-Za-z0-9+/=_-]{12,}/,
  },
  {
    label: "platform_token_prefix",
    re: /(?:^|[\s=:'"])(?:acf|paw|scim)_[A-Za-z0-9_-]{12,}/,
  },
  {
    label: "ssh_key_material",
    re: /(?:^|\s)ssh-(?:rsa|ed25519|ecdsa)\s+[A-Za-z0-9+/=]{20,}/,
  },
  {
    label: "authorization_header_secret",
    re: /^(?:Bearer\s+\S{8,}|Basic\s+[A-Za-z0-9+/=]{12,})$/i,
  },
];

export type EnvKeyValidationResult =
  | { readonly ok: true; readonly envKey: string; readonly reason?: undefined }
  | {
      readonly ok: false;
      readonly envKey?: undefined;
      readonly reason: string;
    };

/** 校验环境变量键名：必须符合 `^[A-Z][A-Z0-9_]{1,63}$` 且不得命中危险系统变量或保留前缀。 */
export function validateEnvKey(rawKey: unknown): EnvKeyValidationResult {
  if (typeof rawKey !== "string" || !ENV_KEY_RE.test(rawKey)) {
    return {
      ok: false,
      reason:
        "envKey 必须匹配 ^[A-Z][A-Z0-9_]{1,63}$（仅限大写字母、数字与下划线，以字母开头，长度 2..64）",
    };
  }
  if (FORBIDDEN_SYSTEM_ENV_KEYS.has(rawKey)) {
    return {
      ok: false,
      reason: `envKey "${rawKey}" 属于禁止覆盖的系统或平台保留变量`,
    };
  }
  for (const prefix of FORBIDDEN_ENV_KEY_PREFIXES) {
    if (rawKey.startsWith(prefix)) {
      return {
        ok: false,
        reason: `envKey "${rawKey}" 使用了禁止占用的保留前缀 "${prefix}"`,
      };
    }
  }
  return { ok: true, envKey: rawKey };
}

export type PlainConfigSecretCheckResult =
  | { readonly suspected: false }
  | { readonly suspected: true; readonly reason: string };

/**
 * 检查 `plain_config` 绑定是否疑似携带明文密钥/令牌。
 *
 * 复用全仓唯一脱敏规则 `sanitizeSecrets` + 补充令牌前缀 + 敏感键名守卫，
 * 命中时拒绝落库并引导改用 `valueKind = 'credential_ref'`。
 */
export function detectSuspectedSecretInPlainConfig(
  envKey: string,
  plainValue: string,
): PlainConfigSecretCheckResult {
  if (SECRET_ENV_KEY_RE.test(envKey) && !BENIGN_META_SUFFIX_RE.test(envKey)) {
    return {
      suspected: true,
      reason: `键名 "${envKey}" 指向敏感凭据，请改用 valueKind="credential_ref" 引用用户凭据而非 plain_config`,
    };
  }

  for (const { label, re } of EXTRA_SECRET_VALUE_PATTERNS) {
    if (re.test(plainValue)) {
      return {
        suspected: true,
        reason: `plainValue 命中疑似凭据模式（${label}），禁止明文落库，请改用 valueKind="credential_ref"`,
      };
    }
  }

  // 与全仓脱敏引擎保持单一真值源（覆盖 PEM / JWT / Bearer / URL userinfo / 厂商前缀 / 长 hex / base64 / 高熵串）
  if (sanitizeSecrets(plainValue) !== plainValue) {
    return {
      suspected: true,
      reason:
        'plainValue 命中疑似密钥或高熵令牌模式，禁止写入 plain_config，请先存入用户凭据再通过 valueKind="credential_ref" 绑定',
    };
  }

  return { suspected: false };
}

/** 校验并归一化 `plain_config` 的明文配置值（不含空字节、非空、长度 ≤ 1000、不疑似密钥）。 */
export function validatePlainConfigValue(
  envKey: string,
  rawValue: unknown,
):
  | { readonly ok: true; readonly value: string; readonly reason?: undefined }
  | {
      readonly ok: false;
      readonly value?: undefined;
      readonly reason: string;
    } {
  if (typeof rawValue !== "string") {
    return {
      ok: false,
      reason: 'valueKind="plain_config" 时必须提供字符串类型的 plainValue',
    };
  }
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      reason: 'valueKind="plain_config" 时 plainValue 不能为空白',
    };
  }
  if (trimmed.length > MAX_PLAIN_VALUE_LENGTH) {
    return {
      ok: false,
      reason: `plainValue 长度不能超过 ${MAX_PLAIN_VALUE_LENGTH} 字符`,
    };
  }
  if (trimmed.includes("\0") || /[\r\n]/.test(trimmed)) {
    return {
      ok: false,
      reason: "plainValue 不能包含空字节或换行符",
    };
  }
  const secretCheck = detectSuspectedSecretInPlainConfig(envKey, trimmed);
  if (secretCheck.suspected) {
    return { ok: false, reason: secretCheck.reason };
  }
  return { ok: true, value: trimmed };
}

/** 归一化描述文本：trim + 长度校验 + 脱敏（防止描述误粘密钥后进入 Prompt 摘要）。 */
export function normalizeDescription(raw: unknown):
  | {
      readonly ok: true;
      readonly value: string | null;
      readonly reason?: undefined;
    }
  | {
      readonly ok: false;
      readonly value?: undefined;
      readonly reason: string;
    } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: null };
  }
  if (typeof raw !== "string") {
    return { ok: false, reason: "description 必须是字符串" };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }
  if (trimmed.length > MAX_DESCRIPTION_LENGTH) {
    return {
      ok: false,
      reason: `description 长度不能超过 ${MAX_DESCRIPTION_LENGTH} 字符`,
    };
  }
  const sanitized = sanitizeSecrets(trimmed, {
    maxLength: MAX_DESCRIPTION_LENGTH,
  }).trim();
  return { ok: true, value: sanitized.length > 0 ? sanitized : null };
}

/** 格式化凭据引用标识（供展示与运行时端口消费，不含任何秘密内容）。 */
export function formatCredentialRef(credentialId: string): string {
  return `ref:user_credential:${credentialId}`;
}

export type CredentialRefStatus =
  "active" | "revoked" | "expired" | "refresh_failed" | "missing";

/** 判定凭据引用的实时状态：缺失 > 已撤销 > 刷新失败 > 已过期 > 有效。 */
export function evaluateCredentialStatus(
  credential: Pick<
    UserCredential,
    "revokedAt" | "expiresAt" | "refreshState"
  > | null,
  now: Date = new Date(),
): CredentialRefStatus {
  if (!credential) return "missing";
  if (credential.revokedAt !== null) return "revoked";
  if (credential.refreshState === "failed") return "refresh_failed";
  if (
    credential.expiresAt !== null &&
    credential.expiresAt.getTime() <= now.getTime()
  ) {
    return "expired";
  }
  return "active";
}

/** 判定操作者是否匹配员工行的 `createdBy` 属主键（兼容 `user:<id>|...` / 裸 id / 裸 username）。 */
export function matchesEmployeeCreator(
  createdBy: string | null | undefined,
  actor: Pick<AuthUser, "id" | "username">,
): boolean {
  if (typeof createdBy !== "string" || createdBy.length === 0) return false;
  if (createdBy.startsWith(`user:${actor.id}|`)) return true;
  if (createdBy === String(actor.id)) return true;
  if (actor.username && createdBy === actor.username) return true;
  if (actor.username && createdBy === `user:${actor.username}`) return true;
  return false;
}
