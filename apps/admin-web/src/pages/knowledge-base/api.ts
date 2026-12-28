/**
 * R40-S4 KB Docs 前端 API 客户端（页面私有）。
 *
 * 后端来源：admin-api/src/modules/knowledge-base（/kb-docs）。
 * client 的 baseURL 已含 `/api`，这里只写相对路径；响应拦截器已拆信封，
 * 返回值就是 data 本体。
 */
import { client } from '../../api/client';
import type {
  CreateKbDocInput,
  KbDoc,
  KbDocExportFormat,
  KbDocListQuery,
  KbDocPage,
  KbDocVersion,
  UpdateKbDocInput,
} from './types';

export const kbDocsApi = {
  /** 分页列表（关键词 / 目录 / 标签 / 可见范围过滤）。 */
  list: (params: KbDocListQuery) =>
    client.get<KbDocPage>('/kb-docs', { params }),

  /** 单篇详情（不可见与不存在统一 404）。 */
  get: (id: string) => client.get<KbDoc>(`/kb-docs/${id}`),

  /** 新建文档。 */
  create: (input: CreateKbDocInput) => client.post<KbDoc>('/kb-docs', input),

  /** 编辑文档（乐观锁 version 冲突返回 409）。 */
  update: (id: string, input: UpdateKbDocInput) =>
    client.patch<KbDoc>(`/kb-docs/${id}`, input),

  /** 软归档（owner 或 ADMIN）。 */
  archive: (id: string) => client.post<KbDoc>(`/kb-docs/${id}/archive`),

  /** 历史版本列表（版本号倒序）。 */
  listVersions: (id: string) =>
    client.get<KbDocVersion[]>(`/kb-docs/${id}/versions`),

  /** 历史版本详情。 */
  getVersion: (id: string, version: number) =>
    client.get<KbDocVersion>(`/kb-docs/${id}/versions/${version}`),

  /** 恢复到指定历史版本（生成新快照，不改写历史）。 */
  restore: (id: string, version: number) =>
    client.post<KbDoc>(`/kb-docs/${id}/restore/${version}`),
};

/** 导出文件名兜底：响应头缺失 / 反代吞掉 Content-Disposition 时使用。 */
const KB_EXPORT_DEFAULT_FILENAMES: Record<KbDocExportFormat, string> = {
  md: 'kb-docs.md',
  json: 'kb-docs.json',
};

/**
 * 读响应头。共享 `client` 的响应拦截器把 AxiosResponse 拆成 data，
 * 头只在 per-request `transformResponse` 里还能看到（与成本事件导出同源）。
 */
function readResponseHeader(
  headers: unknown,
  name: string,
): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined;
  const rec = headers as Record<string, unknown> & {
    get?: (n: string) => unknown;
  };
  if (typeof rec.get === 'function') {
    const viaGet = rec.get(name);
    if (typeof viaGet === 'string' && viaGet) return viaGet;
  }
  const lower = name.toLowerCase();
  for (const key of Object.keys(rec)) {
    if (key.toLowerCase() === lower) {
      const value = rec[key];
      if (typeof value === 'string' && value) return value;
    }
  }
  return undefined;
}

/** Content-Disposition → 文件名（缺省/非法回落固定文件名，绝不拼用户输入）。 */
function parseExportFilename(
  disposition: string | undefined,
  format: KbDocExportFormat,
): string {
  const fallback = KB_EXPORT_DEFAULT_FILENAMES[format];
  if (!disposition) return fallback;
  const utf8 = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(disposition);
  if (utf8) {
    try {
      const decoded = decodeURIComponent(utf8[1].trim().replace(/^"|"$/g, ''));
      if (decoded) return decoded;
    } catch {
      /* 非法百分号编码 → 回落下面普通 filename / 默认名 */
    }
  }
  const plain =
    /filename\s*=\s*"([^"]+)"/i.exec(disposition) ??
    /filename\s*=\s*([^;]+)/i.exec(disposition);
  const name = plain?.[1]?.trim();
  return name || fallback;
}

/**
 * 导出当前调用者可见的知识库文档（GET /kb-docs/export，blob 下载）。
 *
 * 可见性过滤在后端 `kb-doc.service` 读面谓词完成，前端不重新裁剪；
 * `projectId` 可选收窄，`format` 为 md / json。
 */
export async function exportKbDocs(options: {
  format: KbDocExportFormat;
  projectId?: string;
}): Promise<{ blob: Blob; filename: string }> {
  let dispositionHeader: string | undefined;
  const params: Record<string, unknown> = { format: options.format };
  if (options.projectId) params.projectId = options.projectId;
  const blob = await client.get<Blob>('/kb-docs/export', {
    params,
    responseType: 'blob',
    skipGlobalToast: true,
    transformResponse: [
      (data: unknown, headers: unknown) => {
        dispositionHeader = readResponseHeader(headers, 'content-disposition');
        return data;
      },
    ],
  });
  return {
    blob,
    filename: parseExportFilename(dispositionHeader, options.format),
  };
}
