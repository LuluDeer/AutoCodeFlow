/**
 * W44-14 / UI-8 企业合规与离职交接证据包 API 客户端（后端前缀 `/api/evidence-packs`，仅 ADMIN）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径；类型定义在
 * `pages/evidence-packs/types`，避免在 `src/api` 下新增手写类型声明。
 */
import { client } from './client';
import type {
  CreateEvidencePackPayload,
  EvidencePackDetail,
  EvidencePackDownloadFormat,
  EvidencePackDownloadMeta,
  EvidencePackListResponse,
  EvidencePackVerifyResult,
  ListEvidencePacksQuery,
  SealEvidencePackPayload,
} from '../pages/evidence-packs/types';

function buildListParams(query: ListEvidencePacksQuery = {}): Record<string, string | number> {
  const params: Record<string, string | number> = {};
  if (query.scopeType) params.scopeType = query.scopeType;
  const scopeId = query.scopeId?.trim();
  if (scopeId) params.scopeId = scopeId;
  if (query.status) params.status = query.status;
  const keyword = query.keyword?.trim();
  if (keyword) params.keyword = keyword;
  if (typeof query.page === 'number' && Number.isFinite(query.page)) {
    params.page = Math.max(1, Math.trunc(query.page));
  }
  if (typeof query.pageSize === 'number' && Number.isFinite(query.pageSize)) {
    params.pageSize = Math.max(1, Math.min(100, Math.trunc(query.pageSize)));
  }
  return params;
}

/** 分页查询合规证据包列表（仅 ADMIN）。 */
export function listEvidencePacks(
  query: ListEvidencePacksQuery = {},
  signal?: AbortSignal,
): Promise<EvidencePackListResponse> {
  return client.get<EvidencePackListResponse>('/evidence-packs', {
    params: buildListParams(query),
    signal,
  });
}

/** 按员工 / 项目 / 用户与时间周期生成脱敏证据包（仅 ADMIN）。 */
export function createEvidencePack(
  body: CreateEvidencePackPayload,
): Promise<EvidencePackDetail> {
  return client.post<EvidencePackDetail>('/evidence-packs', body);
}

/** 读取单份证据包完整详情（含 bundleJson 与 markdownSummary，仅 ADMIN）。 */
export function getEvidencePack(
  id: string,
  signal?: AbortSignal,
): Promise<EvidencePackDetail> {
  return client.get<EvidencePackDetail>(`/evidence-packs/${encodeURIComponent(id)}`, {
    signal,
  });
}

/** 封存证据包（ready -> sealed，封存后不可修改，保留期内禁止删除）。 */
export function sealEvidencePack(
  id: string,
  body: SealEvidencePackPayload = {},
): Promise<EvidencePackDetail> {
  return client.post<EvidencePackDetail>(
    `/evidence-packs/${encodeURIComponent(id)}/seal`,
    body,
  );
}

/** 校验单份证据包 SHA-256 与规范化字节长度完整性指纹。 */
export function verifyEvidencePack(
  id: string,
  signal?: AbortSignal,
): Promise<EvidencePackVerifyResult> {
  return client.get<EvidencePackVerifyResult>(
    `/evidence-packs/${encodeURIComponent(id)}/verify`,
    { signal },
  );
}

function parseContentDispositionFilename(headerValue: string | null): string | null {
  if (!headerValue) return null;
  const quoted = /filename="([^"]+)"/i.exec(headerValue);
  if (quoted?.[1]) return quoted[1];
  const bare = /filename=([^;\s]+)/i.exec(headerValue);
  return bare?.[1] ?? null;
}

/**
 * 下载证据包附件（JSON 或 Markdown）并触发真实浏览器文件下载。
 * 同时尽量采集响应头 `Content-Disposition`、`X-Evidence-Sha256`、`X-Evidence-Status`。
 */
export async function downloadEvidencePack(
  id: string,
  format: EvidencePackDownloadFormat,
): Promise<EvidencePackDownloadMeta> {
  const metaHeaders: {
    disposition: string | null;
    sha256: string | null;
    status: string | null;
  } = {
    disposition: null,
    sha256: null,
    status: null,
  };

  const blob = await client.get<Blob>(
    `/evidence-packs/${encodeURIComponent(id)}/download`,
    {
      params: { format },
      responseType: 'blob',
      onDownloadProgress: (progressEvent) => {
        const xhr = (
          progressEvent?.event as
            | { target?: { getResponseHeader?: (name: string) => string | null } }
            | undefined
        )?.target;
        if (!xhr || typeof xhr.getResponseHeader !== 'function') return;
        metaHeaders.disposition =
          xhr.getResponseHeader('Content-Disposition') ?? metaHeaders.disposition;
        metaHeaders.sha256 =
          xhr.getResponseHeader('X-Evidence-Sha256') ?? metaHeaders.sha256;
        metaHeaders.status =
          xhr.getResponseHeader('X-Evidence-Status') ?? metaHeaders.status;
      },
    },
  );

  const ext = format === 'markdown' ? 'md' : 'json';
  const filename =
    parseContentDispositionFilename(metaHeaders.disposition) ??
    `evidence-pack-${id}.${ext}`;

  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);

  return {
    filename,
    format,
    sha256: metaHeaders.sha256,
    status: metaHeaders.status,
    sizeBytes: blob.size,
  };
}
