/* eslint-disable react-refresh/only-export-components --
 * 理由：本文件同时导出 VISUALLY_HIDDEN_STYLE（常量对象字面量不在
 * allowConstantExport 覆盖内，同 ExecutionInfoCard / KpiSparkline 先例）与
 * SrAnnouncement 组件。两者是同一个契约的两半：只想换样式、不想动 DOM 层级的
 * 调用方（BatchActionBar / ExecutionsPage）取常量，纯播报区取组件。拆成两个
 * 文件会让「样式」与「组件形态」重新分叉，正是本轮要收敛掉的问题。 */
/**
 * 视觉隐藏的读屏播报区（sr-only live region）——本轮收敛面的唯一实现。
 *
 * 背景：此前 BatchActionBar / ExecutionsPage 各内联一份 style，
 * TranscriptExportButton / liveBannerModel / deploymentAnnouncement 各自再定义
 * 一份常量——同一原语被抄了 5 份，改样式或改 `aria-live` 口径只改一半。这里收成
 * 一份契约：
 *   · 需要完整组件形态（纯播报区、常驻）⇒ `<SrAnnouncement>`；
 *   · 已经自己渲染 span / div、只想统一样式（BatchActionBar / ExecutionsPage /
 *     ExecutionsBatchKillButton / TaskFormNavRail）⇒ `style={VISUALLY_HIDDEN_STYLE}`，
 *     **不要**为了换样式去动 DOM 层级。
 *
 * 边界：本轮已把最后两处**播报区**抄写面收口——
 * `components/executions/ExecutionsBatchKillButton.tsx`、
 * `components/task-form/TaskFormNavRail.tsx` 的校验/进度播报区都改为取
 * `VISUALLY_HIDDEN_STYLE`（DOM 层级与 aria 口径逐字未动，既有 spec 照旧断言）。
 * 仓内仍有两处**非播报**用途的 sr-only 抄写面（TaskFormNavRail 的状态点语义文本
 * `visuallyHidden`、CommandPalette 的 `SR_ONLY_STYLE`）：它们不承载 `aria-live`，
 * 不属于本原语的契约面，刻意未动。另外 WorkbenchShell 的流状态 chip 是**可见**
 * 状态（`role="status"` 就地播报），不是视觉隐藏区，同样刻意未改。
 *
 * ## 为什么必须常驻 DOM（不能条件渲染）
 *
 * 读屏器是在 live region 节点**出现时**建立监听的。条件渲染（有文案才挂载）在
 * 部分读屏器/浏览器组合上会漏播第一句：节点插入的那一刻文本已经在了，没有可
 * 观察的「文本变化」事件。所以本组件始终渲染节点，只改 children。
 *
 * ## 为什么用 clip 而不是 display:none
 *
 * `display:none`（以及 `visibility:hidden` / `aria-hidden`）会把节点从无障碍树
 * 里摘掉——对读屏器来说它等于不存在，`aria-live` 自然也不会播报。视觉隐藏必须
 * 同时满足三个条件：节点在 DOM 里、在无障碍树里、文本变化可观察。
 * `position:absolute` + 1×1px + `clip:rect(0 0 0 0)` 是既让视觉用户看不见、又让
 * 辅助技术照常读取的经典做法（保留 `clip` 而不换 `clip-path`，兼容老读屏器）。
 *
 * ## 调用方纪律（防刷屏）
 *
 * 调用方负责**只在状态迁移时**改 children：不要把每拍轮询快照、每帧增量塞进来
 * ——同一段文字被反复写入会反复打断读屏（live region 只认「文本变化」，而
 * 「清空再写入」就是两次变化）。做法：迁移时写入一条文案，其余渲染保持上次值；
 * 需要「结束清空」的场景（loading → idle）可以写空串，但不要每拍重写同值。
 * 已有反证测试钉住「无关 rerender 不替换文本节点」
 * （agent-sessions-export-announcement / app-deployment-status-announcement /
 * executor-ui07 / executions-export-all）。
 */
import type { CSSProperties, ReactNode } from 'react';

/**
 * 「视觉隐藏但仍在无障碍树里」的唯一一份样式。
 *
 * 调用方不要就地再写一份：样式是契约的一部分，改一处必须全仓一致。
 */
export const VISUALLY_HIDDEN_STYLE: CSSProperties = {
  position: 'absolute',
  width: 1,
  height: 1,
  margin: -1,
  padding: 0,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
  border: 0,
};

/**
 * 常驻的视觉隐藏播报区（默认 `role="status"` + `aria-live="polite"`）。
 *
 * @param children 播报文本；调用方只在状态迁移时改它（见文件头「调用方纪律」）。
 * @param testId   `data-testid` 测试锚点；不传则不渲染该属性。
 * @param live     `aria-live` 口径，默认 polite（assertive 只用于打断式告警）。
 * @param role     默认 status；告警语义调用方可传 alert。
 * @param busy     可选 `aria-busy`；不传则不渲染该属性。
 */
export function SrAnnouncement({
  children,
  testId,
  live = 'polite',
  role = 'status',
  busy,
}: {
  children?: ReactNode;
  testId?: string;
  live?: 'polite' | 'assertive' | 'off';
  role?: string;
  busy?: boolean;
}) {
  return (
    <span
      role={role}
      aria-live={live}
      aria-busy={busy}
      data-testid={testId}
      style={VISUALLY_HIDDEN_STYLE}
    >
      {children}
    </span>
  );
}
