import { client } from './client';
import { sanitizeExportFilename } from './tasks';
import type { components } from '../types/generated/api-types';
import { parsePageResponse, type PageEnvelope } from './pagination';

/**
 * P1-3：GET /artifacts 索引行（契约派生类型，与 openapi ExecutionArtifactRowDto 对齐；
 * 后端 DTO 改动时随 `gen:api-types` 同步）。
 */
export type ArtifactRow = components['schemas']['ExecutionArtifactRowDto'];

/**
 * GET /artifacts 查询参数。后端支持：page / pageSize / applicationId / taskId /
 * q（文件名关键字）/ from / to（createdAt 闭区间，ISO-8601）/ ext（扩展名白名单）。
 */
export interface ArtifactIndexQuery {
  page?: number;
  pageSize?: number;
  applicationId?: string;
  taskId?: string;
  /** 文件名关键字（name ILIKE 模糊匹配，trim 后空串视为未传）。 */
  q?: string;
  /** createdAt >= 该 ISO-8601 时刻（闭区间起点）。 */
  from?: string;
  /** createdAt <= 该 ISO-8601 时刻（闭区间终点）。 */
  to?: string;
  /** 扩展名（小写、不带点；后端白名单外 400）。 */
  ext?: string;
}

/**
 * FEAT-05（UI 半场）：执行产物（artifact）清单条目。
 *
 * 与 admin-api `modules/task/entities/task-execution.entity.ts` 的
 * `ExecutionArtifact` 对齐——执行器在任务工作目录 `artifacts/` 收集文件，
 * 终态回调随清单（name/size/sha256）上报，字节单独 PUT 上传，清单落库到
 * `task_executions.artifacts`（jsonb）。此处仅供管理台读取展示与下载，
 * 不重复定义到 api/tasks.ts（避免与并行会话 CORE-02 的足迹冲突）。
 */
export interface ExecutionArtifact {
  name: string;
  size: number;
  sha256: string;
}

/** 有界产物预览响应（对齐后端 ArtifactPreviewResponseDto；generated 类型可能滞后）。 */
export type ArtifactPreview = components['schemas']['ArtifactPreviewResponseDto'];

/** 有界产物预览默认上限（后端默认 64 KiB，允许 1024..262144）。 */
export const ARTIFACT_PREVIEW_MAX_BYTES = 65_536;

/**
 * 下载在途去重（模块级同步闸门）：页面表格/移动卡片走 ArtifactsPage 的
 * `runArtifactDownload`，但预览 Modal 与 ArtifactsList 直接调用本 API。只在页面层
 * 放 Set 覆盖不了这些入口：预览里点下载 → 关闭弹窗 → 再点行内下载，同一产物会
 * 发两次 GET、落两次文件。把闸门下沉到 API 层，按 `execId + name` 复用同一个
 * Promise；成功/失败都在 finally 释放。返回同一个 Promise 意味着所有调用方
 * 看到的完成/失败语义一致，不会出现「第二次调用假装成功但没下载」。
 */
const inFlightArtifactDownloads = new Map<string, Promise<void>>();

async function downloadArtifactBlob(execId: string, name: string): Promise<void> {
  const blob = await client.get<Blob>(
    `/tasks/executions/${execId}/artifacts/${encodeURIComponent(name)}`,
    { responseType: 'blob' },
  );
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  // 产物名来自执行回调清单（后端视为不可信文件名），objectURL 下载下浏览器
  // 不读 Content-Disposition，故在此净化路径分隔符与 C0 控制字符。
  a.download = sanitizeExportFilename(name) || 'artifact';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export const artifactsApi = {
  /**
   * 读取某次执行的产物清单
   * （GET /tasks/executions/:execId/artifacts，管理台 JWT 守卫）。
   * 返回裸数组 [{ name, size, sha256 }]（client 响应拦截器已剥信封）。
   */
  listArtifacts: (execId: string, signal?: AbortSignal) =>
    signal
      ? client.get<ExecutionArtifact[]>(
          `/tasks/executions/${execId}/artifacts`,
          { signal },
        ) as Promise<ExecutionArtifact[]>
      : client.get<ExecutionArtifact[]>(
          `/tasks/executions/${execId}/artifacts`,
        ) as Promise<ExecutionArtifact[]>,

  /**
   * 下载单个产物并触发浏览器保存
   * （GET /tasks/executions/:execId/artifacts/:name）。
   *
   * ⚠️ 下载端点位于全局 JwtAuthGuard 之后、且 JWT 仅从 Authorization 头提取，
   * `<a href>` 直链无法携带鉴权头（会 401），因此用 axios blob 请求 + objectURL
   * 触发保存——与 api/executor-packages.ts 的 download() 同一写法。
   *
   * 并发/连点去重见模块级 `inFlightArtifactDownloads`：同一 `execId + name`
   * 在途时复用同一 Promise（页面按钮、预览 Modal、ArtifactsList 共用）。
   */
  downloadArtifact: (execId: string, name: string): Promise<void> => {
    const key = `${execId}\u0000${name}`;
    const existing = inFlightArtifactDownloads.get(key);
    if (existing) return existing;
    const task = downloadArtifactBlob(execId, name).finally(() => {
      inFlightArtifactDownloads.delete(key);
    });
    inFlightArtifactDownloads.set(key, task);
    return task;
  },

  /**
   * P1-3：跨执行产物索引（GET /artifacts，ADMIN-only）。
   *
   * 契约事实：返回 `paginate()` 分页信封（list/items/total/page/pageSize/totalPages），
   * `total` 是**过滤后**总数；query 支持 applicationId / taskId / q / from / to / ext
   * 组合过滤，全部在 execution_artifacts 索引表上生效。
   */
  listIndex: async (query: ArtifactIndexQuery, signal?: AbortSignal): Promise<PageEnvelope<ArtifactRow>> => {
    const body: unknown = await client.get('/artifacts', { params: query, signal });
    return parsePageResponse<ArtifactRow>(body, { module: 'artifacts.listIndex', endpoint: '/artifacts' });
  },

  previewArtifact: (
    execId: string,
    name: string,
    maxBytes: number = ARTIFACT_PREVIEW_MAX_BYTES,
    signal?: AbortSignal,
  ) =>
    client.get<ArtifactPreview>(
      `/tasks/executions/${execId}/artifacts/${encodeURIComponent(name)}/preview`,
      { params: { maxBytes }, signal },
    ) as Promise<ArtifactPreview>,

  /**
   * 取产物原始字节（预览用；与 downloadArtifact 同一下载端点，区别是不触发保存、
   * 由调用方持有 objectURL 并在关闭时 revoke）。
   */
  fetchBlob: (execId: string, name: string, signal?: AbortSignal) =>
    client.get<Blob>(
      `/tasks/executions/${execId}/artifacts/${encodeURIComponent(name)}`,
      { responseType: 'blob', signal },
    ),
};

// Named exports for convenience（对齐 executor-packages.ts 的导出风格）
export const listArtifacts = (execId: string, signal?: AbortSignal) =>
  artifactsApi.listArtifacts(execId, signal);
export const downloadArtifact = (execId: string, name: string) =>
  artifactsApi.downloadArtifact(execId, name);
