/**
 * Git 变更审阅面板的独立 zh/en 文案表。
 * 刻意不碰公共 i18n / texts.ts：这里只服务本切片，增键不污染其它 agent 的写域。
 */
import { getRendererLocale } from '../../i18n';

export type GitDiffReviewKey =
  | 'title'
  | 'staged'
  | 'sourceLabel'
  | 'sourceWorktree'
  | 'sourceStaged'
  | 'refresh'
  | 'close'
  | 'locate'
  | 'open'
  | 'loading'
  | 'emptyPath'
  | 'bridgeMissing'
  | 'noChanges'
  | 'truncated'
  | 'errorPrefix';

const ZH: Record<GitDiffReviewKey, string> = {
  title: 'Git 变更审阅',
  staged: '已暂存',
  sourceLabel: '差异来源',
  sourceWorktree: '工作树',
  sourceStaged: '已暂存',
  refresh: '刷新',
  close: '关闭',
  locate: '在文件树定位',
  open: '打开文件',
  loading: '正在读取差异…',
  emptyPath: '未选择文件',
  bridgeMissing: '当前版本不支持读取 Git 差异，请升级桌面客户端',
  noChanges: '此文件当前没有可展示的差异',
  truncated: '差异过大，仅展示前 {0} 行（共 {1} 行）',
  errorPrefix: '读取失败：{0}',
};

const EN: Record<GitDiffReviewKey, string> = {
  title: 'Git Change Review',
  staged: 'Staged',
  sourceLabel: 'Diff source',
  sourceWorktree: 'Working tree',
  sourceStaged: 'Staged',
  refresh: 'Refresh',
  close: 'Close',
  locate: 'Locate in file tree',
  open: 'Open file',
  loading: 'Loading diff…',
  emptyPath: 'No file selected',
  bridgeMissing: 'This client version cannot read Git diffs; please update the desktop app',
  noChanges: 'No displayable changes for this file',
  truncated: 'Diff is too large; showing the first {0} lines of {1}',
  errorPrefix: 'Read failed: {0}',
};

/** 极简占位替换；按当前渲染语言分表，缺参留空串。 */
export function tGitDiff(key: GitDiffReviewKey, ...args: Array<string | number>): string {
  const table = getRendererLocale() === 'en' ? EN : ZH;
  return table[key].replace(/\{(\d+)\}/g, (_m, i: string) => {
    const value = args[Number(i)];
    return value === undefined ? '' : String(value);
  });
}
