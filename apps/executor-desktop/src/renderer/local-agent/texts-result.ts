/**
 * 结果可用性文案（一键复制 / Markdown 导出 / 文件树筛选 / 打开目录）。
 * 独立 tResult：zh/en 成对，缺键回退键名；不碰 texts.ts / texts-* 既有表。
 */
import { resolveRendererLocale } from '../i18n';

export type ResultTextKey =
  | 'result.copy.button'
  | 'result.copy.busy'
  | 'result.copy.ok'
  | 'result.copy.fail'
  | 'result.copy.noBridge'
  | 'result.md.button'
  | 'result.md.busy'
  | 'result.md.ok'
  | 'result.md.fail'
  | 'result.files.all'
  | 'result.files.changed'
  | 'result.files.changedEmpty'
  | 'result.files.openDir'
  | 'result.files.openDirFail'
  | 'result.files.noBridge'
  | 'result.files.revealOk';

const ZH: Record<ResultTextKey, string> = {
  'result.copy.button': '复制结论',
  'result.copy.busy': '复制中…',
  'result.copy.ok': '结论已复制',
  'result.copy.fail': '复制失败',
  'result.copy.noBridge': '当前桥不支持复制，请更新执行器桌面端',
  'result.md.button': '导出 Markdown 报告',
  'result.md.busy': '生成中…',
  'result.md.ok': '报告已下载',
  'result.md.fail': '报告导出失败',
  'result.files.all': '全部文件',
  'result.files.changed': '仅本次改动',
  'result.files.changedEmpty': '本次会话没有可识别的文件改动',
  'result.files.openDir': '打开所在目录',
  'result.files.openDirFail': '打开目录失败',
  'result.files.noBridge': '当前桥不支持打开目录，请更新执行器桌面端',
  'result.files.revealOk': '已打开所在目录',
};

const EN: Record<ResultTextKey, string> = {
  'result.copy.button': 'Copy result',
  'result.copy.busy': 'Copying…',
  'result.copy.ok': 'Result copied',
  'result.copy.fail': 'Copy failed',
  'result.copy.noBridge': 'Copy is unavailable in this bridge; update the desktop executor',
  'result.md.button': 'Export Markdown report',
  'result.md.busy': 'Generating…',
  'result.md.ok': 'Report downloaded',
  'result.md.fail': 'Report export failed',
  'result.files.all': 'All files',
  'result.files.changed': 'Changed this run',
  'result.files.changedEmpty': 'No identifiable file changes in this session',
  'result.files.openDir': 'Open containing folder',
  'result.files.openDirFail': 'Failed to open folder',
  'result.files.noBridge': 'Opening folders is unavailable in this bridge; update the desktop executor',
  'result.files.revealOk': 'Containing folder opened',
};

/** 与 lt/createCfgTexts 同口径：SSR/selftest 无 navigator 时按 zh；缺键回退键名。 */
export function tResult(key: ResultTextKey, ...args: (string | number | boolean)[]): string {
  const locale = typeof navigator === 'undefined' ? 'zh' : resolveRendererLocale(() => navigator.language);
  const entry = (locale === 'en' ? EN : ZH)[key];
  return entry === undefined ? key : entry.replace(/\{(\d+)\}/g, (_m, i: string) => String(args[Number(i)] ?? ''));
}
