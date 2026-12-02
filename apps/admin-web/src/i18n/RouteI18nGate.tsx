// F1b（web-perf 2026-12-02）路由级 i18n 就绪门——**兜底**角色。
//
// 职责变化（F1 → F1b）：
//   F1 时本组件是「渲染前 await 单元」的唯一入口：它 `throw` 单元装载 promise，
//   单元 chunk 回来之后页面 lazy 才开始下载 ⇒ 冷导航两轮串行 RTT。
//   F1b 把「页面 importer + 单元 loader」合成一次并行等待（见 units.ts 的
//   `loadPageWithUnits`），页面 lazy 只在两者都就绪时 resolve。于是本组件在
//   **热路径上只读已装载状态**（`isUnitLoaded`），恒为真、不产生额外往返。
//
// 保留 throw 的原因是语义兜底，不是死代码：
//   · 有其它路径直接渲染本组件（例如路由表之外自挂一个 gate、或某个页面被
//     别的容器包起来），此时单元可能没被合并装载覆盖 ⇒ 仍按 Suspense 契约
//     抛出装载 promise，上层 fallback 显示 PageFallback 骨架屏，而不是渲染
//     出 raw key（i18next 缺 key 时不抛错，它把 key 名原样返回）；
//   · 首帧不闪 key 的根保障已上移到 lazy importer（页面组件渲染时单元必已就绪），
//     本组件只是最后一道一致性检查。
//
// 为什么不在这里用 useEffect/state：那会先渲染一次页面（raw key）再重渲染，
// 正是要避免的形态。
import type { ReactNode } from 'react';

import { ensureUnits, isUnitLoaded } from './units';
import type { I18nUnit } from './units.generated';

/**
 * 同一组单元的装载 promise 必须**身份稳定**：React 以 promise 引用判定是否同一个
 * pending 边界，每次渲染 new 一个会无限重挂。按 units 组合做键缓存。
 *
 * 注意这里的 promise 只覆盖**单元**（不含页面 chunk）——它服务的是兜底路径；
 * 正常路由的页面 + 单元合并等待在 units.ts 的 loadPageWithUnits 里。
 */
const unitSetPromises = new Map<string, Promise<void>>();

function unitsPromise(units: readonly I18nUnit[]): Promise<void> {
  const key = units.join('|');
  const cached = unitSetPromises.get(key);
  if (cached) return cached;
  const p = ensureUnits(units);
  unitSetPromises.set(key, p);
  // 失败时清掉缓存，下一次导航可以重试（缓存一个 rejected promise 会让该路由永久白屏）。
  void p.catch(() => unitSetPromises.delete(key));
  return p;
}

export interface RouteI18nGateProps {
  /** 本路由渲染前必须就绪的词条单元（来自 units.generated.ts 的 I18nUnit）。 */
  units: readonly I18nUnit[];
  /** 路由元素本体；可省略（省略时本 gate 只负责「等词条就绪」，不渲染任何东西）。 */
  children?: ReactNode;
}

/**
 * 路由级词条门：读已装载状态；未就绪则抛装载 promise（交给上层 Suspense）。
 *
 * 注意：本组件**不吞异常**——装载失败（chunk 404/网络错误）向上抛给路由的
 * errorElement，与「懒加载 chunk 失效」走同一条降级链路。
 */
export function RouteI18nGate({ units, children }: RouteI18nGateProps) {
  if (units.every(isUnitLoaded)) return <>{children}</>;
  throw unitsPromise(units);
}

export default RouteI18nGate;
