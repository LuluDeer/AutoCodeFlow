import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { detectLanguage, setLanguage, STORAGE_KEY } from '../i18n';
import {
  applyDocumentLocale,
  documentLangFor,
  documentDirectionFor,
  intlLocaleFor,
  normalizeLocale,
} from '../i18n/locale-bcp47';
import { currentLocale } from '../utils/locale';

describe('BCP-47 locale normalization', () => {
  it.each([
    ['zh', 'zh'],
    ['en', 'en'],
    ['zh-CN', 'zh'],
    ['zh-Hans-CN', 'zh'],
    ['zh-TW', 'zh'],
    ['en-US', 'en'],
    ['en-GB', 'en'],
    ['  ZH-cn  ', 'zh'],
    ['EN', 'en'],
  ])('normalizes supported tag %s to %s', (input, expected) => {
    expect(normalizeLocale(input)).toBe(expected);
  });

  it.each([
    null,
    undefined,
    42,
    {},
    [],
    '',
    '   ',
    'fr',
    'fr-FR',
    'ja-JP',
    'zh_CN',
    '__proto__',
    'constructor',
    'zh-CN;rtl',
    'zh<script>',
    'zh-CN-x-' + 'a'.repeat(40),
  ])('fails closed for invalid or unsupported tag %s', (input) => {
    expect(normalizeLocale(input)).toBeNull();
  });

  it('maps to Intl locales with zh-CN as fail-closed default', () => {
    expect(intlLocaleFor('zh-CN')).toBe('zh-CN');
    expect(intlLocaleFor('en-US')).toBe('en-US');
    expect(intlLocaleFor('fr-FR')).toBe('zh-CN');
    expect(intlLocaleFor(null)).toBe('zh-CN');
  });

  it('keeps the existing document lang contract (en -> en, zh -> zh-CN)', () => {
    expect(documentLangFor('en-US')).toBe('en');
    expect(documentLangFor('zh-CN')).toBe('zh-CN');
    expect(documentLangFor('fr-FR')).toBe('zh-CN');
  });

  it('keeps document direction LTR for all supported and unknown tags', () => {
    expect(documentDirectionFor('zh')).toBe('ltr');
    expect(documentDirectionFor('en-US')).toBe('ltr');
    expect(documentDirectionFor('ar-SA')).toBe('ltr');
  });

  it('syncs html lang and dir on a supplied document and returns resolved locale', () => {
    const doc = {
      documentElement: { lang: 'ar', dir: 'rtl' },
    } as unknown as Document;
    expect(applyDocumentLocale('en-US', doc)).toBe('en');
    expect(doc.documentElement.lang).toBe('en');
    expect(doc.documentElement.dir).toBe('ltr');

    expect(applyDocumentLocale('fr-FR', doc)).toBe('zh');
    expect(doc.documentElement.lang).toBe('zh-CN');
    expect(doc.documentElement.dir).toBe('ltr');
  });

  it('does not throw when no document is available', () => {
    expect(applyDocumentLocale('en', null)).toBe('en');
    expect(applyDocumentLocale(undefined, undefined)).toBe('zh');
  });
});

describe('i18n init wiring', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.lang = 'zh-CN';
    document.documentElement.dir = 'rtl';
    i18n.changeLanguage('zh');
  });

  afterEach(() => {
    localStorage.clear();
    document.documentElement.dir = 'ltr';
  });

  it('normalizes saved BCP-47 tag in detectLanguage', () => {
    localStorage.setItem(STORAGE_KEY, 'zh-CN');
    expect(detectLanguage()).toBe('zh');
    localStorage.setItem(STORAGE_KEY, 'en-US');
    expect(detectLanguage()).toBe('en');
  });

  it('migrates legacy BCP-47 tag as normalized app locale', () => {
    localStorage.setItem('i18nextLng', 'en-US');
    expect(detectLanguage()).toBe('en');
    expect(localStorage.getItem(STORAGE_KEY)).toBe('en');
  });

  it('follows navigator BCP-47 language with fail-closed English default', () => {
    vi.spyOn(window.navigator, 'language', 'get').mockReturnValue('zh-Hans-CN');
    expect(detectLanguage()).toBe('zh');
    vi.spyOn(window.navigator, 'language', 'get').mockReturnValue('fr-FR');
    expect(detectLanguage()).toBe('en');
    vi.restoreAllMocks();
  });

  it('syncs document lang and dir on language change and keeps currentLocale aligned', async () => {
    await setLanguage('en');
    expect(document.documentElement.lang).toBe('en');
    expect(document.documentElement.dir).toBe('ltr');
    expect(currentLocale()).toBe('en-US');

    await setLanguage('zh');
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(document.documentElement.dir).toBe('ltr');
    expect(currentLocale()).toBe('zh-CN');
  });
});
