/**
 * C2/C14 员工会话产物本机保存/预览/定位 —— main 侧 IPC 编排（3 个字面量 channel）。
 *
 *   acfConsole:employeeArtifactPreview  预览（acfFetch 取 preview JSON，仅 text/* 展示）
 *   acfConsole:employeeArtifactSave     保存到本机（流式下载 → 临时文件 → 原生 dialog → 单次 rename）
 *   acfConsole:employeeArtifactReveal   在本机定位（C14：只认本进程内成功保存过的标识组合）
 *
 * 安全纪律：
 *  1. 走 acf-console 既有登录态（auth.getActiveContext / refreshAccessToken 单飞），
 *     渲染层永远不接触 token；请求 URL 只由 ConfigStore.adminApiUrl + 后端固定
 *     路由拼出，入参（executionId/name）过 employee-artifact-pure 的白名单。
 *  2. 归属（本人 / 403）由后端 assertArtifactReadable 收窄；本层不绕过、不降级。
 *  3. 保存路径**只能**来自 dialog.showSaveDialog 的 filePath；defaultPath 只是
 *     建议（来自 artifact.name）。临时文件同目录、末尾单次 rename（原子）。
 *  4. 大小上限 50MB：content-length 预判 + 流式累计双重把关；超限即中止、
 *     清理临时文件、**不弹对话框、不写任何最终文件**。
 *  5. 用户取消 = 正常结果 {ok:true,status:'cancelled'}，临时文件随即删除。
 *  6. 失败一律结构化 {ok:false,code,error}，error 是人话短句（无堆栈、无 token）。
 *  7. C14 定位（reveal）**只**接受本进程内成功保存过的 {sessionId,executionId,name}
 *     组合（内存白名单，见 employee-artifact-reveal-pure.ts）；渲染层永远不传路径，
 *     未命中/非法一律 {ok:false,code:'not_saved'}，重启后白名单清空属预期。
 *
 * IPC 包络（与 acf-console 其他 channel 同形，preload invokeAcfConsole 可原样过）：
 *   { ok: true, data: <ArtifactPreviewOutcome | ArtifactSaveOutcome | ArtifactRevealOutcome> }
 *   | { ok: false, error: string }   // 仅 handler 层意外异常
 */
import { randomBytes } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import { copyFile, mkdtemp, open, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { dialog, shell } from 'electron';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import { getActiveContext, refreshAccessToken } from './auth';
import { acfFetch, buildAcfUrl, sanitizeText } from './client';
import { getAcfFetchImpl } from './deps';
import {
  ARTIFACT_PREVIEW_MAX_BYTES,
  ARTIFACT_SAVE_MAX_BYTES,
  artifactDownloadPath,
  artifactFailure,
  artifactPreviewPath,
  artifactSaveCancelled,
  artifactSaveSaved,
  artifactTooLargeMessage,
  classifyHttpFailure,
  clampPreviewMaxBytes,
  exceedsArtifactLimit,
  isOverArtifactLimit,
  parseArtifactRef,
  parseContentLength,
  previewOutcomeFromPayload,
  siblingTempPath,
  suggestArtifactFilename,
  validateSaveTargetPath,
  type ArtifactFailure,
  type ArtifactPreviewOutcome,
  type ArtifactRef,
  type ArtifactSaveOutcome,
} from './employee-artifact-pure';
import {
  createSavedArtifactRegistry,
  type ArtifactRevealOutcome,
  type SavedArtifactEntry,
} from './employee-artifact-reveal-pure';
import type { AcfContext } from './types';

/** channel 名保持字面量（禁通用 call 转发）；preload 同名方法一一对应。 */
export const EMPLOYEE_ARTIFACT_CHANNELS = {
  preview: 'acfConsole:employeeArtifactPreview',
  save: 'acfConsole:employeeArtifactSave',
  reveal: 'acfConsole:employeeArtifactReveal',
} as const;

/** 下载流的总时限（50MB 也可能慢，给足 5 分钟）。 */
const ARTIFACT_DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
const ARTIFACT_PREVIEW_TIMEOUT_MS = 30_000;

export interface EmployeeArtifactDeps {
  getContext?: () => AcfContext | null;
  refresh?: (ctx: AcfContext) => Promise<string | null>;
  fetchImpl?: typeof fetch;
  showSaveDialog?: (options: {
    title: string;
    defaultPath: string;
  }) => Promise<{ canceled: boolean; filePath?: string }>;
  tempRoot?: () => string;
  nonce?: () => string;
  /** selftest 用：把 50MB 上限收小，免得测试写半个 GB。 */
  maxBytes?: number;
  previewMaxBytes?: number;
  previewMaxChars?: number;
}

function errText(err: unknown): string {
  return sanitizeText(err instanceof Error ? err.message : String(err)).slice(0, 200);
}

const DISK_ERROR_CODES = new Set(['ENOSPC', 'EACCES', 'EPERM', 'EROFS', 'EDQUOT', 'EMFILE', 'ENFILE', 'EIO']);

function isDiskError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && DISK_ERROR_CODES.has(code);
}

function defaultNonce(): string {
  return randomBytes(8).toString('hex');
}

async function defaultShowSaveDialog(options: {
  title: string;
  defaultPath: string;
}): Promise<{ canceled: boolean; filePath?: string }> {
  const res = await dialog.showSaveDialog({
    title: options.title,
    defaultPath: options.defaultPath,
    properties: ['createDirectory', 'showOverwriteConfirmation'],
  });
  return { canceled: res.canceled, filePath: res.filePath || undefined };
}

/** 错误响应体里抽一句人话（最多 200 字）；非 JSON / 读失败 → 空串。 */
async function readErrorDetail(res: Response): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return '';
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>;
        const m = rec.message;
        if (typeof m === 'string' && m.trim()) return sanitizeText(m).trim().slice(0, 200);
        if (Array.isArray(m) && m.length) {
          return sanitizeText(m.map(String).join('; ')).trim().slice(0, 200);
        }
        if (typeof rec.error === 'string' && rec.error.trim()) {
          return sanitizeText(rec.error).trim().slice(0, 200);
        }
      }
    } catch {
      /* 非 JSON：忽略 detail，按状态码给固定文案 */
    }
    return '';
  } catch {
    return '';
  }
}

async function discardBody(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    /* 已关闭 */
  }
}

// ── 预览 ────────────────────────────────────────────────────────────────────

/**
 * 预览：acfFetch 取 preview JSON（后端已按 maxBytes 有界读、UTF-8 安全截断）。
 * 仅 content 为字符串才展示；图片/二进制返回 {ok:false,code:'not_text'}。
 * 返回 {ok:true,text,truncated,mime,sizeBytes} | {ok:false,code,error}。
 */
export async function employeeArtifactPreview(
  input: unknown,
  deps: EmployeeArtifactDeps = {},
): Promise<ArtifactPreviewOutcome> {
  const parsed = parseArtifactRef(input);
  if (!parsed.ok) return artifactFailure('invalid', parsed.error);
  const ref = parsed.ref;

  const ctx = (deps.getContext ?? getActiveContext)();
  if (!ctx) return artifactFailure('not_logged_in', '尚未登录中台，请先到「连接中台」登录');

  const cap = clampPreviewMaxBytes(deps.previewMaxBytes ?? ARTIFACT_PREVIEW_MAX_BYTES);
  const requestPath = artifactPreviewPath(ref.executionId, ref.name, cap);
  try {
    const res = await acfFetch<unknown>(ctx.baseUrl, requestPath, {
      token: ctx.accessToken,
      fetchImpl: deps.fetchImpl ?? getAcfFetchImpl(),
      onUnauthorized: () => (deps.refresh ?? refreshAccessToken)(ctx),
      timeoutMs: ARTIFACT_PREVIEW_TIMEOUT_MS,
    });
    if (!res.ok) {
      if (res.unauthorized) return artifactFailure('unauthorized', '登录态已失效，请重新登录后再试');
      return classifyHttpFailure(res.status, res.error);
    }
    return previewOutcomeFromPayload(res.data, { maxChars: deps.previewMaxChars });
  } catch (err) {
    return artifactFailure('network', `预览失败：${errText(err) || '未知错误'}`);
  }
}

// ── 在本机定位（C14） ───────────────────────────────────────────────────────

/**
 * 本进程内成功保存过的绝对路径（内存白名单）。
 *
 * 唯一写入点是 employeeArtifactSave 在**最终 rename 成功之后**的那一行；
 * 读取点只有 revealSavedEmployeeArtifact。渲染层 / 其它 channel 都拿不到它。
 */
const savedArtifacts = createSavedArtifactRegistry();

export interface EmployeeArtifactRevealDeps {
  /** selftest 用：替换真正的 shell.showItemInFolder。 */
  showItemInFolder?: (filePath: string) => void;
}

/**
 * C14：在文件管理器中定位「本次保存过的」产物。
 *
 * 入参形状与 save 完全相同（{sessionId?, executionId, name}），**没有** path 字段：
 * 主进程按这组标识查内存白名单，命中才 shell.showItemInFolder，未命中/非法一律
 * {ok:false,code:'not_saved'}。绝不接受渲染层传任意路径。
 */
export async function revealSavedEmployeeArtifact(
  input: unknown,
  deps: EmployeeArtifactRevealDeps = {},
): Promise<ArtifactRevealOutcome> {
  const hit = savedArtifacts.lookup(input);
  if (!hit.ok) return hit;
  try {
    if (deps.showItemInFolder) deps.showItemInFolder(hit.filePath);
    else shell.showItemInFolder(hit.filePath);
  } catch {
    return { ok: false, code: 'not_saved', error: '在文件管理器中定位失败，请重试或重新保存' };
  }
  return { ok: true, revealed: true };
}

// ── 保存到本机 ──────────────────────────────────────────────────────────────

interface DownloadSuccess {
  ok: true;
  tempDir: string;
  tempPath: string;
  bytes: number;
}

interface DownloadFailure {
  ok: false;
  failure: ArtifactFailure;
}

/**
 * 流式下载到私有临时目录（os.tmpdir()/acf-artifact-XXXX/download.part）。
 * 只在这条路上使用 fetchImpl + Bearer + 401 刷新一次（与 acfFetch 同一
 * 登录态与重试语义，但 acfFetch 会 res.text() 整包缓冲，不能用于 50MB 流）。
 */
async function downloadArtifactToTemp(params: {
  ctx: AcfContext;
  ref: ArtifactRef;
  maxBytes: number;
  deps: EmployeeArtifactDeps;
}): Promise<DownloadSuccess | DownloadFailure> {
  const { ctx, ref, maxBytes, deps } = params;
  const fetchImpl = deps.fetchImpl ?? getAcfFetchImpl();

  let url: string;
  try {
    url = buildAcfUrl(ctx.baseUrl, artifactDownloadPath(ref.executionId, ref.name));
  } catch {
    return { ok: false, failure: artifactFailure('invalid', '中台地址未配置或请求路径非法') };
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ARTIFACT_DOWNLOAD_TIMEOUT_MS);
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    (timer as { unref?: () => void }).unref?.();
  }

  let tempDir: string | null = null;
  let handle: FileHandle | null = null;
  let keepTemp = false;

  try {
    const call = (token: string): Promise<Response> =>
      fetchImpl(url, {
        method: 'GET',
        headers: { authorization: `Bearer ${token}`, accept: '*/*' },
        signal: controller.signal,
      });

    let res: Response;
    try {
      res = await call(ctx.accessToken);
      if (res.status === 401) {
        await discardBody(res);
        let fresh: string | null = null;
        try {
          fresh = await (deps.refresh ?? refreshAccessToken)(ctx);
        } catch {
          fresh = null;
        }
        if (!fresh) {
          return {
            ok: false,
            failure: artifactFailure('unauthorized', '登录态已失效，请重新登录后再试'),
          };
        }
        res = await call(fresh);
      }
    } catch (err) {
      if (timedOut) {
        return { ok: false, failure: artifactFailure('network', '下载超时，已中止（未写入任何文件）') };
      }
      return { ok: false, failure: artifactFailure('network', `下载失败：${errText(err) || '网络请求失败'}`) };
    }

    if (!res.ok) {
      const detail = await readErrorDetail(res);
      return { ok: false, failure: classifyHttpFailure(res.status, detail) };
    }

    const declared = parseContentLength(res.headers?.get?.('content-length'));
    if (declared !== null && declared > maxBytes) {
      await discardBody(res);
      return { ok: false, failure: artifactFailure('too_large', artifactTooLargeMessage(maxBytes)) };
    }
    if (!res.body) {
      return { ok: false, failure: artifactFailure('network', '下载响应没有内容') };
    }

    const root = (deps.tempRoot ?? tmpdir)();
    tempDir = await mkdtemp(path.join(root, 'acf-artifact-'));
    const tempPath = path.join(tempDir, 'download.part');
    handle = await open(tempPath, 'w');

    const reader = res.body.getReader();
    let received = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        const value = chunk.value;
        if (!value || value.byteLength === 0) continue;
        received += value.byteLength;
        if (isOverArtifactLimit(received, maxBytes)) {
          try {
            await reader.cancel();
          } catch {
            /* 已中断 */
          }
          return { ok: false, failure: artifactFailure('too_large', artifactTooLargeMessage(maxBytes)) };
        }
        await handle.write(value);
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        /* 已读完 / 已中断 */
      }
    }
    await handle.close();
    handle = null;
    keepTemp = true;
    return { ok: true, tempDir, tempPath, bytes: received };
  } catch (err) {
    if (timedOut) {
      return { ok: false, failure: artifactFailure('network', '下载超时，已中止（未写入任何文件）') };
    }
    if (isDiskError(err)) {
      return { ok: false, failure: artifactFailure('write_failed', `写入临时文件失败：${errText(err)}`) };
    }
    return { ok: false, failure: artifactFailure('network', `下载失败：${errText(err) || '未知错误'}`) };
  } finally {
    clearTimeout(timer);
    if (handle) {
      try {
        await handle.close();
      } catch {
        /* 已关闭 */
      }
    }
    if (!keepTemp && tempDir) {
      try {
        await rm(tempDir, { recursive: true, force: true });
      } catch {
        /* best-effort 清理；临时目录在 os.tmpdir() 下 */
      }
    }
  }
}

/**
 * 保存到本机：
 *   流式下载 → 私有临时文件（os.tmpdir()）
 *   → dialog.showSaveDialog（defaultPath=artifact.name 的建议名；取消=不落文件）
 *   → 在**用户所选目录**写同目录临时文件 → 单次 rename 到用户所选路径
 *   → 清理下载临时目录。
 * 返回值：{ok:true,status:'saved',fileName,bytes} | {ok:true,status:'cancelled'}
 *         | {ok:false,code,error}
 */
export async function employeeArtifactSave(
  input: unknown,
  deps: EmployeeArtifactDeps = {},
): Promise<ArtifactSaveOutcome> {
  const parsed = parseArtifactRef(input);
  if (!parsed.ok) return artifactFailure('invalid', parsed.error);
  const ref = parsed.ref;
  const maxBytes =
    typeof deps.maxBytes === 'number' && deps.maxBytes > 0 ? deps.maxBytes : ARTIFACT_SAVE_MAX_BYTES;
  if (exceedsArtifactLimit(ref.sizeBytes, maxBytes)) {
    return artifactFailure('too_large', artifactTooLargeMessage(maxBytes));
  }

  const ctx = (deps.getContext ?? getActiveContext)();
  if (!ctx) return artifactFailure('not_logged_in', '尚未登录中台，请先到「连接中台」登录');

  const downloaded = await downloadArtifactToTemp({ ctx, ref, maxBytes, deps });
  if (!downloaded.ok) return downloaded.failure;

  try {
    let chosen: { canceled: boolean; filePath?: string };
    try {
      chosen = await (deps.showSaveDialog ?? defaultShowSaveDialog)({
        title: '保存产物到本机',
        defaultPath: suggestArtifactFilename(ref.name),
      });
    } catch {
      return artifactFailure('unknown', '保存对话框打开失败，未写入任何文件');
    }
    if (!chosen || chosen.canceled || !chosen.filePath) return artifactSaveCancelled();

    const target = validateSaveTargetPath(chosen.filePath);
    if (!target.ok) {
      return artifactFailure('invalid_target', `${target.error}，未写入任何文件`);
    }

    const tempPath = siblingTempPath(target.path, (deps.nonce ?? defaultNonce)());
    try {
      // 同目录临时文件 → 单次 rename（同分区原子替换：不会留下半份文件）。
      await copyFile(downloaded.tempPath, tempPath);
      await rename(tempPath, target.path);
    } catch (err) {
      try {
        await rm(tempPath, { force: true });
      } catch {
        /* 清理失败不掩盖原始错误 */
      }
      return artifactFailure('write_failed', `写入本机文件失败：${errText(err) || '未知错误'}`);
    }
    // C14：只有真正落盘成功（rename 之后）才进内存白名单——渲染层之后能「定位」
    // 的前提就是这一步；失败/取消路径绝不登记。
    savedArtifacts.remember({
      sessionId: ref.sessionId,
      executionId: ref.executionId,
      name: ref.name,
      filePath: target.path,
    } satisfies SavedArtifactEntry);
    return artifactSaveSaved(path.basename(target.path), downloaded.bytes);
  } finally {
    try {
      await rm(downloaded.tempDir, { recursive: true, force: true });
    } catch {
      /* best-effort 清理 */
    }
  }
}

// ── IPC 注册（由 ipc.ts 的 registerAcfConsoleIpcHandlers 末尾调用） ────────────

type ArtifactEnvelope<T> = { ok: true; data: T } | { ok: false; error: string };

async function envelope<T>(fn: () => Promise<T>): Promise<ArtifactEnvelope<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    return { ok: false, error: errText(err) || 'artifact_failed' };
  }
}

/**
 * 注册 3 个 employee artifact channel（复用 ipc.ts 里已包好 sender 闸的 acfIpc）。
 * 调用点：registerAcfConsoleIpcHandlers() 末尾，
 *   registerEmployeeArtifactIpcHandlers(acfIpc);
 */
export function registerEmployeeArtifactIpcHandlers(acfIpc: GuardedIpcMain): void {
  acfIpc.handle(EMPLOYEE_ARTIFACT_CHANNELS.preview, (_event, input: unknown) =>
    envelope(() => employeeArtifactPreview(input)),
  );
  acfIpc.handle(EMPLOYEE_ARTIFACT_CHANNELS.save, (_event, input: unknown) =>
    envelope(() => employeeArtifactSave(input)),
  );
  acfIpc.handle(EMPLOYEE_ARTIFACT_CHANNELS.reveal, (_event, input: unknown) =>
    envelope(() => revealSavedEmployeeArtifact(input)),
  );
}
