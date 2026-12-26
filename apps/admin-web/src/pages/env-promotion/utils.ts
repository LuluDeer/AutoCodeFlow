import type { AuthUser } from '../../store/auth';
import {
  PROMOTION_ENVIRONMENTS,
  type ImportPreviewPayload,
  type PromotionEnvironment,
  type PromotionExportEnvelope,
  type PromotionManifest,
} from './types';

const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;

/** 将 64 位 SHA-256 指纹压缩为前 8 位 + 省略号 + 后 6 位。 */
export function shortSha256(hash: string | null | undefined): string {
  const trimmed = (hash ?? '').trim();
  if (!trimmed) return '—';
  if (trimmed.length <= 16) return trimmed;
  return `${trimmed.slice(0, 8)}…${trimmed.slice(-6)}`;
}

/** 格式化规范化 JSON 字节数（B / KB / MB）。 */
export function formatBundleBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.trunc(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

/** 校验 UUID 形状。 */
export function isUuidShape(raw: string): boolean {
  return UUID_SHAPE_RE.test(raw.trim());
}

/** 解析手工输入的逗号 / 换行 / 空白分隔 UUID 列表，区分合法项与非法项。 */
export function parseManualUuidInput(raw: string): {
  valid: string[];
  invalid: string[];
} {
  const tokens = raw
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const validSet = new Set<string>();
  const invalid: string[] = [];
  for (const token of tokens) {
    if (UUID_SHAPE_RE.test(token)) {
      validSet.add(token);
    } else {
      invalid.push(token);
    }
  }
  return { valid: Array.from(validSet), invalid };
}

/** 与后端 `isSameActor` 保持一致，用于在前端展示职责分离（不可自批）前置提示。 */
export function isSameActorAsCreator(
  createdBy: string | null | undefined,
  user: AuthUser | null | undefined,
): boolean {
  if (!createdBy || !user) return false;
  if (user.id !== undefined && user.id !== null && createdBy === String(user.id)) {
    return true;
  }
  if (user.username && createdBy === `user:${user.username}`) {
    return true;
  }
  return false;
}

/** 格式化字段级差异值为可读紧凑字符串。 */
export function formatDiffValue(value: unknown): string {
  if (value === undefined) return '∅';
  if (value === null) return 'null';
  if (typeof value === 'string') {
    return value.length > 220 ? `${value.slice(0, 220)}…` : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  try {
    const serialized = JSON.stringify(value, null, 2);
    if (!serialized) return String(value);
    return serialized.length > 480 ? `${serialized.slice(0, 480)}…` : serialized;
  } catch {
    return String(value);
  }
}

export interface ParsedImportEnvelopeResult {
  ok: true;
  payload: ImportPreviewPayload;
}

export interface ParsedImportEnvelopeError {
  ok: false;
  errorCode: 'empty' | 'invalid_json' | 'invalid_shape' | 'invalid_hash' | 'invalid_env';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isPromotionEnv(val: unknown): val is PromotionEnvironment {
  return (
    typeof val === 'string' &&
    (PROMOTION_ENVIRONMENTS as readonly string[]).includes(val)
  );
}

/**
 * 解析上传或粘贴的导出 JSON 信封，校验必填字段 `contentHash` 与 `manifest`。
 * 兼容直接从 `GET /env-promotion/bundles/:id/export` 导出的完整对象。
 */
export function parseExportEnvelopeJson(
  rawText: string,
): ParsedImportEnvelopeResult | ParsedImportEnvelopeError {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, errorCode: 'empty' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, errorCode: 'invalid_json' };
  }

  if (!isRecord(parsed)) {
    return { ok: false, errorCode: 'invalid_shape' };
  }

  const contentHash =
    typeof parsed.contentHash === 'string' ? parsed.contentHash.trim() : '';
  if (!SHA256_HEX_RE.test(contentHash)) {
    return { ok: false, errorCode: 'invalid_hash' };
  }

  const manifestRaw = parsed.manifest;
  if (!isRecord(manifestRaw) || !Array.isArray(manifestRaw.items)) {
    return { ok: false, errorCode: 'invalid_shape' };
  }

  if (!isPromotionEnv(manifestRaw.sourceEnv) || !isPromotionEnv(manifestRaw.targetEnv)) {
    return { ok: false, errorCode: 'invalid_env' };
  }

  const payload: ImportPreviewPayload = {
    ...(typeof parsed.schemaVersion === 'string'
      ? { schemaVersion: parsed.schemaVersion }
      : {}),
    ...(typeof parsed.bundleId === 'string' ? { bundleId: parsed.bundleId } : {}),
    ...(typeof parsed.exportedAt === 'string'
      ? { exportedAt: parsed.exportedAt }
      : {}),
    contentHash,
    manifest: manifestRaw as unknown as PromotionManifest,
  };

  return { ok: true, payload };
}

/** 将导出信封格式化为带缩进 JSON 并触发真实浏览器下载。 */
export function downloadPromotionEnvelopeJson(envelope: PromotionExportEnvelope): string {
  const safeId = (envelope.bundleId || 'bundle').replace(/[^a-zA-Z0-9._-]/g, '_');
  const filename = `promotion-bundle-${safeId}.json`;
  const blob = new Blob([`${JSON.stringify(envelope, null, 2)}\n`], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  return filename;
}
