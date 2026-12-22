/**
 * R31 · Capability 治理字段（owner / backer / versionPin / attestation）纯函数。
 *
 * 约束逐条对齐 apps/admin-api/src/modules/capability/dto/create-capability.dto.ts
 * 与 entities/capability.entity.ts：
 *   · owner / backer：可选字符串，最长 128；NULL = 未声明
 *   · versionPin：可选，最长 64；semver（可带 prerelease/build）或 40/64 位 hex
 *   · attestation：可选 JSON 对象，封闭键 { signer, at?, scope? }，signer 非空
 *
 * 不碰 DOM / 状态，页面与单测共用同一份判据（避免表单规则与后端 DTO 漂移）。
 */
import type { Rule } from 'antd/es/form';
import type {
  CapabilityAttestation,
  CreateCapabilityPayload,
  UpdateCapabilityPayload,
} from '../../api/capabilities';
import type { Translate } from './options';

export const CAPABILITY_OWNER_MAX_LENGTH = 128;
export const CAPABILITY_BACKER_MAX_LENGTH = 128;
export const CAPABILITY_VERSION_PIN_MAX_LENGTH = 64;

/** 与后端 create-capability.dto.ts 的 VERSION_PIN_PATTERN 逐字一致。 */
export const VERSION_PIN_PATTERN =
  /^(?:\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?|[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/;

const ATTESTATION_KEYS = new Set(['signer', 'at', 'scope']);

export type AttestationParseResult =
  | { ok: true; value: CapabilityAttestation | null }
  | { ok: false; reason: 'invalidJson' | 'invalidShape' };

/** 空串 = 不声明；否则必须满足后端 assertAttestationShape 的封闭键 + signer 非空判据。 */
export function parseAttestationText(text: string | undefined | null): AttestationParseResult {
  const trimmed = (text ?? '').trim();
  if (!trimmed) return { ok: true, value: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, reason: 'invalidJson' };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'invalidShape' };
  }
  const record = parsed as Record<string, unknown>;
  if (Object.keys(record).some((key) => !ATTESTATION_KEYS.has(key))) {
    return { ok: false, reason: 'invalidShape' };
  }
  if (typeof record.signer !== 'string' || record.signer.trim().length === 0) {
    return { ok: false, reason: 'invalidShape' };
  }
  if (record.at !== undefined && typeof record.at !== 'string') {
    return { ok: false, reason: 'invalidShape' };
  }
  if (record.scope !== undefined && typeof record.scope !== 'string') {
    return { ok: false, reason: 'invalidShape' };
  }
  const value: CapabilityAttestation = { signer: record.signer.trim() };
  const at = typeof record.at === 'string' ? record.at.trim() : '';
  if (at) value.at = at;
  const scope = typeof record.scope === 'string' ? record.scope.trim() : '';
  if (scope) value.scope = scope;
  return { ok: true, value };
}

/** 空串 = 不钉版本；否则必须同时满足长度 ≤64 与后端 VERSION_PIN_PATTERN。 */
export function isValidVersionPin(value: string | undefined | null): boolean {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return true;
  return (
    trimmed.length <= CAPABILITY_VERSION_PIN_MAX_LENGTH && VERSION_PIN_PATTERN.test(trimmed)
  );
}

export interface CapabilityGovernanceFormValues {
  owner?: string;
  backer?: string;
  versionPin?: string;
  attestationText?: string;
}

export interface CapabilityGovernanceFields {
  owner: string | null;
  backer: string | null;
  versionPin: string | null;
  attestation: CapabilityAttestation | null;
}

export type GovernanceMessageKey =
  | 'capabilities.field.owner.max'
  | 'capabilities.field.backer.max'
  | 'capabilities.field.versionPin.invalid'
  | 'capabilities.field.attestation.invalidJson'
  | 'capabilities.field.attestation.invalidShape';

export type GovernanceBuildResult =
  | { ok: true; fields: CapabilityGovernanceFields }
  | { ok: false; messageKey: GovernanceMessageKey };

/** 表单值 → 治理字段（空串归一为 null；校验失败返回词条 key，由调用方 t()）。 */
export function buildGovernanceFields(
  values: CapabilityGovernanceFormValues,
): GovernanceBuildResult {
  const owner = values.owner?.trim() ?? '';
  if (owner.length > CAPABILITY_OWNER_MAX_LENGTH) {
    return { ok: false, messageKey: 'capabilities.field.owner.max' };
  }
  const backer = values.backer?.trim() ?? '';
  if (backer.length > CAPABILITY_BACKER_MAX_LENGTH) {
    return { ok: false, messageKey: 'capabilities.field.backer.max' };
  }
  const versionPin = values.versionPin?.trim() ?? '';
  if (!isValidVersionPin(versionPin)) {
    return { ok: false, messageKey: 'capabilities.field.versionPin.invalid' };
  }
  const attestation = parseAttestationText(values.attestationText);
  if (!attestation.ok) {
    return {
      ok: false,
      messageKey:
        attestation.reason === 'invalidJson'
          ? 'capabilities.field.attestation.invalidJson'
          : 'capabilities.field.attestation.invalidShape',
    };
  }
  return {
    ok: true,
    fields: {
      owner: owner || null,
      backer: backer || null,
      versionPin: versionPin || null,
      attestation: attestation.value,
    },
  };
}

/** 新建：非空治理字段才进 DTO（空值 = 未声明，旧 create 请求体保持逐字不变）。 */
export function governanceCreateFields(
  fields: CapabilityGovernanceFields,
): Pick<CreateCapabilityPayload, 'owner' | 'backer' | 'versionPin' | 'attestation'> {
  return {
    ...(fields.owner !== null ? { owner: fields.owner } : {}),
    ...(fields.backer !== null ? { backer: fields.backer } : {}),
    ...(fields.versionPin !== null ? { versionPin: fields.versionPin } : {}),
    ...(fields.attestation !== null ? { attestation: fields.attestation } : {}),
  };
}

/** 编辑：四个字段显式提交，null = 清空（后端列可空，service 按 !== undefined 合并）。 */
export function governanceUpdateFields(
  fields: CapabilityGovernanceFields,
): Required<Pick<UpdateCapabilityPayload, 'owner' | 'backer' | 'versionPin' | 'attestation'>> {
  return {
    owner: fields.owner,
    backer: fields.backer,
    versionPin: fields.versionPin,
    attestation: fields.attestation,
  };
}

/** 列表缺值占位：null / undefined / 空白统一显示 —，不伪造。 */
export function governanceText(value: string | null | undefined): string {
  const text = value?.trim();
  return text ? text : '—';
}

/** attestation 单格展示：signer 必有，at/scope 为可选上下文；缺值显示 —。 */
export function formatAttestation(
  attestation: CapabilityAttestation | null | undefined,
): string {
  if (
    !attestation ||
    typeof attestation.signer !== 'string' ||
    attestation.signer.trim().length === 0
  ) {
    return '—';
  }
  const parts = [attestation.signer.trim()];
  if (attestation.scope?.trim()) parts.push(attestation.scope.trim());
  if (attestation.at?.trim()) parts.push(attestation.at.trim());
  return parts.join(' · ');
}

/** 表单规则（错误文案在渲染期取 t，语言切换即时生效）。 */
export function ownerMaxRule(t: Translate): Rule {
  return { max: CAPABILITY_OWNER_MAX_LENGTH, message: t('capabilities.field.owner.max') };
}

export function backerMaxRule(t: Translate): Rule {
  return { max: CAPABILITY_BACKER_MAX_LENGTH, message: t('capabilities.field.backer.max') };
}

export function versionPinRule(t: Translate): Rule {
  return {
    validator: (_rule, value: string | undefined) => {
      if (!isValidVersionPin(value)) {
        return Promise.reject(new Error(t('capabilities.field.versionPin.invalid')));
      }
      return Promise.resolve();
    },
  };
}

export function attestationRule(t: Translate): Rule {
  return {
    validator: (_rule, value: string | undefined) => {
      const parsed = parseAttestationText(value);
      if (parsed.ok) return Promise.resolve();
      if (parsed.reason === 'invalidJson') {
        return Promise.reject(new Error(t('capabilities.field.attestation.invalidJson')));
      }
      return Promise.reject(new Error(t('capabilities.field.attestation.invalidShape')));
    },
  };
}
