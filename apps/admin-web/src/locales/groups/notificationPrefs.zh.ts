// i18n 分组词条（zh）——单元 `notificationPrefs`：个人通知免打扰（DND）与每日摘要偏好。
//
// DND 窗口、手动免打扰截止时刻等字段格式由后端封闭（`HH:mm` / ISO 8601），
// 前端只做展示与提交，不另造词表。

export default {
  'notificationPrefs.title': '通知免打扰与摘要偏好',
  'notificationPrefs.dndEnabled': '每日免打扰窗口',
  'notificationPrefs.dndEnabledHint': '免打扰期间非关键通知暂缓即时提醒',
  'notificationPrefs.dndStart': '开始时间',
  'notificationPrefs.dndEnd': '结束时间',
  'notificationPrefs.timezone': '时区',
  'notificationPrefs.manualDnd': '手动免打扰至',
  'notificationPrefs.manualDndPlaceholder': '选择截止时刻（可空）',
  'notificationPrefs.manualActive': '免打扰生效中',
  'notificationPrefs.clearManual': '立即关闭免打扰',
  'notificationPrefs.allowCritical': '关键通知仍放行',
  'notificationPrefs.allowCriticalHint': 'DND 期间 critical 级通知照常即时送达',
  'notificationPrefs.digestEnabled': '每日摘要',
  'notificationPrefs.save': '保存偏好',
  'notificationPrefs.saved': '偏好已保存',
  'notificationPrefs.manualCleared': '手动免打扰已关闭',
  'notificationPrefs.lastDigestAt': '上一次摘要：{{time}}',
  'notificationPrefs.mutedKinds.label': '静默通知类别 / 前缀',
  'notificationPrefs.mutedKinds.invalid': '请输入精确通知类别或以 * 结尾的前缀（如 employee.duty.*），单条最长 64 字符',
  'notificationPrefs.mutedKinds.max': '最多可配置 {{max}} 条静默模式',
  'notificationPrefs.mutedKinds.presetsLabel': '常用预设：',
  'notificationPrefs.mutedKinds.placeholder': '自定义通知类别或前缀（如 employee.duty.*）',
  'notificationPrefs.mutedKinds.add': '添加',
  'notificationPrefs.mutedKinds.empty': '暂未配置静默类别（所有通知类别正常接收）。',
};
