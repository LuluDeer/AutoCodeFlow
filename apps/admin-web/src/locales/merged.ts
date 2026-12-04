/**
 * 合并字典（**测试可用入口**）：zh / en 两份**完整字典对象**。
 *
 * ## 为什么需要它
 *
 * 词条原本全部堆在 `locales/zh.ts` / `locales/en.ts` 两个大文件里，守卫类测试
 * 于是养成一个习惯：`readFileSync('locales/zh.ts')` 之后 `toContain("'some.key'")`。
 * F1（P0，i18n 按路由分包）把这些键搬进了 `locales/groups/**`，barrel 只是把
 * 它们合并导出——**源码文本不再代表「字典里有什么」**：同一份文本里既可能出现
 * 已废弃的行，也可能把键写进 group 后文本消失，那种断言会假红。
 *
 * 所以守卫统一从这里取**真实字典对象**做 `toHaveProperty` / 键集比对。这比读
 * 文本更强：文本里出现 `'k':` 不等于字典里真有 k（可能被覆盖/注释掉），而
 * `Object.keys(dict)` 就是 i18next 会查的那张表。
 *
 * ## 与生产的关系
 *
 * 只给测试用，不进生产打包：生产首屏只吃 `i18n/shell-unit.ts`，其余路由走
 * `i18n/units.ts` 的动态 import（见 `i18n/register-full-dictionary.ts` 的说明）。
 * 这里的 re-export 不改变任何合并逻辑——与 barrel 完全同一份结果。
 */
export { default as zh } from './zh';
export { default as en } from './en';