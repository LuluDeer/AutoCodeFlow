/**
 * 成本折算与历史金额配额的原因码 → 本地化文案的
 * **读面唯一事实源**。历史上定义在 dashboard 组件内，因 ActivationStatsPage
 * （用量页）也要消费同一映射而抽到 utils。现在这里只保留映射本身：消费方是
 * 用量页与该映射的 i18n 单测，不依赖任何仪表盘组件存活，也不随组件下线而移除。
 *
 * 未登记的原因码（含前端哨兵 READ_FAILED / UNKNOWN 与后端未来新增值）
 * 原样回退——保持可诊断，不伪装成已知原因，也不渲染空串。
 */
type Translate = import('i18next').TFunction;

export function costReasonLabel(reason: string, t: Translate): string {
  switch (reason) {
    case 'OK':
      return t('costReason.OK');
    case 'NO_PROJECT_ATTRIBUTION':
      return t('costReason.NO_PROJECT_ATTRIBUTION');
    case 'NO_TOKEN_SAMPLE':
      return t('costReason.NO_TOKEN_SAMPLE');
    case 'PRICE_MISSING':
      return t('costReason.PRICE_MISSING');
    case 'INVALID_TOKEN_COUNT':
      return t('costReason.INVALID_TOKEN_COUNT');
    case 'INVALID_PRICE':
      return t('costReason.INVALID_PRICE');
    default:
      return reason;
  }
}
