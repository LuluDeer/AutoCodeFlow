// i18n 分组词条（zh）——单元 `runPresets`。
// 单元由 `npm run i18n:units` 从 bundle 目录自动登记；新增词条写进本文件。

export default {
  'runPresets.common.cancel': '取消',
  'runPresets.common.save': '保存',
  'runPresets.common.edit': '编辑',
  'runPresets.common.delete': '删除',

  'runPresets.panel.title': '运行预设',
  'runPresets.panel.fetchSchema': '从目标带出表单',
  'runPresets.panel.savePreset': '保存预设',

  'runPresets.tab.team': '团队共享',
  'runPresets.tab.mine': '我的预设',

  'runPresets.list.empty': '暂无预设',
  'runPresets.list.runButton': '生成 / 执行',

  'runPresets.visibility.private': '私有',
  'runPresets.visibility.team': '团队共享',

  'runPresets.targetKind.sop': 'SOP',
  'runPresets.targetKind.taskTemplate': '任务模板',
  'runPresets.target.selectPlaceholder': '选择目标',

  'runPresets.modal.createTitle': '保存运行预设',
  'runPresets.modal.editTitle': '编辑运行预设',
  'runPresets.modal.nameLabel': '预设名称',
  'runPresets.modal.nameRequired': '请输入预设名称',
  'runPresets.modal.namePlaceholder': '给这份预设起个名字',
  'runPresets.modal.descriptionLabel': '说明（可选）',
  'runPresets.modal.visibilityLabel': '可见性',

  'runPresets.params.required': '该字段为必填项',
  'runPresets.params.numberInvalid': '请输入有效数字',
  'runPresets.params.numberMin': '数值不能小于下限',
  'runPresets.params.numberMax': '数值不能大于上限',
  'runPresets.params.maxLength': '超出长度上限',

  'runPresets.run.title': '触发执行',
  'runPresets.run.confirm': '确认执行',
  'runPresets.run.executorIdLabel': '执行器 ID（可选）',
  'runPresets.run.executorIdPlaceholder': '指派给指定执行器',
  'runPresets.run.taskNameLabel': '任务名称（可选）',
  'runPresets.run.taskNamePlaceholder': '缺省使用预设名称',
  'runPresets.run.success': '已创建，标识：{{id}}',
  'runPresets.run.openTask': '打开任务',

  'runPresets.list.scheduleButton': '定时计划',

  'runPresets.schedule.title': '定时计划',
  'runPresets.schedule.cronLabel': 'Cron 表达式',
  'runPresets.schedule.presetPlaceholder': '常用节奏',
  'runPresets.schedule.cronPlaceholder': '如 */5 * * * *',
  'runPresets.schedule.enabledLabel': '启用',
  'runPresets.schedule.addButton': '新建计划',
  'runPresets.schedule.empty': '暂无定时计划',
  'runPresets.schedule.nextRunAt': '下次触发',
  'runPresets.schedule.lastRunAt': '上次触发',
  'runPresets.schedule.deleteConfirm': '确认删除该定时计划？',
  'runPresets.schedule.status.none': '未执行',
  'runPresets.schedule.status.triggered': '已触发',
  'runPresets.schedule.status.failed': '失败',
  'runPresets.schedule.status.skipped': '已跳过',
  'runPresets.schedule.preset.every5m': '每 5 分钟',
  'runPresets.schedule.preset.every15m': '每 15 分钟',
  'runPresets.schedule.preset.everyHour': '每小时',
  'runPresets.schedule.preset.daily9': '每天 09:00',
  'runPresets.schedule.preset.daily18': '每天 18:00',
};
