/**
 * C1 员工会话全文检索 —— 模块局部双语文案（不进共享 texts.ts，不新增 EmployeeTextKey）。
 * 口径与 `employee/texts.ts` 一致：zh/en 成对，缺键回退键名；selftest 核对键位一致。
 */
import { resolveRendererLocale } from '../i18n';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'search.entry': '搜索',
  'search.title': '搜索会话',
  'search.subtitle': '跨你的全部员工会话检索消息；点击命中可定位到对应步骤。',
  'search.queryLabel': '检索关键词',
  'search.queryPlaceholder': '输入关键词（如：预算、订单号）',
  'search.roleLabel': '消息角色',
  'search.role.all': '全部角色',
  'search.role.system': '系统',
  'search.role.user': '用户',
  'search.role.assistant': '助手',
  'search.role.tool': '工具',
  'search.submit': '搜索',
  'search.searching': '检索中…',
  'search.loadMore': '加载更多',
  'search.loadingMore': '加载中…',
  'search.emptyInitial': '输入关键词开始检索',
  'search.emptyInitialHint': '只检索你本人可见的员工会话。',
  'search.empty': '没有找到匹配的消息',
  'search.emptyHint': '换个关键词，或调整角色筛选后再试。',
  'search.total': (n: string | number | boolean) => `共 ${n} 条命中`,
  'search.loaded': (n: string | number | boolean) => `已加载 ${n} 条`,
  'search.seq': (n: string | number | boolean) => `第 ${n} 步`,
  'search.session': (short: string | number | boolean) => `会话 ${short}`,
  'search.resolving': '正在定位所属员工…',
  'search.resolveFailed':
    '无法确定该命中会话所属的员工，未打开会话。会话可能已删除或无权查看。',
  'search.noQuery': '请输入检索关键词',
  'search.scopeHint': '范围：你本人可见的全部员工会话',
  'search.close': '关闭',
  'search.retry': '重试',
} satisfies Record<string, TextEntry>;


const EN: Record<SessionSearchTextKey, TextEntry> = {
  'search.entry': 'Search',
  'search.title': 'Search conversations',
  'search.subtitle': 'Search messages across all your employee conversations; click a hit to jump to its step.',
  'search.queryLabel': 'Search keywords',
  'search.queryPlaceholder': 'Enter keywords (e.g. budget, order number)',
  'search.roleLabel': 'Message role',
  'search.role.all': 'All roles',
  'search.role.system': 'System',
  'search.role.user': 'User',
  'search.role.assistant': 'Assistant',
  'search.role.tool': 'Tool',
  'search.submit': 'Search',
  'search.searching': 'Searching…',
  'search.loadMore': 'Load more',
  'search.loadingMore': 'Loading…',
  'search.emptyInitial': 'Enter keywords to search',
  'search.emptyInitialHint': 'Only employee conversations you can see are searched.',
  'search.empty': 'No matching messages',
  'search.emptyHint': 'Try another keyword or change the role filter.',
  'search.total': (n: string | number | boolean) => `${n} matches`,
  'search.loaded': (n: string | number | boolean) => `${n} loaded`,
  'search.seq': (n: string | number | boolean) => `Step ${n}`,
  'search.session': (short: string | number | boolean) => `Session ${short}`,
  'search.resolving': 'Resolving the owning employee…',
  'search.resolveFailed':
    'Could not determine which employee this session belongs to, so it was not opened. It may have been deleted or be inaccessible.',
  'search.noQuery': 'Enter search keywords',
  'search.scopeHint': 'Scope: all employee conversations visible to you',
  'search.close': 'Close',
  'search.retry': 'Retry',
};

export type SessionSearchTextKey = keyof typeof ZH;

export const SESSION_SEARCH_TEXTS = { zh: ZH, en: EN } as const;

/** 当前界面语言下的检索文案（locale 判定失败一律回落中文，与 texts.ts 一致）。 */
export function tSessionSearch(
  key: SessionSearchTextKey,
  ...args: (string | number | boolean)[]
): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = SESSION_SEARCH_TEXTS[locale][key] as TextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}
