// i18n 分组词条（zh）——单元 `serviceRequestSla`：服务台 SLA 到期 / 升级徽标与时间线。
// flat dotted keys，键集合与 serviceRequestSla.en.ts 保持一致。

export default {
  'serviceRequestSla.badge.remaining': '剩余 {{hours}} 小时',
  'serviceRequestSla.badge.overdue': '已超时 {{hours}} 小时',
  'serviceRequestSla.badge.escalated': '已升级 ADMIN',
  'serviceRequestSla.event.sla_breached': 'SLA 超时',
  'serviceRequestSla.sweep.title': 'SLA 扫描',
  'serviceRequestSla.sweep.success': 'SLA 扫描完成：超时 {{breached}} 条，升级 {{escalated}} 条',
  'serviceRequestSla.sweep.failed': 'SLA 扫描失败，请稍后重试',
};
