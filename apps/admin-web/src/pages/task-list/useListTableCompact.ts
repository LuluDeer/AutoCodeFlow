/**
 * S3（R8 / admin-web 列表响应式）+ R10（AR-01）：「紧凑列」断点。
 *
 * 为什么不用 antd 列的 `responsive: ['xl']`：antd 的 responsive 走
 * `responsiveObserver`，在 jsdom（无布局引擎、matchMedia 桩只认
 * prefers-reduced-motion）里所有断点都是 false，会把列从既有单测的 DOM 中
 * 整列移除——桌面单测全部退化成紧凑形态。这里用一条显式的媒体查询：
 * 真实浏览器由布局宽度判定；测试环境没有匹配的桩时默认 false（= 桌面全列），
 * 与既有用例口径一致。
 *
 * R10 断点口径：R8 只收 `<1200`，1200–1439 恢复全列后内容区仍小于 `scroll.x`，
 * 固定操作列会盖住相邻关键列（R9 实测 executions 1200 溢出 228px、1280 溢出
 * 148px、1366 溢出 62px）。这些视口的内容区（约 930–1090px）本来就放不下
 * 五页的全列（executions 1158 / applications 1100 / users 1070 / employees 980
 * / tasks 940），所以把紧凑档上提到 `<1440`：
 *
 *   · <1440：沿用 R8 已验证的紧凑列集合（五页在 1024 下均无内部横滚）；
 *   · ≥1440：恢复全列——1440 是验收基线，列集合/列宽与改动前逐列一致。
 *
 * 为什么不再加一档 medium：紧凑集合已保留「状态 + 错误信息/关键时间 + 名称」，
 * 在 1200–1439 均能整表放下；多一档只会扩大列集合/scroll.x 的组合面，收益是
 * 每页多 1–2 列，风险却落在 antd 固定列与列设置偏好上。R10 先以单档收敛，
 * medium 留作后续独立切片。
 */
import { useEffect, useState } from 'react';

/** 与 antd 的 xl（1200）以上区间对齐：1439 及以下视为紧凑列，1440 起全列。 */
export const LIST_TABLE_COMPACT_QUERY = '(max-width: 1439px)';

/** 断点数值（与上面的媒体查询保持同一事实源，便于单测断言）。 */
export const LIST_TABLE_COMPACT_MAX_WIDTH = 1439;

function readCompact(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(LIST_TABLE_COMPACT_QUERY).matches;
}

/** 列表页统一断点：true = 收掉低优先列（<1440），false = 全列（≥1440）。 */
export function useListTableCompact(): boolean {
  const [compact, setCompact] = useState(readCompact);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(LIST_TABLE_COMPACT_QUERY);
    const onChange = (event: MediaQueryListEvent) => setCompact(event.matches);
    // 挂载晚于首帧时再对齐一次（与 useIsMobile 同口径）。
    setCompact(mq.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    // Safari < 14 / 旧测试桩
    mq.addListener?.(onChange);
    return () => mq.removeListener?.(onChange);
  }, []);

  return compact;
}
