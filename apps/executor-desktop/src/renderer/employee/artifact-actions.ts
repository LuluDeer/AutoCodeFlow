/**
 * C2 员工会话产物动作（renderer）：可用性判断 / 结果文案 / IPC 响应归一 + 桥调用。
 *
 * 纯函数在前半段（selftest 直接跑，无 React / 无 window）；桥调用在后半段，
 * 走 window.electronAPI.acfConsole.{employeeArtifactPreview,employeeArtifactSave}
 * （preload 的 invokeAcfConsole 统一包络 → 这里 unwrap 出 main 的 outcome）。
 *
 * 约定：main 的 outcome 自带 ok 标志；IPC 包络另有一层 ok。两者都判。
 * 失败一律 {ok:false,code,error}，文案按 code 本地化，不显示堆栈/原始异常。
 */
import { tArtifact } from './artifact-texts';
import type { EmployeeArtifactView } from './model';

/** 与 main 的 ARTIFACT_SAVE_MAX_BYTES 对齐（50MB）。 */
export const ARTIFACT_SAVE_MAX_BYTES = 50 * 1024 * 1024;
export const ARTIFACT_SAVE_MAX_LABEL = '50 MB';
/** 与 main 的 ARTIFACT_PREVIEW_MAX_CHARS 对齐。 */
export const ARTIFACT_PREVIEW_MAX_CHARS = 120_000;

const UUID_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const ARTIFACT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;

export type ArtifactFailureCode =
  | 'invalid'
  | 'invalid_target'
  | 'not_logged_in'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'too_large'
  | 'not_text'
  | 'network'
  | 'server'
  | 'write_failed'
  | 'unknown'
  | 'bridge_missing'
  | 'ipc_failed'
  | 'bad_shape';

const FAILURE_TEXT: Record<ArtifactFailureCode, Parameters<typeof tArtifact>[0]> = {
  invalid: 'artifact.error.invalid',
  invalid_target: 'artifact.error.invalid_target',
  not_logged_in: 'artifact.error.not_logged_in',
  unauthorized: 'artifact.error.unauthorized',
  forbidden: 'artifact.error.forbidden',
  not_found: 'artifact.error.not_found',
  too_large: 'artifact.error.too_large',
  not_text: 'artifact.error.not_text',
  network: 'artifact.error.network',
  server: 'artifact.error.server',
  write_failed: 'artifact.error.write_failed',
  unknown: 'artifact.error.unknown',
  bridge_missing: 'artifact.error.bridge_missing',
  ipc_failed: 'artifact.error.ipc_failed',
  bad_shape: 'artifact.error.bad_shape',
};

const KNOWN_CODES = new Set<string>(Object.keys(FAILURE_TEXT));

export interface ArtifactFailure {
  ok: false;
  code: ArtifactFailureCode;
  error: string;
}

export type ArtifactPreviewOutcome =
  | { ok: true; text: string; truncated: boolean; mime: string; sizeBytes: number }
  | ArtifactFailure;

export type ArtifactSaveOutcome =
  | { ok: true; status: 'saved'; fileName: string; bytes: number }
  | { ok: true; status: 'cancelled' }
  | ArtifactFailure;

export interface ArtifactNotice {
  tone: 'success' | 'neutral' | 'error';
  message: string;
}

/** code → 本地化人话文案（未知 code 回落通用文案）。 */
export function artifactFailureText(code: string): string {
  const key = FAILURE_TEXT[(KNOWN_CODES.has(code) ? code : 'unknown') as ArtifactFailureCode];
  return tArtifact(key);
}

function failure(code: ArtifactFailureCode): ArtifactFailure {
  return { ok: false, code, error: artifactFailureText(code) };
}

// ── 可用性判断（纯函数） ───────────────────────────────────────────────────

export interface ArtifactActionState {
  enabled: boolean;
  reason: string | null;
}

export interface ArtifactActionAvailability {
  preview: ArtifactActionState;
  save: ArtifactActionState;
}

/** 文本类才给预览：text/*、application/json、application/xml、+json/+xml。 */
export function isPreviewableContentType(contentType: unknown): boolean {
  if (typeof contentType !== 'string') return false;
  const base = contentType.split(';')[0].trim().toLowerCase();
  return (
    base.startsWith('text/') ||
    base === 'application/json' ||
    base === 'application/xml' ||
    base.endsWith('+json') ||
    base.endsWith('+xml')
  );
}

function artifactBaseIssue(
  artifact: Pick<EmployeeArtifactView, 'executionId' | 'name'>,
): string | null {
  if (typeof artifact.executionId !== 'string' || !UUID_RE.test(artifact.executionId)) {
    return tArtifact('artifact.unavailable.noExecution');
  }
  const name = artifact.name;
  if (typeof name !== 'string' || !ARTIFACT_NAME_RE.test(name) || name.includes('..')) {
    return tArtifact('artifact.unavailable.badName');
  }
  return null;
}

/**
 * 产物行两个按钮的可用性（禁用时给出人话原因，塞进 title/aria）。
 *  - 预览：与大小无关（后端有界读）；非文本类禁用。
 *  - 保存：已知 size 超过 50MB 禁用（main 侧同样会拦）。
 */
export function artifactActionAvailability(
  artifact: Pick<EmployeeArtifactView, 'executionId' | 'name' | 'sizeBytes' | 'contentType'>,
): ArtifactActionAvailability {
  const base = artifactBaseIssue(artifact);
  if (base) {
    return {
      preview: { enabled: false, reason: base },
      save: { enabled: false, reason: base },
    };
  }
  const tooLarge =
    typeof artifact.sizeBytes === 'number' && artifact.sizeBytes > ARTIFACT_SAVE_MAX_BYTES;
  const saveReason = tooLarge ? tArtifact('artifact.unavailable.tooLarge', ARTIFACT_SAVE_MAX_LABEL) : null;
  const previewReason = isPreviewableContentType(artifact.contentType)
    ? null
    : tArtifact('artifact.unavailable.binary');
  return {
    preview: { enabled: previewReason === null, reason: previewReason },
    save: { enabled: saveReason === null, reason: saveReason },
  };
}

// ── 结果文案（纯函数） ─────────────────────────────────────────────────────

/** 保存结果 → 一行提示（成功/取消/错误三态）。 */
export function describeSaveOutcome(outcome: ArtifactSaveOutcome): ArtifactNotice {
  if (outcome.ok) {
    if (outcome.status === 'saved') {
      return { tone: 'success', message: tArtifact('artifact.save.saved', outcome.fileName) };
    }
    return { tone: 'neutral', message: tArtifact('artifact.save.cancelled') };
  }
  return { tone: 'error', message: artifactFailureText(outcome.code) };
}

/** 预览失败 → 人话文案（供对话框错误条）。 */
export function describePreviewFailure(outcome: ArtifactFailure): string {
  return artifactFailureText(outcome.code);
}

// ── 预览文本兜底截断（纯函数；main 已截断，这里再防一层） ────────────────

export function clipPreviewText(
  text: string,
  maxChars: number = ARTIFACT_PREVIEW_MAX_CHARS,
): { text: string; truncated: boolean } {
  if (typeof text !== 'string') return { text: '', truncated: false }; // mutation-residue-ok: 由输入长度或数据可用性推导的契约字段，非钉死常量
  if (!Number.isFinite(maxChars) || maxChars <= 0 || text.length <= maxChars) {
    return { text, truncated: false }; // mutation-residue-ok: 由输入长度或数据可用性推导的契约字段，非钉死常量
  }
  let cut = Math.floor(maxChars);
  const code = text.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  return { text: text.slice(0, cut), truncated: true }; // mutation-residue-ok: 由输入长度或数据可用性推导的契约字段，非钉死常量
}

// ── IPC 响应归一（纯函数） ─────────────────────────────────────────────────

/** preload invokeAcfConsole 的包络 {ok:true,data} → data；其余原样。 */
function unwrapEnvelope(raw: unknown): unknown {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    if (rec.ok === true && 'data' in rec) return rec.data;
  }
  return raw;
}

function toFailure(rec: Record<string, unknown>): ArtifactFailure {
  const rawCode = typeof rec.code === 'string' ? rec.code : '';
  const code = (KNOWN_CODES.has(rawCode) ? rawCode : 'unknown') as ArtifactFailureCode;
  return { ok: false, code, error: artifactFailureText(code) };
}

/** 归一 main 的 preview outcome（含 preload 包络）；坏形状 → bad_shape。 */
export function normalizePreviewOutcome(raw: unknown): ArtifactPreviewOutcome {
  const body = unwrapEnvelope(raw);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return failure('bad_shape');
  const rec = body as Record<string, unknown>;
  if (rec.ok === false) return toFailure(rec);
  if (rec.ok === true && typeof rec.text === 'string') {
    const clipped = clipPreviewText(rec.text, ARTIFACT_PREVIEW_MAX_CHARS);
    return {
      ok: true,
      text: clipped.text,
      truncated: rec.truncated === true || clipped.truncated,
      mime: typeof rec.mime === 'string' && rec.mime ? rec.mime : 'application/octet-stream',
      sizeBytes:
        typeof rec.sizeBytes === 'number' && Number.isFinite(rec.sizeBytes) ? rec.sizeBytes : 0,
    };
  }
  return failure('bad_shape');
}

/** 归一 main 的 save outcome（含 preload 包络）；坏形状 → bad_shape。 */
export function normalizeSaveOutcome(raw: unknown): ArtifactSaveOutcome {
  const body = unwrapEnvelope(raw);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return failure('bad_shape');
  const rec = body as Record<string, unknown>;
  if (rec.ok === false) return toFailure(rec);
  if (rec.ok === true && rec.status === 'cancelled') return { ok: true, status: 'cancelled' };
  if (rec.ok === true && rec.status === 'saved' && typeof rec.fileName === 'string') {
    return {
      ok: true,
      status: 'saved',
      fileName: rec.fileName,
      bytes: typeof rec.bytes === 'number' && Number.isFinite(rec.bytes) ? rec.bytes : 0,
    };
  }
  return failure('bad_shape');
}

// ── IPC 桥（window.electronAPI.acfConsole） ────────────────────────────────

export interface ArtifactActionInput {
  sessionId?: string;
  executionId: string;
  name: string;
  sizeBytes?: number;
}

type BridgeFn = (input: unknown) => Promise<unknown>;

function bridge(): Record<string, unknown> | null {
  if (typeof window === 'undefined') return null;
  const host = (
    window as unknown as { electronAPI?: { acfConsole?: Record<string, unknown> } }
  ).electronAPI;
  return host?.acfConsole ?? null;
}

function bridgeFn(name: 'employeeArtifactPreview' | 'employeeArtifactSave'): BridgeFn | null {
  const fn = bridge()?.[name];
  return typeof fn === 'function' ? (fn as BridgeFn) : null;
}

function ipcFailure(): ArtifactFailure {
  return failure('ipc_failed');
}

/** 调主进程预览：返回 {ok:true,text,truncated,mime,sizeBytes} | {ok:false,code,error}。 */
export async function previewSessionArtifact(
  input: ArtifactActionInput,
): Promise<ArtifactPreviewOutcome> {
  const fn = bridgeFn('employeeArtifactPreview');
  if (!fn) return failure('bridge_missing');
  try {
    return normalizePreviewOutcome(await fn(input));
  } catch {
    return ipcFailure();
  }
}

/** 调主进程保存到本机（原生保存对话框在主进程）。 */
export async function saveSessionArtifact(
  input: ArtifactActionInput,
): Promise<ArtifactSaveOutcome> {
  const fn = bridgeFn('employeeArtifactSave');
  if (!fn) return failure('bridge_missing');
  try {
    return normalizeSaveOutcome(await fn(input));
  } catch {
    return ipcFailure();
  }
}
