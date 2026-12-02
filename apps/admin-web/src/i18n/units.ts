// F1（web-perf 2026-12-01，P0）i18n 按路由分包的**运行时装载器**。
//
// 背景：`i18n-*.js` 曾是首屏最大单项（853 KB raw / 258 KB gz），其中 195.3 KB gz
// 是 zh + en 两份**全量**词典（4623 键，占首屏 31.6%），而壳层（登录页、导航、
// 错误边界、加载态）真正用到的只有 717 键。本模块负责把「其余 32 个单元」按需
// 装进同一个 i18next 实例。
//
// 设计约束（逐条对应任务书）：
//  ① **首帧不闪 raw key**：`shell` 单元由 i18n/index.ts 静态 import 并同步注册，
//     不经过这里；本模块只服务「已登录页面的后续单元」。
//  ② **渲染前就绪**：页面本体由 `loadPageWithUnits` 合成一个 lazy importer——词条
//     单元与页面 chunk 在**同一拍**并行发出，两者都就绪才 resolve（上层 Suspense
//     显示 PageFallback 骨架屏，而不是裸 key）。F1b（2026-12-02）之前是「gate 先
//     await 单元、再拉页面 chunk」的串行实现，冷导航要多付一次 RTT；现在只有一轮。
//     RouteI18nGate 退居「读已装载状态 + 兜底」（见 RouteI18nGate.tsx）。
//  ③ **zh + en 同块装载**：每个单元的双语词条打进同一个 chunk（groups/bundle/*），
//     一次动态 import 两种语言同时到位 ⇒ 之后运行时切语言在该 group 上恒同步，
//     不会复现 F-42 记录的「切到未加载语言 → 侧边栏整块裸 nav.*」竞态。
//  ④ **幂等 + 去重并发**：同一单元被多个路由/多次导航请求时共用同一个 promise；
//     已装载的单元走 `loaded` 集合直接跳过（`i18n.hasResourceBundle` 对 shell 也成立，
//     两个判据都认，防止资源被别的路径预注册后这里又从零再装载一遍）。
//
// 为什么不用 i18next-http-backend / 网络加载：词条是**编译期资产**，动态 import 让
// Vite 产出可被 modulepreload 的边缘 chunk，同时保留离线可用（无额外 XHR、无 404 兜底
// 分支）；也避免新增依赖。
import i18n from 'i18next';

import {
  UNIT_LOADERS,
  type I18nUnit,
  type I18nUnitBundle,
} from './units.generated';

/** 首屏同步注册的单元：init 时就已在 resources 里。 */
export const SYNC_UNITS: readonly I18nUnit[] = ['shell'];

const loaded = new Set<I18nUnit>(SYNC_UNITS);
const pending = new Map<Exclude<I18nUnit, 'shell'>, Promise<void>>();

/** 单元是否已就绪（就绪 = 已装载，或资源里已有该 ns 的 bundle）。 */
export function isUnitLoaded(unit: I18nUnit): boolean {
  if (loaded.has(unit)) return true;
  // 双保险：shell 之外的资源若被别的路径（运行时 addResourceBundle 等）提前注册，
  // 以「当前语言 + 默认 ns 已有 bundle」为准，避免重复下载。shell 自身恒真。
  return unit === 'shell' && i18n.hasResourceBundle(i18n.language, 'translation');
}

function loadUnit(unit: Exclude<I18nUnit, 'shell'>): Promise<void> {
  const inFlight = pending.get(unit);
  if (inFlight) return inFlight;
  const p = UNIT_LOADERS[unit]()
    .then((bundle: I18nUnitBundle) => {
      // deep=true / overwrite=true：分组之间键不相交（生成期已按单元切分并做并集校验），
      // 这里仍用覆盖式合并，保证重复装载不产生「旧值残留」。
      i18n.addResourceBundle('zh', 'translation', bundle.zh, true, true);
      i18n.addResourceBundle('en', 'translation', bundle.en, true, true);
      loaded.add(unit);
      pending.delete(unit);
    })
    .catch((err: unknown) => {
      // 装载失败不能把页面永久卡在骨架屏：撤掉缓存让下一次装载可重试，并把错误抛出去。
      // F1b 之后这条错误有明确归宿——合并 importer（loadPageWithUnits）reject ⇒
      // 页面 lazy reject ⇒ 路由 errorElement（RouteErrorBoundary 的 chunk 失效分支）。
      // 页面本体一个字节都不会渲染，不会出现「词条缺位、页面照画」的裸 key 中间态。
      pending.delete(unit);
      throw err;
    });
  pending.set(unit, p);
  return p;
}

/** 确保一组单元就绪（幂等；并发调用共享同一个 promise）。 */
export function ensureUnits(units: readonly I18nUnit[]): Promise<void> {
  const missing = units.filter((u): u is Exclude<I18nUnit, 'shell'> => u !== 'shell' && !loaded.has(u));
  if (missing.length === 0) return Promise.resolve();
  return Promise.all(missing.map((u) => loadUnit(u))).then(() => undefined);
}

/**
 * 页面模块 importer：与 `React.lazy` 的入参同形——返回模块对象（通常带 `default`
 * 导出组件）。这里不假定形状，只做透传，lazy 的类型推断因此保持原样。
 */
type PageImporter<TModule> = () => Promise<TModule>;

/**
 * F1b（web-perf 2026-12-02）页面 chunk 与词条单元的**合并装载**。
 *
 * 旧实现（F1）是串行的：RouteI18nGate 先 `throw ensureUnits()`，单元 chunk 回来
 * 之后页面 lazy 才开始下载 ⇒ 冷导航多一次串行 RTT（实测多 1 个往返，慢网下
 * 骨架屏时长近似翻倍）。
 *
 * 现在把两个请求放进同一个 importer：`Promise.all([ensureUnits(units), pageImporter()])`。
 * 两个调用都在**本次同步执行内**完成（先 ensureUnits 触发单元 chunk，再调用
 * pageImporter 触发页面 chunk），浏览器并行发出，返回的 promise 等两者都就绪——
 * 于是「页面组件渲染时其单元必已就绪」这条首帧约束不变：lazy 不 resolve，页面
 * 就一个字节都不渲染。
 *
 * 去重：单元侧复用 ensureUnits 的 in-flight map；页面侧按 `importer 身份 + 单元组合`
 * 缓存，同一路由被并发渲染（StrictMode 双调用、同一 module 挂两条路由）时只发一次。
 *
 * 失败的语义边界（写清楚，别指望本层能救）：这里撤掉两级缓存，所以**下一次装载
 * 调用**可以重试；但 `React.lazy` 会把 rejection 记在自己的 payload 上，同一个
 * lazy 组件实例之后每次都直接抛同一个错误（React 的既定语义，页面 chunk 失效
 * 一直是这个行为）。因此「发版后旧 hash / 断网」的恢复动作是**刷新页面**
 * （RouteErrorBoundary 的 chunk 分支给的就是这个按钮），不是同页重试。
 */
const pageLoads = new WeakMap<PageImporter<unknown>, Map<string, Promise<unknown>>>();

export function loadPageWithUnits<TModule>(
  pageImporter: PageImporter<TModule>,
  units: readonly I18nUnit[],
): Promise<TModule> {
  const key = units.join('|');
  let byUnits = pageLoads.get(pageImporter);
  if (!byUnits) {
    byUnits = new Map<string, Promise<unknown>>();
    pageLoads.set(pageImporter, byUnits);
  }
  const cached = byUnits.get(key);
  if (cached) return cached as Promise<TModule>;

  // 同一拍启动：两个 promise 都在本行之前被创建，谁先就绪都不影响另一边继续下载。
  const both = Promise.all([ensureUnits(units), pageImporter()]).then(([, mod]) => mod as TModule);
  const shared = both.catch((err: unknown) => {
    byUnits.delete(key);
    throw err;
  });
  byUnits.set(key, shared as Promise<unknown>);
  return shared;
}

/**
 * 测试用：把全部单元标记为已装载。
 *
 * 生产构建里 `import.meta.env.DEV` 恒 false、`MODE` 恒 'production'，
 * 所以调用点在产物里是死分支（见 i18n/index.ts）。它的存在只是为了在 jsdom
 * 用例里保持「全量字典可用」的历史语义（上千个组件级用例直接断言中文文案，
 * 不走路由，因此不会经过 RouteI18nGate）。
 */
export function markAllUnitsLoaded(): void {
  for (const unit of Object.keys(UNIT_LOADERS) as Array<Exclude<I18nUnit, 'shell'>>) {
    loaded.add(unit);
  }
}

/** 测试用：清空装载缓存（仅当用例需要验证装载时序时使用）。 */
export function resetUnitsForTests(keep: readonly I18nUnit[] = SYNC_UNITS): void {
  loaded.clear();
  pending.clear();
  for (const u of keep) loaded.add(u);
}
