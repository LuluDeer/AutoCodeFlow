/** W4-1：台账状态展示映射（字面量分支，避免动态 i18n 键）。 */

type TranslateFn = (key: string) => string;

export function statusLabel(t: TranslateFn, status: string): string {
  switch (status) {
    case 'ok':
      return t('llmGateway.logs.status.ok');
    case 'error':
      return t('llmGateway.logs.status.error');
    case 'denied':
      return t('llmGateway.logs.status.denied');
    case 'rate_limited':
      return t('llmGateway.logs.status.rate_limited');
    default:
      return status;
  }
}

export function statusColor(status: string): string {
  switch (status) {
    case 'ok':
      return 'green';
    case 'error':
      return 'red';
    case 'denied':
      return 'orange';
    case 'rate_limited':
      return 'volcano';
    default:
      return 'default';
  }
}
