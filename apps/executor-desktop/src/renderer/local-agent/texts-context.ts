/**
 * 文件正文注入 / token 成本的独立文案。
 * 刻意不碰既有 texts.ts：那份由其他 agent 维护，这里只服务本切片的 UI。
 */

export type CtxTextKey =
  | 'ctx.files.injected'
  | 'ctx.files.pending'
  | 'ctx.files.truncated'
  | 'ctx.files.omitted'
  | 'ctx.files.failed'
  | 'ctx.files.reading'
  | 'ctx.files.unavailable'
  | 'ctx.usage.title'
  | 'ctx.usage.empty'
  | 'ctx.usage.tokens'
  | 'ctx.usage.cost'
  | 'ctx.usage.missing';

const ZH: Record<CtxTextKey, string> = {
  'ctx.files.injected': '已注入 {0} 个文件 / 共 {1} 字符',
  'ctx.files.pending': '待注入 {0} 个文件 / 共 {1} 字符',
  'ctx.files.truncated': '已截断',
  'ctx.files.omitted': '超出总量，未注入',
  'ctx.files.failed': '读取失败，未注入',
  'ctx.files.reading': '正文读取中',
  'ctx.files.unavailable': '文件读取桥不可用',
  'ctx.usage.title': '本步用量 / 成本',
  'ctx.usage.empty': '暂无步骤',
  'ctx.usage.tokens': '输入 {0} · 输出 {1} · 合计 {2}',
  'ctx.usage.cost': '成本 {0}',
  'ctx.usage.missing': '—',
};

/** 极简占位替换：{0}/{1} 按顺序填，缺参留空串。 */
export function tCtx(key: CtxTextKey, ...args: Array<string | number>): string {
  return ZH[key].replace(/\{(\d+)\}/g, (_m, i: string) => {
    const value = args[Number(i)];
    return value === undefined ? '' : String(value);
  });
}

/** 只有真实存在的有限数字才显示；其余一律「—」，不伪造 0。 */
export function ctxNumber(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? String(value)
    : tCtx('ctx.usage.missing');
}

/** 成本同样不推算：字段缺失就是「—」，有值才带美元符号。 */
export function ctxCost(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? `$${value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`
    : tCtx('ctx.usage.missing');
}
