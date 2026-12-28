/**
 * C2 员工会话产物本机保存/预览 —— 主进程侧**纯逻辑**（无 electron / 无 fs / 无网络）。
 *
 * 拆出来的目的只有一个：把「文件名/路径验证」「限额判断」「取消/失败结果」
 * 这些安全判定做成无副作用的纯函数，selftest 可以直接逐条断言，不必起
 * Electron / 真网 / 真 dialog。真正会碰磁盘与 dialog 的编排在
 * employee-artifact-ipc.ts。
 *
 * 契约（与 admin-api artifacts.controller 对齐）：
 *  - 预览 GET /api/tasks/executions/:execId/artifacts/:name/preview?maxBytes=N
 *    → {name,mimeType,size,truncated,kind:'text'|'image'|'binary',content:string|null}
 *    仅 kind==='text' 且 content 为字符串时才展示；二进制/图片给 not_text。
 *  - 下载 GET /api/tasks/executions/:execId/artifacts/:name（流式）
 *  - 归属（本人 / 403）由后端 assertArtifactReadable 收窄；本层只做形状白名单。
 */
import * as path from 'node:path';

/** 保存到本机的硬上限（50MB）：超限中止，绝不落半份文件。 */
export const ARTIFACT_SAVE_MAX_BYTES = 50 * 1024 * 1024;
/** 后端 ArtifactPreviewQueryDto 允许的上限（262144）。 */
export const ARTIFACT_PREVIEW_MAX_BYTES = 262_144;
export const ARTIFACT_PREVIEW_MIN_MAX_BYTES = 1_024;
/** 主进程再兜一层字符数上限（后端已按字节截断，这里是展示面保险）。 */
export const ARTIFACT_PREVIEW_MAX_CHARS = 120_000;
export const ARTIFACT_NAME_MAX_CHARS = 255;

/** 与后端 SAFE_ARTIFACT_NAME_RE 同源：裸文件名、字母数字起头、只含 ._- */
const ARTIFACT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;
const UUID_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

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
  | 'unknown';

export interface ArtifactFailure {
  ok: false;
  code: ArtifactFailureCode;
  error: string;
}

export function artifactFailure(code: ArtifactFailureCode, error: string): ArtifactFailure {
  return { ok: false, code, error };
}

export function formatByteLimit(maxBytes: number): string {
  if (maxBytes >= 1024 * 1024) return `${Math.round(maxBytes / (1024 * 1024))} MB`;
  if (maxBytes >= 1024) return `${Math.round(maxBytes / 1024)} KB`;
  return `${maxBytes} B`;
}

export function artifactTooLargeMessage(maxBytes: number): string {
  return `产物超过 ${formatByteLimit(maxBytes)} 上限，已中止保存`;
}

// ── 文件名 / 请求形状白名单 ────────────────────────────────────────────────

export type ArtifactNameProblem =
  | 'not_string'
  | 'empty'
  | 'too_long'
  | 'nul'
  | 'separator'
  | 'control'
  | 'traversal'
  | 'shape';

export type ArtifactNameCheck =
  | { ok: true; name: string }
  | { ok: false; reason: ArtifactNameProblem };

/**
 * 裸文件名白名单（唯一判据，保存与预览共用）：
 *  - 字符串、非空、≤255；
 *  - 不含 `/` `\` 与 NUL / 控制字符（绝不可能是路径）；
 *  - 不含 `..`（防穿越，连 `a..b` 也拒）；
 *  - 首字符字母数字，其余仅 `._-`（与后端 SAFE_ARTIFACT_NAME_RE 对齐）；
 *  - 扩展名原样保留（本函数从不改写名字）。
 */
export function validateArtifactName(raw: unknown): ArtifactNameCheck {
  if (typeof raw !== 'string') return { ok: false, reason: 'not_string' };
  if (raw.length === 0) return { ok: false, reason: 'empty' };
  if (raw.length > ARTIFACT_NAME_MAX_CHARS) return { ok: false, reason: 'too_long' };
  if (raw.includes('\u0000')) return { ok: false, reason: 'nul' };
  if (raw.includes('/') || raw.includes('\\')) return { ok: false, reason: 'separator' };
  // eslint-disable-next-line no-control-regex -- 显式拒绝控制字符（含 \r\n\t）
  if (/[\u0000-\u001f\u007f]/.test(raw)) return { ok: false, reason: 'control' };
  if (raw === '.' || raw === '..' || raw.includes('..')) return { ok: false, reason: 'traversal' };
  if (raw.trim() !== raw) return { ok: false, reason: 'shape' };
  if (!ARTIFACT_NAME_RE.test(raw)) return { ok: false, reason: 'shape' };
  return { ok: true, name: raw };
}

export function isArtifactUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/**
 * 默认建议文件名（只进 dialog 的 defaultPath，**永远不是**写入路径）：
 * 合法产物名原样用（扩展名保留）；非法名做保守消毒后回落 `artifact.bin`。
 */
export function suggestArtifactFilename(raw: unknown): string {
  const check = validateArtifactName(raw);
  if (check.ok) return check.name;
  if (typeof raw !== 'string') return 'artifact.bin';
  const base = raw.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? '';
  const cleaned = base
    // eslint-disable-next-line no-control-regex -- 消毒时剥掉控制字符
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\.\.+/g, '.')
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/^[^A-Za-z0-9]+/, '')
    .slice(0, 200);
  return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : 'artifact.bin';
}

export interface ArtifactRef {
  /** 仅作诊断/审计用；下载 URL 由 executionId + name 决定。 */
  sessionId: string;
  executionId: string;
  name: string;
  sizeBytes: number | null;
}

export type ArtifactRefParse =
  | { ok: true; ref: ArtifactRef }
  | { ok: false; code: 'invalid'; error: string };

/** IPC 入参白名单：executionId 必须 UUID 形状；name 过 validateArtifactName。 */
export function parseArtifactRef(input: unknown): ArtifactRefParse {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, code: 'invalid', error: '产物参数非法' };
  }
  const v = input as Record<string, unknown>;
  const executionId = typeof v.executionId === 'string' ? v.executionId.trim() : '';
  if (!isArtifactUuid(executionId)) {
    return { ok: false, code: 'invalid', error: '产物所属执行 ID 非法' };
  }
  const name = validateArtifactName(v.name);
  if (!name.ok) return { ok: false, code: 'invalid', error: '产物文件名不合法，已拒绝该操作' };
  let sessionId = '';
  if (v.sessionId !== undefined && v.sessionId !== null && v.sessionId !== '') {
    if (!isArtifactUuid(v.sessionId)) {
      return { ok: false, code: 'invalid', error: '会话 ID 非法' };
    }
    sessionId = v.sessionId;
  }
  const sizeBytes =
    typeof v.sizeBytes === 'number' && Number.isFinite(v.sizeBytes) && v.sizeBytes >= 0
      ? v.sizeBytes
      : null;
  return { ok: true, ref: { sessionId, executionId, name: name.name, sizeBytes } };
}

// ── 后端 URL（与 employee-desk-read.service.toArtifactItem 的 downloadUrl 同形） ──

export function artifactDownloadPath(executionId: string, name: string): string {
  return `/api/tasks/executions/${encodeURIComponent(executionId)}/artifacts/${encodeURIComponent(name)}`;
}

export function clampPreviewMaxBytes(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ARTIFACT_PREVIEW_MAX_BYTES;
  const n = Math.trunc(value);
  return Math.min(ARTIFACT_PREVIEW_MAX_BYTES, Math.max(ARTIFACT_PREVIEW_MIN_MAX_BYTES, n));
}

export function artifactPreviewPath(
  executionId: string,
  name: string,
  maxBytes: number = ARTIFACT_PREVIEW_MAX_BYTES,
): string {
  const cap = clampPreviewMaxBytes(maxBytes);
  return `${artifactDownloadPath(executionId, name)}/preview?maxBytes=${cap}`;
}

// ── 限额 ────────────────────────────────────────────────────────────────────

/** 已知 size（列表 DTO 的 size）超上限 → 不发请求直接拒。未知（null）不拦。 */
export function exceedsArtifactLimit(
  sizeBytes: number | null | undefined,
  maxBytes: number = ARTIFACT_SAVE_MAX_BYTES,
): boolean {
  return typeof sizeBytes === 'number' && Number.isFinite(sizeBytes) && sizeBytes > maxBytes;
}

/** 流式累计字节数是否已越界（> 上限）。 */
export function isOverArtifactLimit(receivedBytes: number, maxBytes: number): boolean {
  return receivedBytes > maxBytes;
}

/** content-length 头解析：非有限/负数 → null（无法预判，交给流式计数兜底）。 */
export function parseContentLength(header: unknown): number | null {
  if (typeof header === 'number') return Number.isFinite(header) && header >= 0 ? header : null;
  if (typeof header !== 'string' || header.trim() === '') return null;
  const n = Number(header);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

// ── 预览结果归一 ────────────────────────────────────────────────────────────

export type ArtifactPreviewOutcome =
  | { ok: true; text: string; truncated: boolean; mime: string; sizeBytes: number }
  | ArtifactFailure;

/** 按码点安全截断（不拆代理对）；超限即 truncated=true。 */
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
  if (code >= 0xd800 && code <= 0xdbff) cut -= 1; // 高代理项后不能断
  return { text: text.slice(0, cut), truncated: true }; // mutation-residue-ok: 由输入长度或数据可用性推导的契约字段，非钉死常量
}

/**
 * 后端 preview DTO → {ok,text,truncated,mime}。
 * 只有 content 是字符串才展示；`kind` 为 image/binary 或 content=null → not_text。
 */
export function previewOutcomeFromPayload(
  payload: unknown,
  opts: { maxChars?: number } = {},
): ArtifactPreviewOutcome {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    return artifactFailure('invalid', '中台返回的预览数据形状异常');
  }
  const p = payload as Record<string, unknown>;
  const mime = typeof p.mimeType === 'string' && p.mimeType ? p.mimeType : 'application/octet-stream';
  const sizeBytes = typeof p.size === 'number' && Number.isFinite(p.size) ? p.size : 0;
  const content = p.content;
  if (typeof content !== 'string') {
    if (content === null) {
      return artifactFailure(
        'not_text',
        '该产物不是文本文件，暂不支持在线预览；可「保存到本机」后用其它应用打开',
      );
    }
    return artifactFailure('invalid', '中台返回的预览数据形状异常');
  }
  const clipped = clipPreviewText(content, opts.maxChars ?? ARTIFACT_PREVIEW_MAX_CHARS);
  return {
    ok: true,
    text: clipped.text,
    truncated: p.truncated === true || clipped.truncated,
    mime,
    sizeBytes,
  };
}

// ── HTTP 状态 → 人话失败 ────────────────────────────────────────────────────

function cleanDetail(detail: unknown): string {
  if (typeof detail !== 'string') return '';
  return detail.replace(/\s+/g, ' ').trim().slice(0, 160);
}

/**
 * 状态码 → 用户可理解文案。**从不**透传堆栈/原始 Error.message：
 * 只认状态码；0 是 acfFetch 的网络/超时归类（detail 是我们自己的短句）。
 */
export function classifyHttpFailure(status: number, detail?: string): ArtifactFailure {
  if (status === 401) return artifactFailure('unauthorized', '登录态已失效，请重新登录后再试');
  if (status === 403) {
    return artifactFailure('forbidden', '无权访问该产物：它可能不属于当前账号，或授权已失效');
  }
  if (status === 404) return artifactFailure('not_found', '产物不存在，可能已被清理');
  if (status === 400) return artifactFailure('invalid', '中台拒绝了该请求：产物名或执行 ID 不合法');
  if (status === 413) return artifactFailure('too_large', '产物超过大小上限，无法保存到本机');
  if (status >= 500) {
    return artifactFailure('server', `中台服务暂时不可用（HTTP ${status}），请稍后再试`);
  }
  if (status === 0) {
    const d = cleanDetail(detail);
    return artifactFailure('network', d || '网络请求失败，请检查与中台的连接');
  }
  const d = cleanDetail(detail);
  return artifactFailure('network', `请求失败（HTTP ${status}）${d ? `：${d}` : ''}`);
}

// ── 保存目标路径 / 同目录临时文件 ──────────────────────────────────────────

export type SaveTargetCheck =
  | { ok: true; path: string }
  | { ok: false; error: string };

/**
 * 用户经原生 dialog 选出的目标路径校验：必须是非空、绝对、无 NUL、
 * 且有合法 basename。**只有 dialog 返回的 filePath 能到这里**。
 */
export function validateSaveTargetPath(filePath: unknown): SaveTargetCheck {
  if (typeof filePath !== 'string' || filePath.length === 0) {
    return { ok: false, error: '未选择保存位置' };
  }
  if (filePath.length > 4096) return { ok: false, error: '保存路径过长' };
  if (filePath.includes('\u0000')) return { ok: false, error: '保存路径非法' };
  if (!path.isAbsolute(filePath)) return { ok: false, error: '保存路径必须是绝对路径' };
  const base = path.basename(filePath);
  if (!base || base === '.' || base === '..') return { ok: false, error: '保存文件名非法' };
  return { ok: true, path: filePath };
}

/**
 * 与目标**同目录**的临时文件名：`.<basename>.<nonce>.part`。
 * 同分区 rename 原子：要么旧文件，要么完整新文件，绝不出现半份。
 */
export function siblingTempPath(targetPath: string, nonce: string): string {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const stem = base.length > 180 ? base.slice(0, 180) : base;
  const safeNonce = String(nonce).replace(/[^A-Za-z0-9]/g, '').slice(0, 24) || 'tmp';
  return path.join(dir, `.${stem}.${safeNonce}.part`);
}

// ── 保存结果 ────────────────────────────────────────────────────────────────

export type ArtifactSaveOutcome =
  | { ok: true; status: 'saved'; fileName: string; bytes: number }
  | { ok: true; status: 'cancelled' }
  | ArtifactFailure;

/** 用户在原生对话框点取消：正常结果（不是错误），且不落任何最终文件。 */
export function artifactSaveCancelled(): ArtifactSaveOutcome {
  return { ok: true, status: 'cancelled' };
}

export function artifactSaveSaved(fileName: string, bytes: number): ArtifactSaveOutcome {
  return { ok: true, status: 'saved', fileName, bytes };
}
