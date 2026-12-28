/**
 * C11（Wave 29）：托盘「数字员工」段的**纯**渲染 + 重建判据。
 *
 * 分工：
 *  - `acf-console/employee-attention.ts` 负责数据（轮询 / 求交 / 通知 / 视图），
 *    本模块**只读消费**它的 `EmployeeAttentionView`，不改任何业务语义；
 *  - 本模块把视图映射成菜单行文案 + 菜单模板片段，并给出「这次变化是否值得
 *    重建原生菜单」的判据；
 *  - electron 侧（`tray.ts`）只做接线：注入视图 → 判据 → rebuildMenu。
 *
 * 为什么单独拆一个模块：`Menu.buildFromTemplate + setContextMenu` 是原生调用，
 * 托盘每秒可能收到多次视图推送，只有**展示内容真的变了**才该重建（同 runtime
 * 下载段「整百分点才重建」的既有纪律）。把判据做成纯函数，selftest 才能在裸 node
 * 里逐条钉住「不重建 / 重建」的真值表。
 *
 * 数字契约（与渲染层角标同源，**不得在这里放宽**）：
 *  - `null` = 未知 ⇒ 显示占位符 `—`，**绝不显示 0**（0 是「确实是零」）；
 *  - `degraded === true` = 至少一路数据源没读到（counts 缺 / pending 被截断 /
 *    本地会话目录未水合）⇒ 该视图的两个计数同样按未知处理。
 *
 * 说明：`buildEmployeeAttentionSnapshot` 里有一种「两路计数都为零、但降级标记为真」的
 * 形态（全平台明确为零但同时有一路没读到）。它在数据侧是零，但本段
 * 仍渲染 `—`——托盘是常驻可见面，宁可说「暂不可知」也不要让用户看到可能过期
 * 的零而以为「没有待办」。
 *
 * 无 electron 依赖 ⇒ 可直接被 `dist-selftest` 驱动（见 tray-employee.selftest.ts）。
 */
import { TRAY_TEXTS, type TrayLocale } from './tray-texts';

/** 计数未知时的占位（zh/en 同形；不进 TRAY_TEXTS 是因为两语言取值一致）。 */
export const EMPLOYEE_TRAY_UNKNOWN = '—';

/**
 * 本模块对 attention 视图的**结构化**要求（与 employee-attention.ts 的
 * `EmployeeAttentionView` 同形）。结构化类型而非 import 那个模块：托盘不该
 * 因为数据侧加字段而被动重编，也不该把 acf-console 的依赖拉进托盘。
 */
export interface EmployeeTrayView {
  total: number | null;
  byKind: { approval: number | null; stalled: number | null };
  degraded: boolean;
}

/** 归一后的计数（三个字段都可能是 null = 未知）。 */
export interface EmployeeTrayCounts {
  total: number | null;
  approval: number | null;
  stalled: number | null;
}

/**
 * 托盘菜单项的最小结构（Electron `MenuItemConstructorOptions` 的子集）。
 *
 * 不直接用 `Electron.MenuItemConstructorOptions`：本模块要在裸 node 的 selftest
 * 里跑，引用 electron 命名空间类型会把判定面绑到 electron 类型环境上。
 */
export interface EmployeeTrayMenuItem {
  id: string;
  label: string;
  enabled?: boolean;
  click?: () => void;
}

function countOrNull(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.floor(value);
}

/**
 * 视图 → 归一计数。
 *
 * - `view == null`（attention 轮询还没启动 / 还没跑出第一份视图）⇒ 全未知；
 * - `degraded === true` ⇒ 三个字段一律未知（见文件头「数字契约」）；
 * - 字段缺失 / 非有限 / 负数 ⇒ 该字段未知（不猜）。
 */
export function employeeTrayCountsOf(view: EmployeeTrayView | null | undefined): EmployeeTrayCounts {
  // 无视图（尚未水合）⇒ 三项都未知；未知不是 0，故用 null 而不是 0。
  if (!view) return { total: null, approval: null, stalled: null }; // mutation-residue-ok: null 是「未知」语义的显式返回，不是钉死常量
  const degraded = view.degraded === true;
  const pick = (value: unknown): number | null => (degraded ? null : countOrNull(value));
  return {
    total: pick(view.total),
    approval: pick(view.byKind?.approval),
    stalled: pick(view.byKind?.stalled),
  };
}

/** 计数 → 菜单文本：未知 = `—`，已知（含真实的 0）= 数字。 */
export function employeeTrayCountLabel(count: number | null): string {
  return count === null ? EMPLOYEE_TRAY_UNKNOWN : String(count);
}

/**
 * 重建判据用的签名：`u` = 未知；否则 `total|approval|stalled`。
 *
 * 只认这三个数（正是菜单会变的内容）：locale 变化走 rebuildMenu 的既有路径
 * （语言设置保存后本来就整体重建），不靠本签名处理。
 */
export function employeeTraySignature(view: EmployeeTrayView | null | undefined): string {
  const counts = employeeTrayCountsOf(view);
  if (counts.total === null && counts.approval === null && counts.stalled === null) return 'u';
  return `${employeeTrayCountLabel(counts.total)}|${employeeTrayCountLabel(counts.approval)}|${employeeTrayCountLabel(counts.stalled)}`;
}

/**
 * 是否需要重建托盘菜单：签名不同才重建。
 *
 * 典型场景：attention 每 30s 推一次视图、同一份数据会被反复推到（service 内部
 * 已去重，但重启轮询 / 目录重新水合会让视图对象换新而数值不变）；数值不变时
 * 重建等于白白闪一次原生菜单。
 */
export function shouldRebuildEmployeeTray(
  previous: EmployeeTrayView | null | undefined,
  next: EmployeeTrayView | null | undefined,
): boolean {
  return employeeTraySignature(previous) !== employeeTraySignature(next);
}

/** 信息行：「数字员工：待审批 N · 待生效 M」（未知段显示 `—`）。 */
export function employeeTrayLine(view: EmployeeTrayView | null | undefined, locale: TrayLocale): string {
  const counts = employeeTrayCountsOf(view);
  return TRAY_TEXTS[locale].employeeLine(
    employeeTrayCountLabel(counts.approval),
    employeeTrayCountLabel(counts.stalled),
  );
}

export interface EmployeeTrayMenuInput {
  view: EmployeeTrayView | null | undefined;
  locale: TrayLocale;
  /** 「打开数字员工」的点击回调（接 `windowManager.openEmployeeTab()`）。 */
  onOpen: () => void;
  /**
   * 打开项是否可点。默认 true；回调尚未注入（托盘早于 windowManager 就绪）时
   * 传 false，避免给出一个点了没反应的动作。
   */
  openEnabled?: boolean;
}

/**
 * 托盘「数字员工」段的菜单片段：信息行（不可点）+ 「打开数字员工」。
 *
 * 纯数据，不碰 Tray/Menu：electron 侧只做 `separator + ...employeeTrayMenuItems(...)`
 * 的展开，selftest 才能直接断菜单结构与点击落点。
 */
export function employeeTrayMenuItems(input: EmployeeTrayMenuInput): EmployeeTrayMenuItem[] {
  const t = TRAY_TEXTS[input.locale];
  return [
    {
      id: 'tray-employee-line',
      label: employeeTrayLine(input.view, input.locale),
      enabled: false,
    },
    {
      id: 'tray-employee-open',
      label: t.employeeOpen,
      enabled: input.openEnabled !== false,
      click: () => {
        input.onOpen();
      },
    },
  ];
}
