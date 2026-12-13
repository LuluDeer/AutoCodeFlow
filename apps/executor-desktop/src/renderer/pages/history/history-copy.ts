/**
 * 历史页文案取值：新键放 local-agent/texts.ts（i18n.ts 是零余额棘轮文件），
 * 旧键回退 createCfgTexts 的既有 history.* / historyx.* 表。
 */
import { resolveRendererLocale, type RendererLocale } from '../../i18n';
import { ltForLocale } from '../../local-agent/texts';

type Translate = (key: string, ...args: (string | number | boolean)[]) => string;

export function createHistoryTexts(cfg: Translate, locale: RendererLocale = resolveRendererLocale(() => navigator.language)): Translate {
  return (key, ...args) => {
    const local = ltForLocale(locale, key as Parameters<typeof ltForLocale>[1], ...args);
    return local === key ? cfg(key, ...args) : local;
  };
}
