/**
 * 工作台指令片段 / 参数化 Playbook 库的组件内双语词表（zh / en）。
 *
 * 与全局 `workbenchPrefs.library.*` 既有词条互补：不修改全局 locales 文件，
 * 随 `i18n.language` 自动切换中英文。
 */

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
  previewLabel: string;
  previewEmpty: string;
  detectedVarsLabel: (count: number) => string;
  varConfigTitle: string;
  varLabelPlaceholder: string;
  varDefaultPlaceholder: string;
  varRequiredLabel: string;
  titleRequired: string;
  contentRequired: string;
  // Variable fill modal
  fillVarsTitle: string;
  fillVarsSubtitle: string;
  varRequiredError: (name: string) => string;
  varDefaultHint: (val: string) => string;
  varInputPlaceholder: (name: string) => string;
  livePreviewLabel: string;
  insertButton: string;
  renderFailed: string;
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
  slashInvalid: '斜杠指令需以 / 开头，仅允许字母、数字、- 和 _（最多 48 字符）',
  descriptionLabel: '说明（可选）',
  descriptionPlaceholder: '简述该片段的适用场景或使用提示',
  pinLabel: '置顶展示',
  contentSyntaxHint: '使用 {{变量名}} 声明动态参数，如 {{serviceName}}',
  contentPlaceholder: '例如：请检查 {{serviceName}} 最近 {{window}} 的错误日志并输出排查建议',
  previewLabel: '模板变量预览',
  previewEmpty: '输入正文后将在此实时高亮展示 {{变量}} 占位符',
  detectedVarsLabel: (count) => `识别到 ${count} 个变量`,
  varConfigTitle: '参数配置（可选）',
  varLabelPlaceholder: '展示名称',
  varDefaultPlaceholder: '默认值',
  varRequiredLabel: '必填',
  titleRequired: '请填写片段标题',
  contentRequired: '请填写指令正文',
  fillVarsTitle: '填写参数',
  fillVarsSubtitle: '填写下方参数后将渲染并插入输入框',
  varRequiredError: (name) => `请填写必填参数「${name}」`,
  varDefaultHint: (val) => `默认：${val}`,
  varInputPlaceholder: (name) => `请输入 ${name}`,
  livePreviewLabel: '实时渲染预览',
  insertButton: '渲染并插入',
  renderFailed: '渲染失败，请检查参数后重试',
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
  contentSyntaxHint: 'Use {{varName}} for dynamic parameters, e.g. {{serviceName}}',
  contentPlaceholder:
    'e.g. Check {{serviceName}} error logs over {{window}} and summarize root causes',
  previewLabel: 'Variable highlight preview',
  previewEmpty: 'Type prompt content to preview highlighted {{variable}} placeholders',
  detectedVarsLabel: (count) =>
    `${count} ${count === 1 ? 'variable' : 'variables'} detected`,
  varConfigTitle: 'Parameter defaults & validation (optional)',
  varLabelPlaceholder: 'Display label',
  varDefaultPlaceholder: 'Default value',
  varRequiredLabel: 'Required',
  titleRequired: 'Please enter a title',
  contentRequired: 'Please enter prompt content',
  fillVarsTitle: 'Fill parameters',
  fillVarsSubtitle: 'Fill in parameters below to render and insert into composer',
  varRequiredError: (name) => `Parameter "${name}" is required`,
  varDefaultHint: (val) => `Default: ${val}`,
  varInputPlaceholder: (name) => `Enter ${name}`,
  livePreviewLabel: 'Live rendered preview',
  insertButton: 'Render & insert',
  renderFailed: 'Failed to render snippet. Please check parameters.',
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
