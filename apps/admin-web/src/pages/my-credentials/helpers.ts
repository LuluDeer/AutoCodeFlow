/**
 * R40-S6：凭据保管库的纯函数（payload 组装 / 主机白名单归一 / 状态派生）。
 *
 * 零依赖、不触网，便于单测直接钉住；组件里的表单校验在这些纯判定之上做 i18n 文案。
 */
import type { CredentialKind } from './types';
export type { CredentialKind };
import type {
  CredentialGrant,
  GrantSubjectKind,
  UserCredential,
} from './types';

/** 凭据形态选项（与后端封闭枚举一致，不外加值）。 */
export const KIND_OPTIONS: readonly CredentialKind[] = [
  'oauth2',
  'api_key',
  'basic',
];

/** 授权主体类型选项（与后端封闭枚举一致）。 */
export const SUBJECT_KIND_OPTIONS: readonly GrantSubjectKind[] = [
  'user',
  'employee',
  'agent_session',
];

/**
 * 每种凭据形态在受控表单里预填的明文字段键。
 *
 * 依据后端 `CreateUserCredentialDto` 注释：OAuth2 是 refresh_token；basic 是
 * username + password；api_key 是 key + 可选 header。高级 JSON 面板可补任意键。
 */
export const KIND_PAYLOAD_FIELDS: Record<CredentialKind, string[]> = {
  basic: ['username', 'password'],
  api_key: ['key', 'header'],
  oauth2: ['refreshToken'],
};

/** 凭据行派生状态：已撤销 > 已过期 > 有效（与后端 revokedAt / expired 字段对齐）。 */
export type CredentialStatus = 'active' | 'revoked' | 'expired';

export function credentialStatus(
  row: Pick<UserCredential, 'revokedAt' | 'expired'>,
): CredentialStatus {
  if (row.revokedAt) return 'revoked';
  if (row.expired) return 'expired';
  return 'active';
}

/** 授权行派生状态：已撤销 > 已过期 > 生效中。 */
export type GrantStatus = 'active' | 'revoked' | 'expired';

export function grantStatus(
  grant: Pick<CredentialGrant, 'revokedAt' | 'expired'>,
): GrantStatus {
  if (grant.revokedAt) return 'revoked';
  if (grant.expired) return 'expired';
  return 'active';
}

/** 受控表单的一行字段。 */
export interface PayloadEntry {
  key: string;
  value: string;
}

/**
 * 组装提交用 payload：键 trim、值 trim；丢弃空键与空值；扁平对象，值恒为字符串。
 * 与后端 `validateCredentialPayload` 的扁平字符串形状保持一致（键数/长度上限由后端闸守）。
 */
export function assemblePayload(
  entries: readonly PayloadEntry[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const { key, value } of entries) {
    const k = key.trim();
    const v = value.trim();
    if (!k || v === '') continue;
    out[k] = v;
  }
  return out;
}

/**
 * 合并受控字段与高级 JSON 文本：JSON 同名字段覆盖受控值；非法 JSON 直接抛错，
 * 由组件就地拦截为表单错误提示，不把脏数据提交给后端。
 *
 * JSON 里非字符串 / 空串的值丢弃（后端只收字符串叶子）；JSON 为空 = 只取受控字段。
 */
export function mergePayload(
  formEntries: readonly PayloadEntry[],
  rawJson: string,
): Record<string, string> {
  const base = assemblePayload(formEntries);
  const text = rawJson.trim();
  if (!text) return base;
  const parsed = JSON.parse(text) as Record<string, unknown>;
  for (const [rawKey, rawValue] of Object.entries(parsed)) {
    const k = rawKey.trim();
    if (!k || typeof rawValue !== 'string' || rawValue === '') continue;
    base[k] = rawValue;
  }
  return base;
}

/**
 * 主机白名单前端归一：trim、小写、去重、保序。
 * 形态合法性（scheme / 端口 / 域名字符集）由后端 `normalizeAllowEntries` 逐项闸守，
 * 前端不复制第二套正则，只做展示与提交前的基本去重。
 */
export function normalizeHosts(raw: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const v = entry.trim().toLowerCase();
    if (!v || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}
