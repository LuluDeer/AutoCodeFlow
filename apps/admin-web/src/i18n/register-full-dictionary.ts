// F1（web-perf 2026-12-01，P0）**测试/开发环境**用的全量词条注册器。
//
// 为什么需要它（以及为什么不能写在 i18n/index.ts 里）：
//   · 生产构建按路由分包词条：entry 只同步注册 `shell` 单元（717 键），其余 32 个
//     单元由 RouteI18nGate 在路由渲染前动态 import。
//   · 但 jsdom 里上千个组件级用例**直接渲染页面**（不经路由、不经 gate）并断言中文
//     文案——它们需要「进进程就有全量字典」的历史语义。
//   · 把全量 barrel 静态 import 回 i18n/index.ts 会让 rolldown 保留该静态边：
//     实测 33 个单元文件被提成共享 chunk 重新进 modulepreload，首屏 modulepreload
//     从 24 条涨到 57 条、gzip 反而 +22 KB（F1 的整改就这样被抵消）。
// 因此全量字典只在**测试入口**（src/test-setup.ts）经本文件加载，完全不进生产图
// （生产没有任何模块 import 本文件）。
import i18n from './index';
import en from '../locales/en';
import zh from '../locales/zh';
import { markAllUnitsLoaded } from './units';

/**
 * 把 zh/en 全量词条塞进已初始化的实例，并让单元装载表全部标记为就绪。
 *
 * 幂等：重复调用只是再合并一次同样的对象（addResourceBundle 的
 * deep/overwrite 组合不会产生残留）。i18n 实例的 init 由 `./index` 在模块求值期
 * 同步完成，import 本文件即已保证顺序。
 */
export function registerFullDictionary(): void {
  i18n.addResourceBundle('zh', 'translation', zh, true, true);
  i18n.addResourceBundle('en', 'translation', en, true, true);
  markAllUnitsLoaded();
}

export default registerFullDictionary;
