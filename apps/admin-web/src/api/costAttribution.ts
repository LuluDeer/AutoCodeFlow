import { client } from './client';
import type {
  CostAttributionParams,
  CostAttributionResult,
} from '../pages/cost-attribution/types';

const DEFAULT_FILENAME = 'cost-attribution.csv';

/** GET /cost-attribution（ADMIN-only，只读查询时归因）。 */
export function getCostAttribution(
  params: CostAttributionParams,
  signal?: AbortSignal,
): Promise<CostAttributionResult> {
  return client.get<CostAttributionResult>('/cost-attribution', {
    params,
    ...(signal ? { signal } : {}),
  });
}

/** 从响应头解析导出文件名；缺省回落固定文件名，绝不拼接用户输入。 */
function parseFilename(headers: unknown): string {
  if (!headers || typeof headers !== 'object') return DEFAULT_FILENAME;
  const rec = headers as Record<string, unknown> & { get?: (n: string) => unknown };
  const raw = typeof rec.get === 'function' ? rec.get('content-disposition') : undefined;
  const disposition = typeof raw === 'string' ? raw : undefined;
  const utf8 = disposition && /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  if (utf8) {
    try {
      const decoded = decodeURIComponent(utf8[1].trim().replace(/^"|"$/g, ''));
      if (decoded) return decoded;
    } catch {
      // 非法编码走兜底文件名
    }
  }
  const plain =
    disposition &&
    (/filename="([^"]+)"/i.exec(disposition) || /filename=([^;]+)/i.exec(disposition));
  return plain?.[1]?.trim() || DEFAULT_FILENAME;
}

/** GET /cost-attribution/export（CSV 附件，UTF-8 BOM）。 */
export async function exportCostAttributionCsv(
  params: Omit<CostAttributionParams, 'page' | 'pageSize'>,
): Promise<{ blob: Blob; filename: string }> {
  let filename = DEFAULT_FILENAME;
  const blob = await client.get<Blob>('/cost-attribution/export', {
    params,
    responseType: 'blob',
    transformResponse: [
      (data: unknown, headers: unknown) => {
        filename = parseFilename(headers);
        return data;
      },
    ],
  });
  return { blob, filename };
}
