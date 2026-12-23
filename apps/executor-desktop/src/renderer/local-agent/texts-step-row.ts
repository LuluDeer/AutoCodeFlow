/**
 * W3 步骤行人话化文案（zh/en 成对）。
 *
 * 只服务 shared-step-row / step-row-parts / step-row-human：折叠行只说
 * 「做了什么、成没成」，路径/命令/token/耗时等开发者字段只进展开的
 * 技术详情层。刻意不碰既有 texts.ts（其他切片在维护）。
 */
import { getRendererLocale } from '../i18n';

export type StepRowTextKey =
  | 'stepRow.status.done'
  | 'stepRow.status.failed'
  | 'stepRow.status.cancelled'
  | 'stepRow.status.running'
  | 'stepRow.action.read'
  | 'stepRow.action.readNamed'
  | 'stepRow.action.search'
  | 'stepRow.action.edit'
  | 'stepRow.action.editNamed'
  | 'stepRow.action.run'
  | 'stepRow.action.verify'
  | 'stepRow.action.file'
  | 'stepRow.action.fileNamed'
  | 'stepRow.action.tool'
  | 'stepRow.action.system'
  | 'stepRow.group.done'
  | 'stepRow.group.doneTimed'
  | 'stepRow.group.failed'
  | 'stepRow.group.cancelled'
  | 'stepRow.group.running'
  | 'stepRow.duration.underSecond'
  | 'stepRow.duration.seconds'
  | 'stepRow.duration.minutes'
  | 'stepRow.meta.title'
  | 'stepRow.meta.tool'
  | 'stepRow.meta.target'
  | 'stepRow.meta.duration'
  | 'stepRow.meta.usage'
  | 'stepRow.meta.changes';

const ZH: Record<StepRowTextKey, string> = {
  'stepRow.status.done': '已完成',
  'stepRow.status.failed': '没成功',
  'stepRow.status.cancelled': '已取消',
  'stepRow.status.running': '进行中',
  'stepRow.action.read': '查看文件',
  'stepRow.action.readNamed': '查看 {0}',
  'stepRow.action.search': '查找内容',
  'stepRow.action.edit': '修改文件',
  'stepRow.action.editNamed': '修改 {0}',
  'stepRow.action.run': '运行命令',
  'stepRow.action.verify': '检查结果',
  'stepRow.action.file': '处理文件',
  'stepRow.action.fileNamed': '处理 {0}',
  'stepRow.action.tool': '执行一步',
  'stepRow.action.system': '系统提示',
  'stepRow.group.done': '已完成 {0} 步',
  'stepRow.group.doneTimed': '已完成 {0} 步 · 用时约 {1}',
  'stepRow.group.failed': '有 {0} 步没成功 · 共 {1} 步',
  'stepRow.group.cancelled': '已取消 · 共 {0} 步',
  'stepRow.group.running': '正在进行 · 已完成 {0}/{1} 步',
  'stepRow.duration.underSecond': '不到 1 秒',
  'stepRow.duration.seconds': '{0} 秒',
  'stepRow.duration.minutes': '{0} 分 {1} 秒',
  'stepRow.meta.title': '技术详情',
  'stepRow.meta.tool': '工具',
  'stepRow.meta.target': '目标',
  'stepRow.meta.duration': '耗时',
  'stepRow.meta.usage': '用量',
  'stepRow.meta.changes': '变更',
};

const EN: Record<StepRowTextKey, string> = {
  'stepRow.status.done': 'Done',
  'stepRow.status.failed': "Didn't work",
  'stepRow.status.cancelled': 'Cancelled',
  'stepRow.status.running': 'In progress',
  'stepRow.action.read': 'View files',
  'stepRow.action.readNamed': 'View {0}',
  'stepRow.action.search': 'Search content',
  'stepRow.action.edit': 'Edit files',
  'stepRow.action.editNamed': 'Edit {0}',
  'stepRow.action.run': 'Run a command',
  'stepRow.action.verify': 'Check results',
  'stepRow.action.file': 'Handle files',
  'stepRow.action.fileNamed': 'Handle {0}',
  'stepRow.action.tool': 'Run a step',
  'stepRow.action.system': 'System note',
  'stepRow.group.done': 'Finished {0} steps',
  'stepRow.group.doneTimed': 'Finished {0} steps · about {1}',
  'stepRow.group.failed': "{0} of {1} steps didn't work",
  'stepRow.group.cancelled': 'Cancelled · {0} steps',
  'stepRow.group.running': 'Working · {0} of {1} steps done',
  'stepRow.duration.underSecond': 'under 1s',
  'stepRow.duration.seconds': '{0}s',
  'stepRow.duration.minutes': '{0}m {1}s',
  'stepRow.meta.title': 'Technical details',
  'stepRow.meta.tool': 'Tool',
  'stepRow.meta.target': 'Target',
  'stepRow.meta.duration': 'Time',
  'stepRow.meta.usage': 'Usage',
  'stepRow.meta.changes': 'Changes',
};

/** 极简占位替换：{0}/{1} 按顺序填，缺参留空串。按当前渲染语言分表。 */
export function tStepRow(key: StepRowTextKey, ...args: Array<string | number>): string {
  const table = getRendererLocale() === 'en' ? EN : ZH;
  return table[key].replace(/\{(\d+)\}/g, (_m, i: string) => {
    const value = args[Number(i)];
    return value === undefined ? '' : String(value);
  });
}
