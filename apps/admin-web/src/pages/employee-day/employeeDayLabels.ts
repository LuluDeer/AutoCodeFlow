/**
 * 员工的一天 · 展示标签映射（Wave 63）。
 *
 * 词条 key 一律静态字面量（switch 分支），不做 t(`动态${x}`) —— 动态键静态不可判，
 * 会被 i18n-key-check 记成动态调用文件而需要改共享基线。
 */

type Translate = (key: string) => string;

/** 区块名（degraded 数组 / 卡片标题共用）→ 词条文案；未知区块原样回显。 */
export function employeeDayBlockLabel(t: Translate, block: string): string {
  switch (block) {
    case 'employee':
      return t('employeeDay.block.employee');
    case 'presence':
      return t('employeeDay.block.presence');
    case 'workItems':
      return t('employeeDay.block.workItems');
    case 'approvals':
      return t('employeeDay.block.approvals');
    case 'deliveries':
      return t('employeeDay.block.deliveries');
    case 'capabilityHealth':
      return t('employeeDay.block.capabilityHealth');
    case 'cost':
      return t('employeeDay.block.cost');
    default:
      return block;
  }
}

/** 员工状态（draft | published | archived）→ 本地化标签；未知值原样回显。 */
export function employeeStatusLabel(t: Translate, status: string): string {
  switch (status) {
    case 'draft':
      return t('employeeDay.status.draft');
    case 'published':
      return t('employeeDay.status.published');
    case 'archived':
      return t('employeeDay.status.archived');
    default:
      return status || t('employeeDay.status.unknown');
  }
}

/** 交付状态（delivered | returned）→ 本地化标签；null 返回 null，未知值原样回显。 */
export function deliveryStatusLabel(t: Translate, status: string | null): string | null {
  if (!status) return null;
  switch (status) {
    case 'delivered':
      return t('employeeDay.deliveries.delivered');
    case 'returned':
      return t('employeeDay.deliveries.returned');
    default:
      return status;
  }
}

/** 成本金额两位小数（数值单位为成本账本口径，见后端 EmployeeDayCostDto）。 */
export function formatDayAmount(value: number): string {
  return value.toFixed(2);
}
