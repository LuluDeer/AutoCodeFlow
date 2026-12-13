/** R397 DL-12/13：应用日志查看器错误文案与估算注记（从 AppsPage 外提，控分支密度）。 */
import { LOG_PERMISSION_REASON, type LogReadVerdict } from '../../log-read-classify';
import type { LtKey } from '../../local-agent/texts';

type Translate = (key: string, ...args: (string | number)[]) => string;

export function logErrorTextOf(verdict: Extract<LogReadVerdict, { kind: 'error' }>, t: Translate, lt: (key: LtKey, ...args: (string | number)[]) => string): string {
  if ('reason' in verdict) {
    return verdict.reason === LOG_PERMISSION_REASON ? lt('log.read.permission') : t('log.missingAfterStart');
  }
  return verdict.message;
}

export function approximateNoteOf(estimated: boolean, truncated: boolean, loaded: number, total: number, lt: (key: LtKey, ...args: (string | number)[]) => string): string | undefined {
  if (!estimated) return undefined;
  if (truncated) return lt('log.read.recentEstimated', loaded, total);
  return lt('log.read.estimatedTotal', total);
}
