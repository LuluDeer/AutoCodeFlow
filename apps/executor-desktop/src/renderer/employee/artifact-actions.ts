/**
 * C2 员工会话产物动作（renderer）：可用性判断 / 结果文案 / IPC 响应归一 + 桥调用。
 *
 * 纯函数在前半段（selftest 直接跑，无 React / 无 window）；桥调用在后半段，
 * 走 window.electronAPI.acfConsole.{employeeArtifactPreview,employeeArtifactSave,
 * employeeArtifactReveal}（preload 的 invokeAcfConsole 统一包络 → 这里 unwrap
 * 出 main 的 outcome）。
 *
 * C14（Wave 26）：`revealSavedArtifact` 只传 {sessionId,executionId,name} 这组
 * 标识，**从不传路径** —— 主进程自己保存过的绝对路径只在主进程内存白名单里。
 * C14 的**展示文案**在 UI 层按 code 本地化（artifact-reveal-texts.ts 的
 * describeRevealOutcome），本文件只做归一与 code 传递（不展示主进程 error 文本）。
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

function bridgeFn(
  name: 'employeeArtifactPreview' | 'employeeArtifactSave' | 'employeeArtifactReveal',
): BridgeFn | null {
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

// ── C14：已保存产物的「在本机定位」 ─────────────────────────────────────────

/**
 * 定位入参：与 save 的入参**同一组合**（sessionId / executionId / name）。
 *
 * ⚠️ 故意没有 path / filePath 字段：渲染层永远不知道、也永远不传主进程内存里
 * 记录的绝对路径；主进程只拿这组标识去查白名单（employee-artifact-reveal-pure.ts）。
 * 多一个 path 字段就等于把「任意路径 reveal」的穿越面重新打开。
 */
export interface RevealSavedArtifactInput {
  sessionId?: string;
  executionId: string;
  name: string;
}

export type ArtifactRevealFailureCode =
  | 'not_saved'
  | 'bridge_missing'
  | 'ipc_failed'
  | 'bad_shape'
  | 'unknown';

export interface ArtifactRevealFailure {
  ok: false;
  code: ArtifactRevealFailureCode;
  /** 诊断串（code 或主进程 error），**不用于展示**；UI 文案按 code 本地化。 */
  error: string;
}

export type ArtifactRevealOutcome = { ok: true; revealed: true } | ArtifactRevealFailure;

const REVEAL_CODES = new Set<string>([
  'not_saved',
  'bridge_missing',
  'ipc_failed',
  'bad_shape',
  'unknown',
]);

/** code 归一：不认识的一律 unknown（不把 main 的任意字符串当 code 用）。 */
export function normalizeRevealFailureCode(raw: unknown): ArtifactRevealFailureCode {
  return typeof raw === 'string' && REVEAL_CODES.has(raw)
    ? (raw as ArtifactRevealFailureCode)
    : 'unknown';
}

function revealFailure(code: ArtifactRevealFailureCode, error?: unknown): ArtifactRevealFailure {
  const detail = typeof error === 'string' ? error.trim().slice(0, 200) : '';
  return { ok: false, code, error: detail || code };
}

/**
 * 归一 main 的 reveal outcome（含 preload 包络）：
 * `{ok:true,revealed:true} | {ok:false,code,error}`；坏形状 → bad_shape。
 */
export function normalizeRevealOutcome(raw: unknown): ArtifactRevealOutcome {
  const body = unwrapEnvelope(raw);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return revealFailure('bad_shape');
  const rec = body as Record<string, unknown>;
  if (rec.ok === false) return revealFailure(normalizeRevealFailureCode(rec.code), rec.error);
  if (rec.ok === true && rec.revealed === true) return { ok: true, revealed: true };
  return revealFailure('bad_shape');
}

/** 调主进程「在文件管理器中显示本次已保存的文件」（桥缺失 / 异常都给可理解结果，不抛）。 */
export async function revealSavedArtifact(
  input: RevealSavedArtifactInput,
): Promise<ArtifactRevealOutcome> {
  const fn = bridgeFn('employeeArtifactReveal');
  if (!fn) return revealFailure('bridge_missing');
  try {
    // 只送标识：即使调用方手滑多塞了字段，这里也按白名单形状重建入参。
    return normalizeRevealOutcome(
      await fn({
        sessionId: input?.sessionId,
        executionId: input?.executionId,
        name: input?.name,
      }),
    );
  } catch {
    return revealFailure('ipc_failed');
  }
}
