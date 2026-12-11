/**
 * S3（R8 / admin-web 列表响应式）：<1200 的「紧凑列」断点。
 *
 * 为什么不用 antd 列的 `responsive: ['xl']`：antd 的 responsive 走
 * `responsiveObserver`，在 jsdom（无布局引擎、matchMedia 桩只认
 * prefers-reduced-motion）里所有断点都是 false，会把列从既有单测的 DOM 中
 * 整列移除——桌面单测全部退化成紧凑形态。这里用一条显式的
 * `(max-width: 1199px)` 媒体查询：真实浏览器由布局宽度判定；测试环境没有
 * 匹配的桩时默认 false（= 桌面全列），与既有用例口径一致。
 *
 * 断点口径：antd 的 xl = 1200。1024×768 下 762px 内容宽需要收掉低优先列；
 * ≥1200（含 1440 验收视口）恢复全部列，列宽/排序/列设置偏好一律不变。
 *
 * 文件放在 `pages/task-list/` 是文件边界的取舍：本 hook 由五个列表页
 * （tasks / executions / applications / users / employees）共用，但本轮只被
 * 授权修改这三份样式与五页文件；不新增 `hooks/` 之外的公共模块。
 */
import { useEffect, useState } from 'react';

/** 与 antd xl（1200）对齐：1199 及以下视为紧凑列。 */
export const LIST_TABLE_COMPACT_QUERY = '(max-width: 1199px)';

function readCompact(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(LIST_TABLE_COMPACT_QUERY).matches;
}

/** 列表页统一断点：true = 收掉低优先列（<1200），false = 全列（≥1200）。 */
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
