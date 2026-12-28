/**
 * C13 员工会话离线缓存 —— **模块局部双语文案**（仿 `command-center/texts.ts` /
 * `employee/texts.ts` 的局部表口径，不进共享 texts.ts、不新增 EmployeeTextKey）。
 *
 * 为什么单独一个文件：`employee/texts.ts` 的键集由 `EmployeeTextKey` 收口、zh/en 成对，
 * 由别的切片拥有；本切片只新增「缓存快照」这两句，放这里既可双语又不碰共享键表。
 */
import { resolveRendererLocale } from '../i18n';

export interface EmployeeSessionCacheTexts {
  /** 提示条角标：一句话点明「这是缓存」。 */
  badge: string;
  /** 提示条正文：说清「这是上次快照、可能不是最新、正在重试」。 */
  notice: string;
}

const ZH: EmployeeSessionCacheTexts = {
  badge: '本机缓存',
  notice: '当前显示的是本机缓存的上次快照，可能不是最新；正在重试。',
};

const EN: EmployeeSessionCacheTexts = {
  badge: 'Local cache',
  notice: 'Showing the last snapshot cached on this device. It may be stale; retrying now.',
};

/** 当前界面语言下的缓存提示文案（locale 判定失败一律回落中文，与 texts.ts 一致）。 */
export function employeeSessionCacheTexts(): EmployeeSessionCacheTexts {
  try {
    return resolveRendererLocale(() => navigator.language) === 'en' ? EN : ZH;
  } catch {
    return ZH;
  }
}
