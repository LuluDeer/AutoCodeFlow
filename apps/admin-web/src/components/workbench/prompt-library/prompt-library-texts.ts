/**
 * 工作台指令片段 / 参数化 Playbook 库的组件内双语词表（zh / en）。
 *
 * 与全局 `workbenchPrefs.library.*` 既有词条互补：不修改全局 locales 文件，
 * 随 `i18n.language` 自动切换中英文。
 */
import type { PromptSnippetVariableType } from '../../../api/promptSnippets';

export interface PromptLibraryTexts {
  scopeAll: string;
  scopePrivate: string;
  scopeTeam: string;
  scopePrivateTag: string;
  scopeTeamTag: string;
  categoryAll: string;
  categoryLabels: Record<string, string>;
  searchPlaceholder: string;
  syncBannerText: (count: number) => string;
  syncButton: string;
  syncSuccess: (imported: number, skipped: number) => string;
  syncFailed: string;
  offlineNotice: string;
  retry: string;
  loading: string;
  emptyFiltered: string;
  emptyTeam: string;
  varBadge: (count: number) => string;
  macroBadge: (count: number) => string;
  usageTooltip: (count: number) => string;
  pin: string;
  unpin: string;
  readOnlyTeamHint: string;
  deleteConfirmTitle: string;
  deleteConfirmOk: string;
  deleteSuccess: string;
  saveSuccess: string;
  createSuccess: string;
  // Editor modal
  createModalTitle: string;
  editModalTitle: string;
  scopeLabel: string;
  scopePrivateDesc: string;
  scopeTeamDesc: string;
  offlineScopeHint: string;
  categoryLabel: string;
  categoryPlaceholder: string;
  slashLabel: string;
  slashPlaceholder: string;
  slashHint: string;
  slashInvalid: string;
  descriptionLabel: string;
  descriptionPlaceholder: string;
  pinLabel: string;
  contentSyntaxHint: string;
  contentPlaceholder: string;
  insertMacroTitle: string;
  previewLabel: string;
  previewEmpty: string;
  detectedVarsLabel: (count: number) => string;
  detectedMacrosLabel: (count: number) => string;
  varConfigTitle: string;
  varTypeLabels: Record<PromptSnippetVariableType, string>;
  varLabelPlaceholder: string;
  varDefaultPlaceholder: string;
  varPlaceholderInput: string;
  varOptionsPlaceholder: string;
  varMinPlaceholder: string;
  varMaxPlaceholder: string;
  varPatternPlaceholder: string;
  varRequiredLabel: string;
  varSelectOptionsRequired: (name: string) => string;
  varMinMaxInvalid: (name: string) => string;
  varPatternInvalid: (name: string) => string;
  commitMessageLabel: string;
  commitMessagePlaceholder: string;
  titleRequired: string;
  contentRequired: string;
  // Variable fill modal
  fillVarsTitle: string;
  fillVarsSubtitle: string;
  varRequiredError: (name: string) => string;
  varDefaultHint: (val: string) => string;
  varRangeHint: (min?: number, max?: number) => string;
  varPatternHint: (pattern: string) => string;
  varInputPlaceholder: (name: string) => string;
  varBooleanTrue: string;
  varBooleanFalse: string;
  varInvalidNumber: string;
  varBelowMin: (min: number) => string;
  varAboveMax: (max: number) => string;
  varInvalidOption: (options: string[]) => string;
  varInvalidBoolean: string;
  varInvalidDate: string;
  varInvalidPattern: (pattern: string) => string;
  autoResolvedMacrosTitle: string;
  autoResolvedMacrosHint: string;
  macroAutoTag: string;
  macroEmptyTag: string;
  readClipboardButton: string;
  clearClipboardButton: string;
  clipboardLoadedLabel: string;
  clipboardUnavailable: string;
  macroDescriptions: Record<string, string>;
  livePreviewLabel: string;
  insertButton: string;
  renderFailed: string;
  // Version history drawer
  versionHistoryButton: string;
  versionHistoryTitle: string;
  versionLoading: string;
  versionEmpty: string;
  versionLatestTag: string;
  versionNoCommitMessage: string;
  versionCompareLabel: string;
  versionComparePrevious: string;
  versionCompareCurrent: string;
  versionCompareSpecific: (version: number) => string;
  versionDiffLoading: string;
  versionDiffEmpty: string;
  versionMetaTitleChanged: string;
  versionMetaSlashChanged: string;
  versionMetaVarsChanged: string;
  versionRestoreButton: string;
  versionRestoreCurrentHint: string;
  versionRestoreReadOnlyHint: string;
  versionRestoreConfirmTitle: (version: number) => string;
  versionRestoreConfirmDesc: string;
  versionRestoreConfirmOk: string;
  versionRestoreNotePlaceholder: string;
  versionRestoreSuccess: (fromVersion: number, newVersion: number) => string;
  versionLoadFailed: string;
  versionDiffFailed: string;
}

const ZH_TEXTS: PromptLibraryTexts = {
  scopeAll: '全部',
  scopePrivate: '我的私有',
  scopeTeam: '团队共享',
  scopePrivateTag: '私有',
  scopeTeamTag: '团队',
  categoryAll: '全部分类',
  categoryLabels: {
    general: '通用',
    ops: '运维巡检',
    dev: '研发提效',
    report: '汇报总结',
    review: '评审质检',
    support: '客服支持',
  },
  searchPlaceholder: '搜索标题、正文、分类或 /斜杠指令',
  syncBannerText: (count) => `检测到 ${count} 条本地旧常用语`,
  syncButton: '同步本地片段到云端',
  syncSuccess: (imported, skipped) =>
    skipped > 0
      ? `已同步 ${imported} 条到云端，跳过 ${skipped} 条重复项`
      : `已成功同步 ${imported} 条本地片段到云端`,
  syncFailed: '同步本地片段失败，请稍后重试',
  offlineNotice: '云端暂不可用，当前已回落至本地常用语',
  retry: '重试连接',
  loading: '正在加载指令片段…',
  emptyFiltered: '没有匹配的指令片段',
  emptyTeam: '暂无团队共享片段，可新建并设为「团队共享」',
  varBadge: (count) => `${count} 个参数`,
  macroBadge: (count) => `${count} 个宏`,
  usageTooltip: (count) => `已使用 ${count} 次`,
  pin: '置顶',
  unpin: '取消置顶',
  readOnlyTeamHint: '仅创建者或管理员可编辑',
  deleteConfirmTitle: '确认删除该指令片段？',
  deleteConfirmOk: '删除',
  deleteSuccess: '已删除指令片段',
  saveSuccess: '已更新指令片段',
  createSuccess: '已创建指令片段',
  createModalTitle: '新建指令片段',
  editModalTitle: '编辑指令片段',
  scopeLabel: '可见范围',
  scopePrivateDesc: '仅自己可见',
  scopeTeamDesc: '团队成员共享',
  offlineScopeHint: '当前为离线模式，仅保存到浏览器本地',
  categoryLabel: '分类',
  categoryPlaceholder: '选择或输入分类（如 ops、report）',
  slashLabel: '斜杠指令',
  slashPlaceholder: '例如 /weekly-ops（可选）',
  slashHint: '以 / 开头，支持小写字母、数字、连字符和下划线',
  slashInvalid: '斜杠指令需以 / 开头，仅允许字母、数字、- 或 _（最长 48 字符）',
  descriptionLabel: '使用说明（可选）',
  descriptionPlaceholder: '简述适用场景或预期产出',
  pinLabel: '置顶展示',
  contentSyntaxHint:
    '支持 {{var}} 与类型简写（如 {{env | select:staging,prod | default=staging}}）',
  contentPlaceholder:
    '例如：请排查 {{serviceName}} 在 {{env | select:staging,prod | default=staging}} 近 {{hours | number:min=1:max=168 | default=24}} 小时日志',
  insertMacroTitle: '插入上下文宏',
  previewLabel: '占位符与宏高亮预览',
  previewEmpty: '输入指令正文后将实时高亮识别 {{变量}} 与 {{上下文宏}}',
  detectedVarsLabel: (count) => `识别到 ${count} 个变量`,
  detectedMacrosLabel: (count) => `${count} 个上下文宏`,
  varConfigTitle: '参数类型、默认值与校验配置（可选）',
  varTypeLabels: {
    text: '单行文本',
    textarea: '多行文本',
    select: '下拉单选',
    number: '数值',
    date: '日期',
    boolean: '布尔开关',
  },
  varLabelPlaceholder: '展示名称',
  varDefaultPlaceholder: '默认值',
  varPlaceholderInput: '提示语（可选）',
  varOptionsPlaceholder: '下拉选项（逗号分隔，如 staging, prod）',
  varMinPlaceholder: '最小值',
  varMaxPlaceholder: '最大值',
  varPatternPlaceholder: '正则校验（如 ^INC-[0-9]+$）',
  varRequiredLabel: '必填',
  varSelectOptionsRequired: (name) =>
    `下拉参数「${name}」至少需要配置 1 个选项`,
  varMinMaxInvalid: (name) => `数值参数「${name}」的最小值不能大于最大值`,
  varPatternInvalid: (name) =>
    `参数「${name}」的正则表达式不合法或包含高风险嵌套量词`,
  commitMessageLabel: '版本提交说明（可选）',
  commitMessagePlaceholder: '例如：补充 prod 选项并加入时间窗约束',
  titleRequired: '请填写片段标题',
  contentRequired: '请填写指令正文',
  fillVarsTitle: '填写参数',
  fillVarsSubtitle: '填写下方参数后将渲染并插入输入框',
  varRequiredError: (name) => `请填写必填参数「${name}」`,
  varDefaultHint: (val) => `默认：${val}`,
  varRangeHint: (min, max) => {
    if (min !== undefined && max !== undefined) return `范围：${min} ~ ${max}`;
    if (min !== undefined) return `最小：${min}`;
    if (max !== undefined) return `最大：${max}`;
    return '';
  },
  varPatternHint: (pattern) => `格式：${pattern}`,
  varInputPlaceholder: (name) => `请输入 ${name}`,
  varBooleanTrue: '开启 (true)',
  varBooleanFalse: '关闭 (false)',
  varInvalidNumber: '必须是有效数值',
  varBelowMin: (min) => `不能小于 ${min}`,
  varAboveMax: (max) => `不能大于 ${max}`,
  varInvalidOption: (options) => `必须是允许的选项之一（${options.join(', ')}）`,
  varInvalidBoolean: '必须是 true 或 false',
  varInvalidDate: '必须是有效日期（YYYY-MM-DD）',
  varInvalidPattern: (pattern) => `不符合正则格式要求（${pattern}）`,
  autoResolvedMacrosTitle: '上下文宏（自动解析）',
  autoResolvedMacrosHint: '以下动态宏将在渲染时自动填充，无需手动输入',
  macroAutoTag: '自动解析',
  macroEmptyTag: '缺省为空',
  readClipboardButton: '读取剪贴板',
  clearClipboardButton: '清除',
  clipboardLoadedLabel: '已读取剪贴板',
  clipboardUnavailable: '无法读取剪贴板（浏览器不支持或未授权）',
  macroDescriptions: {
    CURRENT_DATE: '当前日期（YYYY-MM-DD）',
    CURRENT_TIME: '当前时间（24 小时制 HH:mm:ss）',
    CURRENT_DATETIME: '当前日期时间（YYYY-MM-DD HH:mm:ss）',
    CURRENT_TIMEZONE: '当前生效的 IANA 时区',
    USER_NAME: '当前登录用户名（服务端权威注入）',
    USER_ROLE: '当前登录用户角色（服务端权威注入）',
    ACTIVE_PROJECT: '当前工作台激活项目',
    ACTIVE_EMPLOYEE: '当前激活数字员工',
    SESSION_ID: '当前工作台会话 ID',
    CLIPBOARD: '客户端可选剪贴板文本',
    SELECTED_TEXT: '客户端可选选中文本',
  },
  livePreviewLabel: '实时渲染预览',
  insertButton: '渲染并插入',
  renderFailed: '渲染失败，请检查参数后重试',
  versionHistoryButton: '版本历史',
  versionHistoryTitle: '版本历史与差异对比',
  versionLoading: '正在加载版本历史…',
  versionEmpty: '暂无不可变历史快照',
  versionLatestTag: '当前最新',
  versionNoCommitMessage: '未填写修订说明',
  versionCompareLabel: '对比基线',
  versionComparePrevious: '上一版本',
  versionCompareCurrent: '当前生效版',
  versionCompareSpecific: (version) => `对比 v${version}`,
  versionDiffLoading: '正在计算行级差异…',
  versionDiffEmpty: '正文内容与对比基线完全一致',
  versionMetaTitleChanged: '标题已变更',
  versionMetaSlashChanged: '斜杠指令已变更',
  versionMetaVarsChanged: '变量配置已变更',
  versionRestoreButton: '回滚到此版本',
  versionRestoreCurrentHint: '已是当前最新版本',
  versionRestoreReadOnlyHint: '仅创建者或管理员可回滚版本',
  versionRestoreConfirmTitle: (version) => `确认回滚到 v${version}？`,
  versionRestoreConfirmDesc:
    '将恢复该版本的标题、正文、变量与斜杠指令，并追加写入新的不可变快照。',
  versionRestoreConfirmOk: '确认回滚',
  versionRestoreNotePlaceholder: '回滚原因说明（可选）',
  versionRestoreSuccess: (fromVersion, newVersion) =>
    `已回滚到 v${fromVersion}，生成新版本 v${newVersion}`,
  versionLoadFailed: '加载版本历史失败，请稍后重试',
  versionDiffFailed: '计算版本差异失败，请稍后重试',
};

const EN_TEXTS: PromptLibraryTexts = {
  scopeAll: 'All',
  scopePrivate: 'Private',
  scopeTeam: 'Team',
  scopePrivateTag: 'Private',
  scopeTeamTag: 'Team',
  categoryAll: 'All categories',
  categoryLabels: {
    general: 'General',
    ops: 'Ops',
    dev: 'Engineering',
    report: 'Reports',
    review: 'Review',
    support: 'Support',
  },
  searchPlaceholder: 'Search title, content, category or /command',
  syncBannerText: (count) => `${count} local prompt(s) found in browser`,
  syncButton: 'Sync local to cloud',
  syncSuccess: (imported, skipped) =>
    skipped > 0
      ? `Synced ${imported} snippet(s) to cloud (${skipped} skipped)`
      : `Synced ${imported} local snippet(s) to cloud`,
  syncFailed: 'Failed to sync local snippets. Please try again.',
  offlineNotice: 'Cloud unavailable — using local browser prompts',
  retry: 'Retry',
  loading: 'Loading prompt snippets…',
  emptyFiltered: 'No matching prompt snippets',
  emptyTeam: 'No team snippets yet — create one and share with team',
  varBadge: (count) => `${count} ${count === 1 ? 'var' : 'vars'}`,
  macroBadge: (count) => `${count} ${count === 1 ? 'macro' : 'macros'}`,
  usageTooltip: (count) => `Used ${count} ${count === 1 ? 'time' : 'times'}`,
  pin: 'Pin',
  unpin: 'Unpin',
  readOnlyTeamHint: 'Only the owner or an admin can edit',
  deleteConfirmTitle: 'Delete this prompt snippet?',
  deleteConfirmOk: 'Delete',
  deleteSuccess: 'Prompt snippet deleted',
  saveSuccess: 'Prompt snippet updated',
  createSuccess: 'Prompt snippet created',
  createModalTitle: 'New prompt snippet',
  editModalTitle: 'Edit prompt snippet',
  scopeLabel: 'Visibility',
  scopePrivateDesc: 'Only visible to you',
  scopeTeamDesc: 'Shared with your team',
  offlineScopeHint: 'Offline mode — saves to browser local storage only',
  categoryLabel: 'Category',
  categoryPlaceholder: 'Select or enter a category (e.g. ops, report)',
  slashLabel: 'Slash command',
  slashPlaceholder: 'e.g. /weekly-ops (optional)',
  slashHint: 'Starts with /, lowercase letters, digits, hyphens, or underscores',
  slashInvalid:
    'Slash command must start with / and use only letters, digits, - or _ (max 48 chars)',
  descriptionLabel: 'Description (optional)',
  descriptionPlaceholder: 'Short note on when to use this playbook',
  pinLabel: 'Pin to top',
  contentSyntaxHint:
    'Supports {{var}} & typed shorthand (e.g. {{env | select:staging,prod | default=staging}})',
  contentPlaceholder:
    'e.g. Inspect {{serviceName}} in {{env | select:staging,prod | default=staging}} over {{hours | number:min=1:max=168 | default=24}}h',
  insertMacroTitle: 'Insert Macro',
  previewLabel: 'Variable & macro highlight preview',
  previewEmpty:
    'Type prompt content to preview highlighted {{variables}} and {{MACROS}}',
  detectedVarsLabel: (count) =>
    `${count} ${count === 1 ? 'variable' : 'variables'} detected`,
  detectedMacrosLabel: (count) =>
    `${count} ${count === 1 ? 'macro' : 'macros'}`,
  varConfigTitle: 'Typed parameter controls & validation (optional)',
  varTypeLabels: {
    text: 'Text',
    textarea: 'Textarea',
    select: 'Select',
    number: 'Number',
    date: 'Date',
    boolean: 'Boolean',
  },
  varLabelPlaceholder: 'Display label',
  varDefaultPlaceholder: 'Default value',
  varPlaceholderInput: 'Placeholder (optional)',
  varOptionsPlaceholder: 'Options (comma-separated, e.g. staging, prod)',
  varMinPlaceholder: 'Min',
  varMaxPlaceholder: 'Max',
  varPatternPlaceholder: 'Regex pattern (e.g. ^INC-[0-9]+$)',
  varRequiredLabel: 'Required',
  varSelectOptionsRequired: (name) =>
    `Select parameter "${name}" requires at least 1 option`,
  varMinMaxInvalid: (name) =>
    `Number parameter "${name}" min cannot be greater than max`,
  varPatternInvalid: (name) =>
    `Parameter "${name}" has an invalid or unsafe regex pattern`,
  commitMessageLabel: 'Revision note (optional)',
  commitMessagePlaceholder:
    'e.g. Added prod option and hours range constraint',
  titleRequired: 'Please enter a title',
  contentRequired: 'Please enter prompt content',
  fillVarsTitle: 'Fill parameters',
  fillVarsSubtitle:
    'Fill in parameters below to render and insert into composer',
  varRequiredError: (name) => `Parameter "${name}" is required`,
  varDefaultHint: (val) => `Default: ${val}`,
  varRangeHint: (min, max) => {
    if (min !== undefined && max !== undefined) return `Range: ${min}..${max}`;
    if (min !== undefined) return `Min: ${min}`;
    if (max !== undefined) return `Max: ${max}`;
    return '';
  },
  varPatternHint: (pattern) => `Pattern: ${pattern}`,
  varInputPlaceholder: (name) => `Enter ${name}`,
  varBooleanTrue: 'Enabled (true)',
  varBooleanFalse: 'Disabled (false)',
  varInvalidNumber: 'Must be a valid number',
  varBelowMin: (min) => `Must be at least ${min}`,
  varAboveMax: (max) => `Must be at most ${max}`,
  varInvalidOption: (options) =>
    `Must be one of the allowed options (${options.join(', ')})`,
  varInvalidBoolean: 'Must be true or false',
  varInvalidDate: 'Must be a valid date (YYYY-MM-DD)',
  varInvalidPattern: (pattern) => `Does not match required pattern (${pattern})`,
  autoResolvedMacrosTitle: 'Auto-Resolved Macros',
  autoResolvedMacrosHint:
    'Automatically resolved at render time — no manual input needed',
  macroAutoTag: 'Auto',
  macroEmptyTag: 'Empty if unset',
  readClipboardButton: 'Read Clipboard',
  clearClipboardButton: 'Clear',
  clipboardLoadedLabel: 'Clipboard loaded',
  clipboardUnavailable:
    'Unable to read clipboard (unsupported or permission denied)',
  macroDescriptions: {
    CURRENT_DATE: 'Current date (YYYY-MM-DD)',
    CURRENT_TIME: 'Current time in 24h HH:mm:ss',
    CURRENT_DATETIME: 'Current date and time (YYYY-MM-DD HH:mm:ss)',
    CURRENT_TIMEZONE: 'Active IANA timezone identifier',
    USER_NAME: 'Authenticated username (server-authoritative)',
    USER_ROLE: 'Authenticated role (server-authoritative)',
    ACTIVE_PROJECT: 'Currently active project name',
    ACTIVE_EMPLOYEE: 'Currently active digital employee',
    SESSION_ID: 'Current workbench session ID',
    CLIPBOARD: 'Optional client clipboard text',
    SELECTED_TEXT: 'Optional client selected text',
  },
  livePreviewLabel: 'Live rendered preview',
  insertButton: 'Render & insert',
  renderFailed: 'Failed to render snippet. Please check parameters.',
  versionHistoryButton: 'Version History',
  versionHistoryTitle: 'Version History & Diff',
  versionLoading: 'Loading version history…',
  versionEmpty: 'No immutable version snapshots yet',
  versionLatestTag: 'Latest',
  versionNoCommitMessage: 'No revision note',
  versionCompareLabel: 'Compare against',
  versionComparePrevious: 'Previous version',
  versionCompareCurrent: 'Current live version',
  versionCompareSpecific: (version) => `Compare v${version}`,
  versionDiffLoading: 'Computing line diff…',
  versionDiffEmpty: 'Content matches the selected baseline exactly',
  versionMetaTitleChanged: 'Title changed',
  versionMetaSlashChanged: 'Slash command changed',
  versionMetaVarsChanged: 'Variables changed',
  versionRestoreButton: 'Restore Version',
  versionRestoreCurrentHint: 'Already at the latest version',
  versionRestoreReadOnlyHint: 'Only the owner or an admin can restore versions',
  versionRestoreConfirmTitle: (version) => `Restore version v${version}?`,
  versionRestoreConfirmDesc:
    'Restores title, content, variables, and slash command from this snapshot and records a new immutable version.',
  versionRestoreConfirmOk: 'Restore',
  versionRestoreNotePlaceholder: 'Restore reason (optional)',
  versionRestoreSuccess: (fromVersion, newVersion) =>
    `Restored from v${fromVersion} as new version v${newVersion}`,
  versionLoadFailed: 'Failed to load version history. Please try again.',
  versionDiffFailed: 'Failed to load version diff. Please try again.',
};

export function isZhLocale(language?: string): boolean {
  return (language ?? '').toLowerCase().startsWith('zh');
}

export function getPromptLibraryTexts(language?: string): PromptLibraryTexts {
  return isZhLocale(language) ? ZH_TEXTS : EN_TEXTS;
}

export function formatCategoryLabel(
  category: string,
  texts: PromptLibraryTexts,
): string {
  const key = category.trim().toLowerCase();
  return texts.categoryLabels[key] ?? category;
}
