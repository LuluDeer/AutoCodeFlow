/**
 * CF-10：关于页 UI 的共享小工具（无 JSX，可被 selftest 直接执行）。
 *
 * uiLanguageValue 原来内联在 ConfigPage，现由 ConfigPage 与 AboutSection 共用，
 * 避免两处各写一份合法值判定而漂移；口径与主进程消毒层 ENUM_FIELDS 同源。
 */
import { UI_LANGUAGE_DEFAULT, UI_LANGUAGE_VALUES } from '../../../main/ui-language';

/**
 * 界面语言下拉的受控值：非法/缺失（手改配置文件、旧版残值）一律显示默认值，
 * 与主进程消毒层（ENUM_FIELDS fallback: 'zh'）同口径——select 的 value 必须是
 * 它自己某个 option 的 value，否则浏览器静默显示第一项，盘上的值与界面显示
 * 的值就不是一回事。
 */
export function uiLanguageValue(raw: unknown): string {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return (UI_LANGUAGE_VALUES as readonly string[]).includes(v) ? v : UI_LANGUAGE_DEFAULT;
}
