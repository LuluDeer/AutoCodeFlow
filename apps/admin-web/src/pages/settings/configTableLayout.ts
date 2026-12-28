import { useEffect, useState } from 'react';

/**
 * AR-02（R374）：系统配置表「列宽 / 横滚宽度」的唯一事实源。
 *
 * 背景（真 Chromium 1024×768 实测，R9 矩阵 + R10 before 探针）：
 *   内容区 `.ant-table-content` clientWidth = 764，而 `scroll.x = 820`
 *   （定宽列 220+180+80+100+120 = 700 + 说明列弹性下限 120）
 *   ⇒ scrollWidth - clientWidth = 56，操作列右缘 1060 > 容器右缘 1004，
 *   第 2/3 个图标按钮（right 1006 / 1034）被裁到容器外、点不到。
 *
 * 方案：按容器宽切三档，**不删任何入口**（编辑/历史/删除三个按钮全留）。
 * 移除死列 `tag` 后全表共 5 列（键 / 值 / 类型 / 说明 / 操作）：
 *   · 宽档（≥1200px）：原 `tag(100)` 宽度分配给 键/值/类型（260/220/100/120，
 *     定宽合计仍为 700，scroll.x 保持 820 兼容宽屏基线与 UI-09 契约）；
 *   · 紧凑档（900–1199px）：定宽合计 500（180/140/76/104），scroll.x = 620，
 *     1024 下说明列有 264px；操作列 104 容得下 3 个 24px 图标按钮
 *     （3×24 + 2×4 间距 + 2×8 单元格内距 = 96 ≤ 104）；
 *   · 超紧凑档（<900px）：收起「类型」次要列，只留 键/值/说明/操作（4 列），
 *     scroll.x 544 ≤ 769px 视口的 649px 内容区。
 *
 * 为什么 ultra 保留「说明」而不是三列全收：说明列是全表唯一的无 width 弹性列，
 * 收起它之后表内再没有列吸收剩余宽度——实测 800px 下 键 170 + 值 150 + 操作 104
 * = 424，而表宽 649，右侧出现 253px 死白，操作按钮停在表格中间（截图见
 * artifacts/verification/client-ui-r10/ar02/ultra-800-css-only-gap.png）。
 * 保留说明列后它吸收这 225px，操作列自然贴右缘；且 544 这个 scroll.x 正是
 * 「键 170 + 值 150 + 操作 104 + 说明下限 120」。
 *
 * 断点取 1200/900：1200 与 `console-lists-v5.css` 记录的「<1200 收掉低优先列」
 * 同口径（1200 时内容区 932px，宽档 820 仍有 112px 余量）；900 是紧凑档 704
 * 与内容区宽度的交点（900 时内容区 780 ≥ 704）。
 *
 * 为什么不改成下拉收纳：三个按钮都是单行高频操作（编辑/历史/删除），收进
 * 「更多」会多一次点击且丢掉 Popconfirm 的一步确认；收窄列宽已够用。
 */

/** 紧凑档断点：与全站 `<1200` 口径一致（antd xl 边界）。 */
export const CONFIG_TABLE_COMPACT_QUERY = '(max-width: 1199px)';

/**
 * 超紧凑档（ultra）断点：<900px。
 *
 * 实测（真 Chromium，R10 sweep）：769px 视口内容区仅 649px、800px 视口 680px，
 * 紧凑档 704（键 180 + 值 140 + 类型 76 + 标签 84 + 操作 104 + 说明 120）
 * 仍放不下 ⇒ 769 溢出 55、800 溢出 24，操作列第 2/3 个按钮被裁。
 * ultra 档把「类型 / 标签 / 说明」三个次要列按容器宽收起（与 ≤768 用
 * `ui09-hide-mobile` 收列同一口径，只是断点不同），只留 键/值/操作。
 */
export const CONFIG_TABLE_ULTRA_QUERY = '(max-width: 899px)';

/** 说明列（唯一无 width 的弹性列）下限——`scroll.x` 必须为它留出这段。 */
export const CONFIG_TABLE_DESC_MIN = 120;

/** 三档：wide(≥1200) / compact(900–1199) / ultra(<900)。 */
export type ConfigTableTier = 'wide' | 'compact' | 'ultra';

export interface ConfigTableWidths {
  key: number;
  value: number;
  type: number;
  actions: number;
}

/** 宽档：5 列布局（原死列 tag 的 100px 分配给 键/值/类型，定宽合计 700、scroll.x=820）。 */
export const CONFIG_TABLE_WIDTHS_WIDE: ConfigTableWidths = {
  key: 260, value: 220, type: 100, actions: 120,
};

/** 紧凑档：1024×768 下让 5 列全部落进 764px 内容区（scroll.x=620）。 */
export const CONFIG_TABLE_WIDTHS_COMPACT: ConfigTableWidths = {
  key: 180, value: 140, type: 76, actions: 104,
};

/** 超紧凑档：只渲染 键/值/说明/操作 四列；type 值仅占位（该列不渲染）。 */
export const CONFIG_TABLE_WIDTHS_ULTRA: ConfigTableWidths = {
  key: 170, value: 150, type: 76, actions: 104,
};

/**
 * ultra 档收起的次要列。只收「类型」：该列是定宽 Tag 列，信息量低；
 * 「说明」保留作弹性列（见文件头注释：收了它就没有列吸收剩余宽度）。
 */
export const CONFIG_TABLE_SECONDARY_COLUMNS = ['type'] as const;

/**
 * 次要列在 `<th>/<td>` 上挂的类名（onHeaderCell/onCell 双端）。
 *   · `ui09-hide-mobile` —— 既有 ≤768px 列级隐藏契约（本表 ≤768 走卡片列表，
 *     类保留是为了 DOM 契约与其它管理面表格一致）；
 *   · `cfg-col-secondary` —— 本表专属，`<900px` 由 system-pages-v5.css 收起。
 * 不复用 ui09 那一条：那个断点是全局的，改它会波及别的页。
 */
export const CONFIG_SECONDARY_CELL = 'ui09-hide-mobile cfg-col-secondary';

export interface ConfigTableLayout {
  tier: ConfigTableTier;
  widths: ConfigTableWidths;
  /** 是否收起「类型」次要列（仅 ultra；说明列保留作弹性列）。 */
  hideSecondary: boolean;
  /** antd `scroll.x`：参与布局的定宽列合计 + 说明列下限。 */
  scrollX: number;
}

export function configTableTier(compact: boolean, ultra: boolean): ConfigTableTier {
  if (ultra) return 'ultra';
  return compact ? 'compact' : 'wide';
}

/**
 * 单档布局计算（纯函数，单测直接断言）。
 *   · wide    → 820 = 260+220+100+120 + 120
 *   · compact → 620 = 180+140+76+104 + 120
 *   · ultra   → 544 = 170+150+104 + 120（类型不参与布局，说明列吃剩余）
 */
export function configTableLayout(tier: ConfigTableTier): ConfigTableLayout {
  if (tier === 'ultra') {
    const widths = CONFIG_TABLE_WIDTHS_ULTRA;
    return {
      tier,
      widths,
      hideSecondary: true,
      scrollX: widths.key + widths.value + widths.actions + CONFIG_TABLE_DESC_MIN,
    };
  }
  const widths = tier === 'compact' ? CONFIG_TABLE_WIDTHS_COMPACT : CONFIG_TABLE_WIDTHS_WIDE;
  const fixed = widths.key + widths.value + widths.type + widths.actions;
  return { tier, widths, hideSecondary: false, scrollX: fixed + CONFIG_TABLE_DESC_MIN };
}

/** 定宽列合计（不含说明列）；ultra 档不含被收起的类型列。 */
export function configTableFixedWidth(w: ConfigTableWidths, hideSecondary = false): number {
  const base = w.key + w.value + w.actions;
  return hideSecondary ? base : base + w.type;
}

/**
 * 三档判定。与 `hooks/useIsMobile` 同范式：matchMedia 缺席（jsdom/SSR）时
 * 恒 false = 宽档——既有单测的 `stubMatchMedia(false)` 桩对任意查询都返回
 * false，因此仍断言到宽档 820px 的老契约。
 */
function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    const onChange = (e: MediaQueryListEvent) => setMatches(e.matches);
    setMatches(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [query]);

  return matches;
}

export function useConfigTableTier(): ConfigTableTier {
  const compact = useMediaQuery(CONFIG_TABLE_COMPACT_QUERY);
  const ultra = useMediaQuery(CONFIG_TABLE_ULTRA_QUERY);
  return configTableTier(compact, ultra);
}
