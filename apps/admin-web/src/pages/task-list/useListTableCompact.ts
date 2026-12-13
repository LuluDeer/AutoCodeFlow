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
 * 为什么 1200–1439 不再单独加档：紧凑集合已保留「状态 + 错误信息/关键时间 +
 * 名称」，在 1200–1439 均能整表放下；多一档只会扩大列集合/scroll.x 的组合面，
 * 收益是每页多 1–2 列，风险却落在 antd 固定列与列设置偏好上。R10 先以单档收敛。
 * 更窄的第二档直到 AR-381-06 才补：769–1023 内容区仅 647–761px，紧凑集合仍放不下。
 */
import { useEffect, useState } from 'react';

/** 与 antd 的 xl（1200）以上区间对齐：1439 及以下视为紧凑列，1440 起全列。 */
export const LIST_TABLE_COMPACT_QUERY = '(max-width: 1439px)';

/** 断点数值（与上面的媒体查询保持同一事实源，便于单测断言）。 */
export const LIST_TABLE_COMPACT_MAX_WIDTH = 1439;

/**
 * AR-381-06：第二档「窄屏列集合」（769–1023）。
 *
 * 820×900 实测内容区仅 698px，紧凑列集合仍是 tasks 750 / executions 762 /
 * applications 760 / users 720 / employees 700，内滚 2–64px。该档在紧凑集合上
 * 再收 1 个低优先列（任务列只压名称下限，见 scrollX.TASK_LIST_NARROW_NAME_MIN_WIDTH）；
 * 1024 起仍走原紧凑档（验收基线不变）。
 */
export const LIST_TABLE_NARROW_QUERY = '(max-width: 1023px)';

/** 窄屏断点数值（与上面的媒体查询保持同一事实源，便于单测断言）。 */
export const LIST_TABLE_NARROW_MAX_WIDTH = 1023;

/**
 * 窄屏档在紧凑集合基础上继续收起的列（按页语义选取的低优先列）。
 * 任务列表不藏列：750→646 只需把名称列下限 176→72，保留「上次执行」值班信息。
 */
export const LIST_TABLE_NARROW_HIDDEN_KEYS = {
  tasks: [],
  executions: ['startTime'],
  applications: ['lastDeployedAt'],
  users: ['createdAt'],
  employees: ['updatedAt'],
} as const;

function readMatches(query: string): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(query).matches;
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => readMatches(query));

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    // 挂载晚于首帧时再对齐一次（与 useIsMobile 同口径）。
    setMatches(mq.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    // Safari < 14 / 旧测试桩
    mq.addListener?.(onChange);
    return () => mq.removeListener?.(onChange);
  }, [query]);

  return matches;
}

/** 列表页统一断点：true = 收掉低优先列（<1440），false = 全列（≥1440）。 */
export function useListTableCompact(): boolean {
  return useMediaQuery(LIST_TABLE_COMPACT_QUERY);
}

/** 窄屏第二档：true = 769–1023（在紧凑集合上再收 1 个低优先列）。 */
export function useListTableNarrow(): boolean {
  return useMediaQuery(LIST_TABLE_NARROW_QUERY);
}
