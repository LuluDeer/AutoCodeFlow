import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  EventVariableDescriptor,
  NotificationEventCatalogItem,
  NotificationTemplateChannel,
  NotificationTemplateFormat,
} from '../../api/notificationTemplates';

export type NtLocale = 'zh' | 'en';

export type NtMessageKey = keyof typeof ZH_MESSAGES;

const ZH_MESSAGES = {
  pageTitle: '通知模板管理',
  pageDescription: '按企业事件与多渠道统一管理通知标题、正文模板与内容格式，支持变量芯片插入与实时渲染校验。',
  goChannelSettings: '通知渠道设置',
  refresh: '刷新',
  loadErrorTitle: '加载通知模板失败',
  adminRequiredTitle: '仅管理员可修改通知模板',
  adminRequiredDesc: '通知模板接口仅对 ADMIN 角色开放；当前账号可能无法加载或保存模板配置。',

  // Summary metrics
  metricEvents: '事件类型',
  metricCustomized: '已定制模板',
  metricDisabled: '已停用覆盖',

  // Left sidebar
  sidebarTitle: '事件与渠道',
  searchPlaceholder: '搜索事件名称或编码…',
  channelFilterLabel: '目标渠道',
  onlyCustomized: '仅看已定制',
  coreEventsGroup: '核心企业事件',
  extendedEventsGroup: '扩展自定义事件',
  noMatchingEvents: '未找到匹配的事件模板',
  resetFilter: '清空筛选',
  overridesCount: '{{count}} 个渠道已定制',

  // Status badges
  statusCustom: '已定制',
  statusBuiltin: '内置默认',
  statusInherited: '继承默认',
  statusEnabled: '已启用',
  statusDisabled: '已停用',
  unsavedChanges: '未保存',

  // Channel labels
  'channel.all': '全部默认',
  'channel.email': '邮件',
  'channel.feishu': '飞书',
  'channel.dingtalk': '钉钉',
  'channel.wecom': '企微',
  'channel.slack': 'Slack',
  'channel.webhook': 'Webhook',

  // Format labels
  'format.markdown': 'Markdown',
  'format.text': '纯文本',
  'format.html': 'HTML',

  // Event category badges
  'category.task': '任务执行',
  'category.approval': '审批流转',
  'category.employee': '员工值守',
  'category.budget': '预算预警',
  'category.executor': '执行器运维',
  'category.custom': '扩展事件',

  // Editor
  editorTitle: '模板编辑',
  targetChannelLabel: '当前编辑渠道',
  inheritedBannerTitle: '渠道「{{channel}}」尚未单独定制',
  inheritedBannerDesc: '当前展示并继承自「全部默认」模板。点击「保存模板」后将为「{{channel}}」生成独立定制模板。',
  builtinBannerTitle: '当前使用系统内置默认模板',
  builtinBannerDesc: '修改内容并保存后，将作为该事件在「全部默认」渠道的定制模板生效，可随时一键重置恢复。',
  loadEnBuiltin: '填入英文默认',
  loadZhBuiltin: '填入中文默认',
  loadedBuiltinNotice: '已载入内置参考模板（未保存）',
  lastUpdated: '最近更新：{{time}}',
  updatedByLabel: '操作人：{{actor}}',

  // Variable chips
  variablesTitle: '可插入变量',
  variablesHint: '点击芯片即可在光标处插入 {{variable}}',
  insertTargetLabel: '插入位置',
  insertTargetTitle: '标题',
  insertTargetBody: '正文',
  requiredBadge: '必填',
  varTooltipExample: '示例值：{{example}}',
  varInsertedToast: '已插入 {{token}} 到{{target}}',
  noCatalogVariables: '该扩展事件暂无预定义变量目录，可直接使用 {{variable}} 占位符。',

  // Form fields
  fieldName: '模板名称',
  fieldNamePlaceholder: '输入便于识别的模板名称，例如：飞书·任务失败告警模板',
  fieldFormat: '内容格式',
  fieldEnabled: '启用状态',
  fieldEnabledHintAll: '停用全局定制模板后，发送链将自动回落到系统内置默认模板。',
  fieldEnabledHintChannel: '停用单渠道模板后，该渠道发送将自动回落到「全部默认」或内置默认模板。',
  fieldTitle: '标题模板',
  fieldTitlePlaceholder: '支持 {{variable}} 占位符，例如：[告警] {{taskName}} 执行失败',
  fieldBody: '正文模板',
  fieldBodyPlaceholder: '支持多行正文与 {{variable}} 占位符…',
  titleRequiredMsg: '标题模板不能为空',
  bodyRequiredMsg: '正文模板不能为空',

  // Editor actions
  saveTemplate: '保存模板',
  savingTemplate: '保存中…',
  discardChanges: '撤销改动',
  resetToDefault: '重置为内置默认',
  resetChannelConfirmTitle: '确认删除渠道「{{channel}}」的定制模板？',
  resetAllConfirmTitle: '确认重置为系统内置默认模板？',
  resetChannelConfirmDesc: '删除后该渠道将立即恢复回落至「全部默认」或内置默认模板。',
  resetAllConfirmDesc: '删除定制覆盖后，该事件将立即恢复为系统内置默认模板。',
  resetDisabledTooltip: '当前尚无已保存的定制模板可重置',
  confirmOk: '确认重置',
  confirmCancel: '取消',
  saveSuccess: '已保存「{{event}} · {{channel}}」模板',
  saveFailed: '保存通知模板失败',
  resetSuccess: '已重置「{{event}} · {{channel}}」为默认模板',
  resetNoop: '当前已是默认模板，无需重置',
  resetFailed: '重置通知模板失败',

  // Unsaved guard modal
  unsavedModalTitle: '当前模板有未保存的修改',
  unsavedModalContent: '切换事件或渠道将丢弃当前未保存的编辑内容，确定继续吗？',
  unsavedModalDiscard: '放弃并切换',
  unsavedModalStay: '留在当前页',
  unsavedModalStale: '内容在确认期间发生变化，未执行切换；请再次确认。',

  // Right Preview
  previewTitle: '实时预览',
  previewNow: '实时预览',
  autoSyncBadge: '自动防抖预览',
  previewEmptyHint: '请输入标题模板与正文模板以查看实时渲染结果。',
  previewErrorTitle: '实时预览请求失败',
  previewValidTitle: '模板校验通过',
  previewValidDesc: '全部占位符均已匹配事件变量目录且示例值完整。',
  validationAlertTitle: '检测到模板变量异常',
  missingVarsHeading: '缺失示例变量（missingVariables）：',
  missingVarsDesc: '模板引用了以下变量，但在当前示例变量中缺少有效值（渲染时将保留原占位符）：',
  unknownVarsHeading: '未定义变量（unknownVariables）：',
  unknownVarsDesc: '以下变量不在该事件的标准变量目录中，运行时可能无法赋值，请检查拼写：',
  fillMissingFromCatalog: '一键补齐缺失示例值',
  referencedVarsLabel: '已引用变量',
  noReferencedVars: '当前模板未引用变量占位符',
  previewViewRendered: '渲染效果',
  previewViewRaw: '渲染原文',
  previewTitleLabel: '渲染标题',
  previewBodyLabel: '渲染正文',
  copyRendered: '复制渲染结果',
  copyRenderedSuccess: '已复制渲染后的通知内容',
  copyRenderedFailed: '复制失败，请手动复制',

  // Sample Variables JSON
  sampleJsonTitle: '自定义示例变量（JSON）',
  sampleJsonDesc: '修改下方 JSON 可实时验证不同业务场景下的渲染输出与缺失变量检测。',
  sampleJsonUseDefaults: '自动补齐内置示例值',
  sampleJsonUseDefaultsTip: '开启后，未在下方 JSON 填写的标准变量将由目录示例值自动补全；关闭可严格检测缺失变量。',
  sampleJsonReset: '恢复默认示例',
  sampleJsonClear: '清空测试缺失',
  sampleJsonFormat: '格式化',
  sampleJsonInvalid: '示例变量 JSON 语法错误：{{error}}',
  sampleJsonMustBeObject: '示例变量必须是 JSON 对象（键值映射），例如 {"taskName": "每日对账"}',
  sampleJsonRestored: '已恢复该事件的默认示例变量',
  sampleJsonFilledMissing: '已从变量目录补齐缺失的示例值',
} as const;

const EN_MESSAGES: Record<NtMessageKey, string> = {
  pageTitle: 'Notification Templates',
  pageDescription:
    'Manage enterprise event notification titles, bodies, and channel formats with clickable variable chips and live preview validation.',
  goChannelSettings: 'Channel Settings',
  refresh: 'Refresh',
  loadErrorTitle: 'Failed to load notification templates',
  adminRequiredTitle: 'Administrator role required',
  adminRequiredDesc:
    'Notification template endpoints are restricted to ADMIN users. Your current account may not have access to view or save changes.',

  // Summary metrics
  metricEvents: 'Event Types',
  metricCustomized: 'Customized',
  metricDisabled: 'Disabled Overrides',

  // Left sidebar
  sidebarTitle: 'Events & Channels',
  searchPlaceholder: 'Search event name or code…',
  channelFilterLabel: 'Channel Filter',
  onlyCustomized: 'Customized only',
  coreEventsGroup: 'Core Enterprise Events',
  extendedEventsGroup: 'Extended Events',
  noMatchingEvents: 'No matching notification templates',
  resetFilter: 'Clear filter',
  overridesCount: '{{count}} channel override(s)',

  // Status badges
  statusCustom: 'Customized',
  statusBuiltin: 'Built-in Default',
  statusInherited: 'Inherited',
  statusEnabled: 'Enabled',
  statusDisabled: 'Disabled',
  unsavedChanges: 'Unsaved',

  // Channel labels
  'channel.all': 'All (Default)',
  'channel.email': 'Email',
  'channel.feishu': 'Feishu',
  'channel.dingtalk': 'DingTalk',
  'channel.wecom': 'WeCom',
  'channel.slack': 'Slack',
  'channel.webhook': 'Webhook',

  // Format labels
  'format.markdown': 'Markdown',
  'format.text': 'Plain Text',
  'format.html': 'HTML',

  // Event category badges
  'category.task': 'Task Execution',
  'category.approval': 'Approval',
  'category.employee': 'Duty & On-Call',
  'category.budget': 'Budget',
  'category.executor': 'Executor Ops',
  'category.custom': 'Extended',

  // Editor
  editorTitle: 'Template Editor',
  targetChannelLabel: 'Editing Channel',
  inheritedBannerTitle: 'No dedicated override for "{{channel}}" yet',
  inheritedBannerDesc:
    'Inheriting from "All (Default)". Click "Save Template" to create a dedicated template for {{channel}}.',
  builtinBannerTitle: 'Using system built-in default template',
  builtinBannerDesc:
    'Saving edits will create a global custom override for this event. You can reset back to built-in default anytime.',
  loadEnBuiltin: 'Load EN Default',
  loadZhBuiltin: 'Load ZH Default',
  loadedBuiltinNotice: 'Loaded built-in reference template (unsaved)',
  lastUpdated: 'Updated: {{time}}',
  updatedByLabel: 'By: {{actor}}',

  // Variable chips
  variablesTitle: 'Insertable Variables',
  variablesHint: 'Click any chip to insert {{variable}} at cursor',
  insertTargetLabel: 'Insert into',
  insertTargetTitle: 'Title',
  insertTargetBody: 'Body',
  requiredBadge: 'Required',
  varTooltipExample: 'Example: {{example}}',
  varInsertedToast: 'Inserted {{token}} into {{target}}',
  noCatalogVariables:
    'No catalog variables defined for this extended event. You may still use {{variable}} placeholders freely.',

  // Form fields
  fieldName: 'Template Name',
  fieldNamePlaceholder: 'Friendly display name, e.g. Feishu · Task Failure Alert',
  fieldFormat: 'Content Format',
  fieldEnabled: 'Status',
  fieldEnabledHintAll:
    'When disabled, runtime delivery automatically falls back to the built-in default template.',
  fieldEnabledHintChannel:
    'When disabled, this channel automatically falls back to "All (Default)" or the built-in template.',
  fieldTitle: 'Title Template',
  fieldTitlePlaceholder: 'Supports {{variable}} placeholders, e.g. [Alert] {{taskName}} failed',
  fieldBody: 'Body Template',
  fieldBodyPlaceholder: 'Multi-line notification body supporting {{variable}} placeholders…',
  titleRequiredMsg: 'Title template is required',
  bodyRequiredMsg: 'Body template is required',

  // Editor actions
  saveTemplate: 'Save Template',
  savingTemplate: 'Saving…',
  discardChanges: 'Discard',
  resetToDefault: 'Reset to Built-in Default',
  resetChannelConfirmTitle: 'Remove "{{channel}}" custom override?',
  resetAllConfirmTitle: 'Reset to built-in default template?',
  resetChannelConfirmDesc:
    'This channel will immediately fall back to "All (Default)" or the system built-in template.',
  resetAllConfirmDesc:
    'The saved custom override will be deleted and the event will revert to the system built-in default.',
  resetDisabledTooltip: 'No saved custom override to reset',
  confirmOk: 'Confirm Reset',
  confirmCancel: 'Cancel',
  saveSuccess: 'Saved template for {{event}} ({{channel}})',
  saveFailed: 'Failed to save notification template',
  resetSuccess: 'Reset {{event}} ({{channel}}) to default template',
  resetNoop: 'Already using default template',
  resetFailed: 'Failed to reset notification template',

  // Unsaved guard modal
  unsavedModalTitle: 'Unsaved template changes',
  unsavedModalContent:
    'Switching event or channel will discard your unsaved edits. Continue anyway?',
  unsavedModalDiscard: 'Discard & Switch',
  unsavedModalStay: 'Stay Here',
  unsavedModalStale:
    'Content changed while the dialog was open; nothing was discarded. Please confirm again.',

  // Right Preview
  previewTitle: 'Live Preview',
  previewNow: 'Preview Now',
  autoSyncBadge: 'Auto-debounced',
  previewEmptyHint: 'Enter both a title template and body template to preview rendered output.',
  previewErrorTitle: 'Live preview failed',
  previewValidTitle: 'Validation passed',
  previewValidDesc: 'All placeholders match the event catalog with valid sample values.',
  validationAlertTitle: 'Template variable issues detected',
  missingVarsHeading: 'Missing variables (missingVariables):',
  missingVarsDesc:
    'Referenced in template but missing from sample variables (placeholders stay unrendered):',
  unknownVarsHeading: 'Unknown variables (unknownVariables):',
  unknownVarsDesc:
    'Not listed in this event’s standard variable catalog—check for typos before saving:',
  fillMissingFromCatalog: 'Auto-fill missing from catalog',
  referencedVarsLabel: 'Referenced Variables',
  noReferencedVars: 'No variable placeholders referenced',
  previewViewRendered: 'Rendered',
  previewViewRaw: 'Raw Output',
  previewTitleLabel: 'Rendered Title',
  previewBodyLabel: 'Rendered Body',
  copyRendered: 'Copy Rendered',
  copyRenderedSuccess: 'Copied rendered notification to clipboard',
  copyRenderedFailed: 'Failed to copy to clipboard',

  // Sample Variables JSON
  sampleJsonTitle: 'Sample Variables (JSON)',
  sampleJsonDesc:
    'Customize the JSON payload below to test real-world rendering and missing variable detection.',
  sampleJsonUseDefaults: 'Merge catalog defaults',
  sampleJsonUseDefaultsTip:
    'When enabled, omitted catalog variables are filled automatically; turn off for strict missing-variable testing.',
  sampleJsonReset: 'Reset Defaults',
  sampleJsonClear: 'Clear All',
  sampleJsonFormat: 'Format',
  sampleJsonInvalid: 'Invalid JSON syntax: {{error}}',
  sampleJsonMustBeObject:
    'Sample variables must be a JSON object (key-value map), e.g. {"taskName": "Daily Recon"}',
  sampleJsonRestored: 'Restored default sample variables for this event',
  sampleJsonFilledMissing: 'Filled missing sample values from event catalog',
};

function interpolate(
  template: string,
  params?: Record<string, string | number>,
): string {
  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
    const val = params[key];
    return val !== undefined ? String(val) : `{{${key}}}`;
  });
}

export function useNotificationTemplatesLocale() {
  const { t: globalT, i18n } = useTranslation();
  const lang: NtLocale = i18n.language?.toLowerCase().startsWith('zh') ? 'zh' : 'en';

  const text = useCallback(
    (key: NtMessageKey, params?: Record<string, string | number>): string => {
      const globalKey = `notifTemplates.${key}`;
      if (i18n.exists(globalKey)) {
        return params ? globalT(globalKey, params) : globalT(globalKey);
      }
      const dict = lang === 'zh' ? ZH_MESSAGES : EN_MESSAGES;
      return interpolate(dict[key], params);
    },
    [globalT, i18n, lang],
  );

  const channelLabel = useCallback(
    (channel: NotificationTemplateChannel): string => {
      return text(`channel.${channel}` as NtMessageKey);
    },
    [text],
  );

  const formatLabel = useCallback(
    (format: NotificationTemplateFormat): string => {
      return text(`format.${format}` as NtMessageKey);
    },
    [text],
  );

  const eventLabel = useCallback(
    (eventType: string, catalogItem?: NotificationEventCatalogItem | null): string => {
      if (catalogItem) {
        return lang === 'zh' ? catalogItem.label : catalogItem.labelEn;
      }
      return eventType;
    },
    [lang],
  );

  const eventDescription = useCallback(
    (catalogItem?: NotificationEventCatalogItem | null): string => {
      if (!catalogItem) return '';
      return lang === 'zh' ? catalogItem.description : catalogItem.descriptionEn;
    },
    [lang],
  );

  const variableLabel = useCallback(
    (variable: EventVariableDescriptor): string => {
      return lang === 'zh' ? variable.label : variable.labelEn;
    },
    [lang],
  );

  const eventCategoryLabel = useCallback(
    (eventType: string): string => {
      if (eventType.startsWith('task.')) return text('category.task');
      if (eventType.startsWith('approval.')) return text('category.approval');
      if (eventType.startsWith('employee.')) return text('category.employee');
      if (eventType.startsWith('budget.')) return text('category.budget');
      if (eventType.startsWith('executor.')) return text('category.executor');
      return text('category.custom');
    },
    [text],
  );

  return {
    lang,
    isZh: lang === 'zh',
    text,
    channelLabel,
    formatLabel,
    eventLabel,
    eventDescription,
    variableLabel,
    eventCategoryLabel,
  };
}
