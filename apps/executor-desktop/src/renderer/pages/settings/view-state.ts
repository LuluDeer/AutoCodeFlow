import { resolveRendererLocale } from '../../i18n';
import { uiLanguageValue } from '../config/about-view';
import { rememberLanguageReloadView, takeLanguageReloadView } from '../config/language-reload-view';
import { isViewId, legacySectionToView } from './model';
import type { ViewId } from './types';

let activeViewForReload: ViewId = 'general';
let restoredScrollTop = 0;

/** 语言重载后恢复新导航视图；兼容旧版保存的 legacy section id。 */
export function initialView(): ViewId {
  const view = takeLanguageReloadView();
  restoredScrollTop = view?.scrollTop ?? 0;
  const saved = view?.section ?? '';
  return isViewId(saved) ? saved : legacySectionToView(saved);
}

export function languageReloadScrollTop(): number {
  return restoredScrollTop;
}

export function setActiveViewForReload(view: ViewId): void {
  activeViewForReload = view;
}

export function languageChangeReloadsUi(before: unknown, after: unknown): boolean {
  const language = () => navigator.language;
  const changed =
    resolveRendererLocale(language, uiLanguageValue(before)) !==
    resolveRendererLocale(language, uiLanguageValue(after));
  if (changed) rememberLanguageReloadView(activeViewForReload);
  return changed;
}
