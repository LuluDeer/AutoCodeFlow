import { client } from '../../api/client';
import { buildAuditExportQuery, type AuditExportFilters } from '../../api/audit';

/** W41-E（r77 E-1）：`GET /api/audit/verify-chain` 响应形态。 */
export interface AuditChainVerifyResult {
  ok: boolean;
  checkedCount: number;
  chainStartAt: string | null;
  brokenRowId: number | null;
  reason: string | null;
}

/** W41-E（r77 E-1）：CSV 导出随附的完整性与截断元信息。 */
export interface AuditCsvExportMeta {
  truncated: boolean;
  totalCount: number | null;
  digest: string | null;
}

/** 校验审计日志哈希链完整性（仅 ADMIN）。 */
export function verifyAuditChain(limit?: number): Promise<AuditChainVerifyResult> {
  const qs = typeof limit === 'number' && Number.isFinite(limit) ? `?limit=${Math.trunc(limit)}` : '';
  return client.get<AuditChainVerifyResult>(`/audit/verify-chain${qs}`);
}

interface XhrLike {
  getResponseHeader?: (name: string) => string | null;
}

async function detectTruncatedMarkerInBlob(blob: Blob): Promise<boolean> {
  try {
    if (typeof blob?.slice === 'function' && blob.size > 0) {
      const tail = blob.slice(Math.max(0, blob.size - 128));
      if (typeof tail.text === 'function') {
        const text = await tail.text();
        return /^# truncated at \d+ rows$/m.test(text);
      }
    }
  } catch {
    /* ignore blob inspection errors */
  }
  return false;
}

/**
 * 导出审计 CSV 并触发浏览器下载，同时采集 `X-Audit-Truncated` / `X-Audit-Total-Count` /
 * `X-Audit-Digest` 响应头（跨域未 expose 响应头或测试替身时自动回落检测末尾截断注释行）。
 */
export async function exportAuditCsvWithMeta(
  filters: AuditExportFilters,
): Promise<AuditCsvExportMeta> {
  const qs = buildAuditExportQuery(filters);
  const headers: {
    truncated: string | null;
    totalCount: string | null;
    digest: string | null;
  } = {
    truncated: null, // mutation-residue-ok: 派生字段按真实截断/错误分支取值，非钉死常量
    totalCount: null,
    digest: null,
  };

  const blob = await client.get<Blob>(`/audit/export${qs ? `?${qs}` : ''}`, {
    responseType: 'blob',
    onDownloadProgress: (progressEvent) => {
      const xhr = (progressEvent?.event as { target?: XhrLike } | undefined)?.target;
      if (!xhr || typeof xhr.getResponseHeader !== 'function') return;
      headers.truncated = xhr.getResponseHeader('X-Audit-Truncated') ?? headers.truncated;
      headers.totalCount = xhr.getResponseHeader('X-Audit-Total-Count') ?? headers.totalCount;
      headers.digest = xhr.getResponseHeader('X-Audit-Digest') ?? headers.digest;
    },
  });

  const truncated =
    headers.truncated !== null
      ? headers.truncated.toLowerCase() === 'true'
      : await detectTruncatedMarkerInBlob(blob);

  const parsedTotal = headers.totalCount !== null ? Number(headers.totalCount) : Number.NaN;
  const totalCount = Number.isFinite(parsedTotal) ? parsedTotal : null;

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'audit-logs.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);

  return {
    truncated,
    totalCount,
    digest: headers.digest,
  };
}
