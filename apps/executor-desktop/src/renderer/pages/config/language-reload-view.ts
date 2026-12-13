/**
 * EN-01：界面语言切换会重载整个渲染层（模块作用域文案表只求值一次），
 * 重载前把设置页当前分区与滚动位置存进 sessionStorage，重载后由 ConfigPage
 * 首次渲染消费一次——避免语言生效却把用户弹回「连接与身份」顶部。
 */
const LANGUAGE_RELOAD_VIEW_KEY = 'acf:language-reload-view';

export interface LanguageReloadView {
  section: string;
  scrollTop: number;
}

/** 语言真的变化、即将 reload 时调用（此时 DOM 还在，能读到 .cfg-scroll）。 */
export function rememberLanguageReloadView(section: string): void {
  try {
    const scroll = document.querySelector<HTMLElement>('.cfg-scroll');
    const view: LanguageReloadView = { section, scrollTop: scroll?.scrollTop ?? 0 };
    sessionStorage.setItem(LANGUAGE_RELOAD_VIEW_KEY, JSON.stringify(view));
  } catch {
    // 存储不可用（隐私模式/配额）：重载仍生效，只丢失视图恢复，不阻断语言切换。
  }
}

/** 读取并消费一次；非语言重载的普通启动返回 null。 */
export function takeLanguageReloadView(): LanguageReloadView | null {
  try {
    const raw = sessionStorage.getItem(LANGUAGE_RELOAD_VIEW_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(LANGUAGE_RELOAD_VIEW_KEY);
    const parsed = JSON.parse(raw) as { section?: unknown; scrollTop?: unknown };
    if (typeof parsed?.section !== 'string') return null;
    const top = Number(parsed.scrollTop);
    return { section: parsed.section, scrollTop: Number.isFinite(top) ? Math.max(0, top) : 0 };
  } catch {
    return null;
  }
}
