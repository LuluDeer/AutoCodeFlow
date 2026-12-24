// i18n 分组词条（en）——单元 `runPresets`。
// 单元由 `npm run i18n:units` 从 bundle 目录自动登记；新增词条写进本文件。

export default {
  'runPresets.common.cancel': 'Cancel',
  'runPresets.common.save': 'Save',
  'runPresets.common.edit': 'Edit',
  'runPresets.common.delete': 'Delete',

  'runPresets.panel.title': 'Run Presets',
  'runPresets.panel.fetchSchema': 'Load Form From Target',
  'runPresets.panel.savePreset': 'Save Preset',

  'runPresets.tab.team': 'Shared',
  'runPresets.tab.mine': 'My Presets',

  'runPresets.list.empty': 'No presets yet',
  'runPresets.list.runButton': 'Run',

  'runPresets.visibility.private': 'Private',
  'runPresets.visibility.team': 'Shared',

  'runPresets.targetKind.sop': 'SOP',
  'runPresets.targetKind.taskTemplate': 'Task Template',
  'runPresets.target.selectPlaceholder': 'Select a target',

  'runPresets.modal.createTitle': 'Save Run Preset',
  'runPresets.modal.editTitle': 'Edit Run Preset',
  'runPresets.modal.nameLabel': 'Preset Name',
  'runPresets.modal.nameRequired': 'Please enter a preset name',
  'runPresets.modal.namePlaceholder': 'Name this preset',
  'runPresets.modal.descriptionLabel': 'Description (optional)',
  'runPresets.modal.visibilityLabel': 'Visibility',

  'runPresets.params.required': 'This field is required',
  'runPresets.params.numberInvalid': 'Please enter a valid number',
  'runPresets.params.numberMin': 'Value is below the minimum',
  'runPresets.params.numberMax': 'Value is above the maximum',
  'runPresets.params.maxLength': 'Exceeds the maximum length',

  'runPresets.run.title': 'Run Preset',
  'runPresets.run.confirm': 'Confirm Run',
  'runPresets.run.executorIdLabel': 'Executor ID (optional)',
  'runPresets.run.executorIdPlaceholder': 'Assign to a specific executor',
  'runPresets.run.taskNameLabel': 'Task Name (optional)',
  'runPresets.run.taskNamePlaceholder': 'Defaults to the preset name',
  'runPresets.run.success': 'Created: {{id}}',
  'runPresets.run.openTask': 'Open task',

  'runPresets.list.scheduleButton': 'Schedule',

  'runPresets.schedule.title': 'Schedule',
  'runPresets.schedule.cronLabel': 'Cron Expression',
  'runPresets.schedule.presetPlaceholder': 'Common cadence',
  'runPresets.schedule.cronPlaceholder': 'e.g. */5 * * * *',
  'runPresets.schedule.enabledLabel': 'Enabled',
  'runPresets.schedule.addButton': 'Add Schedule',
  'runPresets.schedule.empty': 'No schedules yet',
  'runPresets.schedule.nextRunAt': 'Next run',
  'runPresets.schedule.lastRunAt': 'Last run',
  'runPresets.schedule.deleteConfirm': 'Delete this schedule?',
  'runPresets.schedule.status.none': 'Not run',
  'runPresets.schedule.status.triggered': 'Triggered',
  'runPresets.schedule.status.failed': 'Failed',
  'runPresets.schedule.status.skipped': 'Skipped',
  'runPresets.schedule.preset.every5m': 'Every 5 minutes',
  'runPresets.schedule.preset.every15m': 'Every 15 minutes',
  'runPresets.schedule.preset.everyHour': 'Hourly',
  'runPresets.schedule.preset.daily9': 'Daily 09:00',
  'runPresets.schedule.preset.daily18': 'Daily 18:00',
};
