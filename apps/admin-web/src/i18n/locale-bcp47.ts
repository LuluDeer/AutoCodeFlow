/**
 * BCP-47 locale normalization and document locale/direction sync.
 *
 * Product baseline: 'zh' (zh-CN) and 'en' (en-US) are the only supported UI
 * languages. Any unknown, malformed or unsupported tag fails closed rather
 * than guessing a language (e.g. 'fr-FR' must not silently become Chinese).
 */
export type AppLocale = 'zh' | 'en';
export type IntlLocale = 'zh-CN' | 'en-US';
export type DocumentDirection = 'ltr' | 'rtl';

const BCP47_TAG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const MAX_TAG_LENGTH = 35;

/** Normalize a BCP-47 tag to a supported app locale, or null if unsupported. */
export function normalizeLocale(value: unknown): AppLocale | null {
  if (typeof value !== 'string') return null;
  const tag = value.trim();
  if (!tag || tag.length > MAX_TAG_LENGTH || !BCP47_TAG.test(tag)) return null;
  const primary = tag.split('-')[0].toLowerCase();
  if (primary === 'zh') return 'zh';
  if (primary === 'en') return 'en';
  return null;
}

/** Map a locale tag to the Intl locale used by date/number formatters. */
export function intlLocaleFor(value: unknown): IntlLocale {
  return normalizeLocale(value) === 'en' ? 'en-US' : 'zh-CN';
}

/** Document `lang` tag (existing contract: en -> 'en', zh -> 'zh-CN'). */
export function documentLangFor(value: unknown): string {
  return normalizeLocale(value) === 'en' ? 'en' : 'zh-CN';
}

/** Both supported UI languages are LTR; unknown tags fail closed to 'ltr'. */
export function documentDirectionFor(value: unknown): DocumentDirection {
  void value;
  return 'ltr';
}

/** Sync document.documentElement.lang and dir; returns the resolved app locale. */
export function applyDocumentLocale(
  value: unknown,
  doc: Document | null | undefined = typeof document === 'undefined' ? null : document,
): AppLocale {
  const resolved: AppLocale = normalizeLocale(value) ?? 'zh';
  if (doc?.documentElement) {
    doc.documentElement.lang = documentLangFor(resolved);
    doc.documentElement.dir = documentDirectionFor(resolved);
  }
  return resolved;
}
