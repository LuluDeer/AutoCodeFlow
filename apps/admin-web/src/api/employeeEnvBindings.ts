import { client } from './client';

/**
 * 数字员工受控环境变量与凭据引用绑定 API 客户端（W44-16 / UI-17）。
 *
 * 后端来源：`admin-api/src/modules/employee/env-bindings`。
 * `client` 的 baseURL 已含 `/api`，本模块统一使用相对路径。
 *
 * 安全契约：
 * - `plain_config` 仅承载非敏感配置，服务端与客户端均拦截疑似密钥；
 * - `credential_ref` 仅传递与展示 `credentialId` 及元数据（名称/提供方/有效性/版本），
 *   响应体永不包含任何明文或密文密钥载荷。
 */

export const EMPLOYEE_ENV_VALUE_KINDS = [
  'plain_config',
  'credential_ref',
] as const;

export type EmployeeEnvValueKind = (typeof EMPLOYEE_ENV_VALUE_KINDS)[number];

export type CredentialRefStatus =
  | 'active'
  | 'revoked'
  | 'expired'
  | 'refresh_failed'
  | 'missing';

export type EmployeeCredentialKind = 'oauth2' | 'api_key' | 'basic';

/** 凭据引用安全视图：仅含凭据元数据与有效性结论，绝不含任何明文或密文载荷。 */
export interface EmployeeEnvBindingCredential {
  id: string | null;
  ref: string | null;
  providerKey: string | null;
  label: string | null;
  kind: EmployeeCredentialKind | null;
  status: CredentialRefStatus;
  valid: boolean;
  expiresAt: string | null;
  revokedAt: string | null;
  version: number | null;
}

/** 单条员工环境变量绑定安全视图（对齐后端 `EmployeeEnvBindingViewDto`）。 */
export interface EmployeeEnvBinding {
  id: string;
  employeeId: string;
  envKey: string;
  valueKind: EmployeeEnvValueKind;
  plainValue: string | null;
  credentialId: string | null;
  credential: EmployeeEnvBindingCredential | null;
  description: string | null;
  enabled: boolean;
  effective?: boolean;
  createdBy?: number;
  updatedBy?: number | null;
  createdAt?: string;
  updatedAt: string;
}

/** `GET /api/employees/:employeeId/env-bindings` 列表响应。 */
export interface EmployeeEnvBindingListResponse {
  employeeId?: string;
  items: EmployeeEnvBinding[];
  total: number;
}

/** `PUT /api/employees/:employeeId/env-bindings/:envKey` 请求体。 */
export interface UpsertEmployeeEnvBindingPayload {
  valueKind: EmployeeEnvValueKind;
  plainValue?: string | null;
  credentialId?: string | null;
  description?: string | null;
  enabled?: boolean;
}

/** `DELETE /api/employees/:employeeId/env-bindings/:envKey` 响应体。 */
export interface RemoveEmployeeEnvBindingResult {
  employeeId: string;
  envKey: string;
  removed: boolean;
}

/** 凭据下拉可选项（来自 `/api/me/credentials` 掩码读面，绝不含明文）。 */
export interface BindableCredentialOption {
  id: string;
  providerKey: string;
  label: string;
  kind: EmployeeCredentialKind;
  expiresAt: string | null;
  expired: boolean;
  refreshState: 'none' | 'ok' | 'failed';
  version: number;
  revokedAt: string | null;
}

interface RawCredentialsPage {
  items?: BindableCredentialOption[];
  list?: BindableCredentialOption[];
}

// ─── 与后端 `env-binding.validation.ts` 对齐的客户端即时校验规则 ───────────────

/** 环境变量键名正则：大写 ASCII 字母开头，后跟 1..63 位大写字母/数字/下划线（总长 2..64）。 */
export const ENV_KEY_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;

/** 规范 UUID 形态校验（用于 `credential_ref` 的 `credentialId`）。 */
export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const MAX_PLAIN_VALUE_LENGTH = 1000;
export const MAX_DESCRIPTION_LENGTH = 240;

export const FORBIDDEN_ENV_KEY_PREFIXES: readonly string[] = [
  'LD_',
  'DYLD_',
  'NODE_',
  'PYTHON',
  'AUTOFLOW_',
  'ACF_',
  'SEC_',
];

export const FORBIDDEN_SYSTEM_ENV_KEYS: ReadonlySet<string> = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TEMP',
  'TMP',
  'PWD',
  'OLDPWD',
  'IFS',
  'ENV',
  'BASH_ENV',
  'PROMPT_COMMAND',
  'CDPATH',
  'GLOBIGNORE',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'PATHEXT',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'USERNAME',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'LD_AUDIT',
  'LD_DEBUG',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'DYLD_FRAMEWORK_PATH',
  'NODE_OPTIONS',
  'NODE_PATH',
  'NODE_ENV',
  'NODE_EXTRA_CA_CERTS',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'UV_THREADPOOL_SIZE',
  'NPM_CONFIG_CACHE',
  'NPM_CONFIG_PREFIX',
  'NPM_TOKEN',
  'PYTHONPATH',
  'PYTHONHOME',
  'PYTHONSTARTUP',
  'PYTHONIOENCODING',
  'PYTHONUTF8',
  'RUBYOPT',
  'PERL5OPT',
  'JAVA_TOOL_OPTIONS',
  'JDK_JAVA_OPTIONS',
  'CLASSPATH',
  'GOPATH',
  'GOROOT',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'CURL_CA_BUNDLE',
  'REQUESTS_CA_BUNDLE',
  'SEC_SECRETS_KEY',
  'JWT_SECRET',
  'JWT_REFRESH_SECRET',
  'DATABASE_URL',
  'DB_PASSWORD',
  'REDIS_PASSWORD',
  'EXECUTOR_SHARED_TOKEN',
  'EXECUTOR_SECRET',
  'EXECUTION_CALLBACK_SECRET',
  'EXECUTION_ID',
  'TASK_ID',
  'TASK_NAME',
  'SCIM_TOKEN',
]);

const SECRET_ENV_KEY_PATTERN =
  /(?:^|_)(?:TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|CREDENTIALS|API_KEY|APIKEY|ACCESS_KEY|SECRET_KEY|PRIVATE_KEY|SIGNING_KEY|ENCRYPTION_KEY|MASTER_KEY|CLIENT_SECRET|AUTH_KEY|SESSION_KEY|APP_SECRET|WEBHOOK_SECRET|PAT|COOKIE)(?:$|_)/;

const BENIGN_META_SUFFIX_PATTERN =
  /_(?:URL|URI|ENDPOINT|HOST|PORT|TTL|SECONDS|MS|TIMEOUT|HEADER|NAME|TYPE|MODE|ENABLED|REGION|ISSUER|AUDIENCE|SCOPE|SCOPES|ALGORITHM|ALG|PREFIX|PATH|VERSION)$/;

const SUSPECTED_SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /^enc:v\d+:/i,
  /(?:^|[\s=:'"])(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{12,}/,
  /(?:^|[\s=:'"])(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{12,})/,
  /(?:^|[\s=:'"])whsec_[A-Za-z0-9+/=_-]{12,}/,
  /(?:^|[\s=:'"])(?:acf|paw|scim)_[A-Za-z0-9_-]{12,}/,
  /-----BEGIN [A-Z0-9 ]+PRIVATE KEY-----/,
  /(?:^|\s)ssh-(?:rsa|ed25519|ecdsa)\s+[A-Za-z0-9+/=]{20,}/,
  /^(?:Bearer\s+\S{8,}|Basic\s+[A-Za-z0-9+/=]{12,})$/i,
  /^eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/,
];

export type EnvKeyValidationIssue =
  | { readonly code: 'required' }
  | { readonly code: 'format' }
  | { readonly code: 'forbidden_key'; readonly key: string }
  | { readonly code: 'forbidden_prefix'; readonly prefix: string };

/** 客户端环境变量键名校验（最终以服务端规则为准）。 */
export function validateEnvKeyInput(rawKey: string): EnvKeyValidationIssue | null {
  const key = rawKey.trim();
  if (!key) return { code: 'required' };
  if (!ENV_KEY_PATTERN.test(key)) return { code: 'format' };
  if (FORBIDDEN_SYSTEM_ENV_KEYS.has(key)) {
    return { code: 'forbidden_key', key };
  }
  for (const prefix of FORBIDDEN_ENV_KEY_PREFIXES) {
    if (key.startsWith(prefix)) {
      return { code: 'forbidden_prefix', prefix };
    }
  }
  return null;
}

export type PlainSecretHint = 'secret_key_name' | 'secret_value_pattern' | null;

/** 客户端疑似密钥快检，用于及时提醒用户改用 `credential_ref`。 */
export function detectPlainConfigSecretHint(
  envKey: string,
  plainValue: string,
): PlainSecretHint {
  const key = envKey.trim();
  if (key && SECRET_ENV_KEY_PATTERN.test(key) && !BENIGN_META_SUFFIX_PATTERN.test(key)) {
    return 'secret_key_name';
  }
  const value = plainValue.trim();
  if (value) {
    for (const re of SUSPECTED_SECRET_VALUE_PATTERNS) {
      if (re.test(value)) {
        return 'secret_value_pattern';
      }
    }
  }
  return null;
}

/** 判断 `/api/me/credentials` 选项是否处于可绑定激活态。 */
export function isBindableCredentialActive(cred: BindableCredentialOption): boolean {
  return cred.revokedAt === null && !cred.expired && cred.refreshState !== 'failed';
}

/** 判断单条绑定在下一轮运行中是否生效（兼容未显式返回 `effective` 的响应）。 */
export function isBindingEffective(binding: EmployeeEnvBinding): boolean {
  if (typeof binding.effective === 'boolean') {
    return binding.effective;
  }
  if (!binding.enabled) return false;
  if (binding.valueKind === 'plain_config') {
    return binding.plainValue !== null && binding.plainValue.length > 0;
  }
  return binding.credential?.valid === true;
}

// ─── HTTP 客户端方法 ──────────────────────────────────────────────────────────

export const employeeEnvBindingsApi = {
  /**
   * `GET /api/employees/:employeeId/env-bindings`
   * 列表错误由面板内 `<StateError>` 承接，跳过全局 toast。
   */
  list(
    employeeId: string,
    signal?: AbortSignal,
  ): Promise<EmployeeEnvBindingListResponse> {
    return client.get<EmployeeEnvBindingListResponse>(
      `/employees/${encodeURIComponent(employeeId)}/env-bindings`,
      { signal, skipGlobalToast: true },
    );
  },

  /**
   * `PUT /api/employees/:employeeId/env-bindings/:envKey`
   * 按 `(employeeId, envKey)` 幂等新增或覆盖，自动隔离互斥字段。
   */
  upsert(
    employeeId: string,
    envKey: string,
    payload: UpsertEmployeeEnvBindingPayload,
  ): Promise<EmployeeEnvBinding> {
    const body: UpsertEmployeeEnvBindingPayload =
      payload.valueKind === 'plain_config'
        ? {
            valueKind: 'plain_config',
            plainValue: payload.plainValue ?? '',
            description: payload.description ?? null,
            enabled: payload.enabled ?? true,
          }
        : {
            valueKind: 'credential_ref',
            credentialId: payload.credentialId ?? '',
            description: payload.description ?? null,
            enabled: payload.enabled ?? true,
          };

    return client.put<EmployeeEnvBinding>(
      `/employees/${encodeURIComponent(employeeId)}/env-bindings/${encodeURIComponent(envKey)}`,
      body,
    );
  },

  /** `DELETE /api/employees/:employeeId/env-bindings/:envKey` */
  remove(
    employeeId: string,
    envKey: string,
  ): Promise<RemoveEmployeeEnvBindingResult> {
    return client.delete<RemoveEmployeeEnvBindingResult>(
      `/employees/${encodeURIComponent(employeeId)}/env-bindings/${encodeURIComponent(envKey)}`,
    );
  },

  /**
   * 拉取当前操作者个人凭据保管库（`GET /api/me/credentials` 掩码读面），
   * 供绑定弹窗下拉选择；失败由调用方优雅降级为手动输入 `credentialId`。
   */
  async listMyCredentials(
    signal?: AbortSignal,
  ): Promise<BindableCredentialOption[]> {
    const res = await client.get<RawCredentialsPage>('/me/credentials', {
      params: { page: 1, pageSize: 100 },
      signal,
      skipGlobalToast: true,
    });
    const list = res?.items ?? res?.list;
    return Array.isArray(list) ? list : [];
  },
};
