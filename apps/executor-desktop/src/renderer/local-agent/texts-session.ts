/**
 * 会话留存切片专属文案（zh/en 成对）。
 * 不碰 texts.ts（其它 agent 拥有）；缺键回退键名，口径与 createCfgTexts 一致。
 */
import { resolveRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH: Record<string, TextEntry> = {
  'localWb3.search.placeholder': '搜索会话（标题 / 目标）',
  'localWb3.search.empty': '没有匹配的会话',
  'localWb3.session.rename': '重命名',
  'localWb3.session.renameHint': '双击标题或点此重命名',
  'localWb3.session.export': '导出 JSON',
  'localWb3.session.exportAll': '导出总览 JSON',
  'localWb3.session.exportFailed': '导出会话失败',
  'localWb3.session.deleted': '已删除',
  'localWb3.session.restore': '恢复',
  'localWb3.session.purge': '彻底删除',
  'localWb3.session.showDeleted': '显示已删除',
  'localWb3.session.hideDeleted': '隐藏已删除',
  'localWb3.session.confirmPurge': '彻底删除后不可恢复，确定继续？',
  'localWb3.guide.title': '第一次使用？4 步跑通本地工作台',
  'localWb3.guide.subtitle': '按顺序点每一步，完成后打勾；全部就绪后写目标即可创建。',
  'localWb3.guide.step1': '配置模型 provider',
  'localWb3.guide.step1Detail': '至少启用一个本地模型，或用已连接的中台模型。',
  'localWb3.guide.step2': '选择工作区目录',
  'localWb3.guide.step2Detail': '选一个本地目录作为任务工作区。',
  'localWb3.guide.step3': '启用沙箱执行',
  'localWb3.guide.step3Detail': '把权限档位切到 standard + sandbox，任务才能执行代码。',
  'localWb3.guide.step4': '写第一个目标并创建',
  'localWb3.guide.step4Detail': '一句话描述要做什么，点击创建开始。',
  'localWb3.guide.goConfig': '去配置',
  'localWb3.guide.pick': '选目录',
  'localWb3.guide.enableExec': '一键启用',
  'localWb3.guide.goalPlaceholder': '例如：在当前工作区统计代码行数并写入 report.md',
  'localWb3.guide.create': '创建会话',
  'localWb3.guide.done': '已完成',
  'localWb3.guide.todo': '待完成',
  // ONE-LINE-START：离线首启文案（zh/en 成对，缺键回退键名由 tSession 兜底）
  'localWb3.wizard.skip': '跳过，仅本地使用',
  'localWb3.wizard.offlineHint': '无需连接中台即可进入本地工作台。创建首个任务前需配置模型，也可以稍后连接中台。',
  'localWb3.connect.advanced': '连接中台（高级）',
  'localWb3.guide.inlineTitle': '开工前 3 件事',
  'localWb3.guide.ready': '就绪：写一句话目标即可创建',
  'localWb3.guide.missing': (items) => `创建还缺：${items}`,
  'localWb3.guide.execAutoShort': '首次创建自动开启',
  'localWb3.guide.goActionGoal': '去填写',
  'localWb3.guide.execAuto': '沙箱执行将在首次创建时自动开启（可在设置中降级）',
  'localWb3.guide.execGrantFailed': '沙箱执行授权失败，已停止创建；可在设置页手动授权后重试',
  'localWb3.new.options': '选项',
  'localWb3.new.collapse': '收起选项',
  'localWb3.fork.button': '从这里重试',
  'localWb3.fork.hint': '复制到这里为止的历史并自动起跑新会话，原会话不变',
  'localWb3.fork.failed': '从这里重试失败',
  'localWb3.fork.unavailable': '当前版本不支持分支重试',
};

const EN: Record<string, TextEntry> = {
  'localWb3.search.placeholder': 'Search sessions (title / goal)',
  'localWb3.search.empty': 'No matching sessions',
  'localWb3.session.rename': 'Rename',
  'localWb3.session.renameHint': 'Double-click the title or click here to rename',
  'localWb3.session.export': 'Export JSON',
  'localWb3.session.exportAll': 'Export all as JSON',
  'localWb3.session.exportFailed': 'Failed to export session',
  'localWb3.session.deleted': 'Deleted',
  'localWb3.session.restore': 'Restore',
  'localWb3.session.purge': 'Delete forever',
  'localWb3.session.showDeleted': 'Show deleted',
  'localWb3.session.hideDeleted': 'Hide deleted',
  'localWb3.session.confirmPurge': 'This cannot be undone. Delete forever?',
  'localWb3.guide.title': 'First time here? 4 steps to get started',
  'localWb3.guide.subtitle': 'Tap each step to complete it; a checkmark shows progress. Then write your first goal.',
  'localWb3.guide.step1': 'Configure a model provider',
  'localWb3.guide.step1Detail': 'Enable one local model, or use a connected platform model.',
  'localWb3.guide.step2': 'Choose a workspace folder',
  'localWb3.guide.step2Detail': 'Pick a local directory for your tasks.',
  'localWb3.guide.step3': 'Enable sandbox execution',
  'localWb3.guide.step3Detail': 'Switch to standard + sandbox so tasks can run code.',
  'localWb3.guide.step4': 'Write your first goal and create',
  'localWb3.guide.step4Detail': 'Describe the task in one sentence, then click Create.',
  'localWb3.guide.goConfig': 'Open config',
  'localWb3.guide.pick': 'Choose folder',
  'localWb3.guide.enableExec': 'Enable now',
  'localWb3.guide.goalPlaceholder': 'e.g. Count lines of code in this workspace and write report.md',
  'localWb3.guide.create': 'Create session',
  'localWb3.guide.done': 'Done',
  'localWb3.guide.todo': 'To do',
  'localWb3.wizard.skip': 'Skip and use locally',
  'localWb3.wizard.offlineHint': 'No platform connection is needed to open the local workbench. Set up a model before starting your first task. You can connect to the platform later.',
  'localWb3.connect.advanced': 'Connect platform (advanced)',
  'localWb3.guide.inlineTitle': '3 things before you start',
  'localWb3.guide.ready': 'Ready: write a one-line goal and create',
  'localWb3.guide.missing': (items) => `Still needed before create: ${items}`,
  'localWb3.guide.execAutoShort': 'auto-enabled on first create',
  'localWb3.guide.goActionGoal': 'Write goal',
  'localWb3.guide.execAuto': 'Sandbox execution is enabled on first create (downgrade in settings).',
  'localWb3.guide.execGrantFailed': 'Sandbox authorization failed; create stopped. Grant manually in settings and retry.',
  'localWb3.new.options': 'Options',
  'localWb3.new.collapse': 'Hide options',
  'localWb3.fork.button': 'Retry from here',
  'localWb3.fork.hint': 'Fork a new session up to this step and auto-start; the original stays unchanged',
  'localWb3.fork.failed': 'Failed to fork session',
  'localWb3.fork.unavailable': 'Branch retry unavailable in this build',
};

/** 与 texts.ts / createCfgTexts 同口径：缺键回退键名；SSR/无 navigator 时按 zh。 */
export function tSession(key: string, ...args: (string | number | boolean)[]): string {
  const locale = typeof navigator === 'undefined' ? 'zh' : resolveRendererLocale(() => navigator.language);
  const entry = (locale === 'en' ? EN : ZH)[key];
  if (entry == null) return key;
  return typeof entry === 'function' ? String(entry(...args)) : entry;
}
