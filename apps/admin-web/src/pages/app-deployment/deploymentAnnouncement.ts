/**
 * 应用部署页「部署状态迁移」的读屏播报（A11Y）。
 *
 * 难点不是挂一条 `aria-live`，而是**防轮询刷屏**：该页在有 in-flight 部署时
 * 每 3s 拉一次列表，若把当前状态文本直接塞进 live region，读屏会被每拍重写
 * 的同一段文字反复打断。这里把「上一拍快照 vs 本拍」的纯 diff 逻辑外提，
 * 页面只负责接线，单测可直接调用纯函数做反证（不依赖 React）。
 *
 * 播报口径（只在**行状态发生迁移**时播一次，不播快照）：
 *  ① in-flight（pending/deploying/upgrading）→ 终态（running/stopped/failed）；
 *  ② 某行首次出现且状态为 in-flight（新发起部署）；
 *  ③ status 变化且迁移两侧都在 in-flight（如 deploying → upgrading）。
 * 首拍（prev 为空）只建立快照、不播报——否则打开页面会把全部历史行念一遍。
 * 同一拍多条迁移合并成一条（`；` 连接，最多 3 条，其余折叠为「等 N 条」），
 * 避免连续播报互相打断。
 */
import { useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { shortExecutorRowId } from '../../utils/executorRowId';

/** 与页面 `useTranslation().t` 同型（对齐仓库 utils/* 的 TFunction 口径）。 */
export type Translate = TFunction;

export interface DeploymentStatusRow {
  /** AppDeployment 主键（页面 rowKey="id"，见 AppDeployment 类型）。 */
  id: string;
  status: string;
}

export interface AnnouncementDiffOptions {
  /** 同一拍最多播报几条，其余折叠为「等 N 条」。默认 3。 */
  maxItems?: number;
}

export interface AnnouncementDiff {
  /** 本拍快照，写回 ref 作为下一拍的 prev。 */
  next: Map<string, string>;
  /** 空串 = 本拍没有需要播报的迁移（hook 会保留上一条，不清空 live region）。 */
  text: string;
}

/** 在途状态：这些状态下页面会起 3s 轮询。 */
const IN_FLIGHT_STATUSES = new Set(['pending', 'deploying', 'upgrading']);
/** 终态：in-flight 迁到这些状态即「部署结束」。 */
const TERMINAL_STATUSES = new Set(['running', 'stopped', 'failed']);
const DEFAULT_MAX_ITEMS = 3;

export const STATUS_ANNOUNCEMENT_TESTID = 'app-deploy-status-announcement';

// 视觉隐藏样式不在本模块定义：统一取 `components/a11y/SrAnnouncement` 的
// `VISUALLY_HIDDEN_STYLE` / `<SrAnnouncement>`（元素常驻 DOM，不能用
// `display:none`/条件渲染——读屏只认 DOM 里真实存在且内容变化的 live region）。

/**
 * 状态 → 既有 locale 键。刻意用字面量分支而不是 `t(\`appDeploy.status.${status}\`)`：
 * ① 动态键过不了 i18n-key-check 的静态可判面（会被记成 dynamicCallFiles）；
 * ② 状态集合是有限且与后端 AppDeployment.status 枚举对齐的。
 * 注：任务书写的 `appDeploy.status.<status>.label` 在本仓**不存在**，实际键是
 * `appDeploy.status.<status>`（见 locales/groups/applicationDetail.{zh,en}.ts）。
 */
function statusLabel(t: Translate, status: string): string {
  switch (status) {
    case 'pending': return t('appDeploy.status.pending');
    case 'deploying': return t('appDeploy.status.deploying');
    case 'upgrading': return t('appDeploy.status.upgrading');
    case 'running': return t('appDeploy.status.running');
    case 'stopped': return t('appDeploy.status.stopped');
    case 'failed': return t('appDeploy.status.failed');
    default: return status;
  }
}

/** 播报项：部署行 id 前 8 位（复用表格执行器列的短 id helper）+ 状态标签。 */
function describeTransition(t: Translate, id: string, status: string): string {
  return `${shortExecutorRowId(id) ?? id} ${statusLabel(t, status)}`;
}

/**
 * 计算本拍播报文本（纯函数，单测直接调用）。
 *
 * @param prev 上一拍快照；空 Map 视为首拍（只建快照、不播报）。
 * @param rows 本拍部署行（至少含 id/status）。
 * @param t    翻译函数（复用既有 `appDeploy.status.*` 与 `appDeploy.announce.more`）。
 */
export function diffDeploymentAnnouncements(
  prev: Map<string, string>,
  rows: readonly DeploymentStatusRow[],
  t: Translate,
  options: AnnouncementDiffOptions = {},
): AnnouncementDiff {
  const next = new Map<string, string>();
  for (const row of rows) next.set(row.id, row.status);

  // 首拍（ref 为空）：避免打开页面把全部历史行念一遍。必须有反证测试。
  // 已知边界：页面从「零部署行」进入首行时也按首拍处理（规则书以 ref 为空为准）；
  // 该场景的可见反馈由部署成功的 toast 承担，后续状态迁移（如 pending→deploying）仍会播报。
  if (prev.size === 0) return { next, text: '' };

  const transitions: string[] = [];
  for (const row of rows) {
    const before = prev.get(row.id);
    if (before === row.status) continue;
    if (before === undefined) {
      // ② 某行首次出现且是 in-flight = 新发起部署。
      if (IN_FLIGHT_STATUSES.has(row.status)) {
        transitions.push(describeTransition(t, row.id, row.status));
      }
      continue;
    }
    const inFlightBefore = IN_FLIGHT_STATUSES.has(before);
    // ① in-flight → 终态；③ 两侧都在 in-flight（如 deploying → upgrading）。
    if (inFlightBefore && (TERMINAL_STATUSES.has(row.status) || IN_FLIGHT_STATUSES.has(row.status))) {
      transitions.push(describeTransition(t, row.id, row.status));
    }
  }

  if (transitions.length === 0) return { next, text: '' };

  const maxItems = options.maxItems ?? DEFAULT_MAX_ITEMS;
  const shown = transitions.slice(0, maxItems);
  const hidden = transitions.length - shown.length;
  // 分隔符必须来自词条（`i18n-punctuation-guard` 判据②：`.join('；')` 命中即红）：
  // zh `；` / en `; `，与 en 界面的分号排版一并正确。
  const sep = t('common.listSep.semicolon');
  const text = hidden > 0
    ? `${shown.join(sep)}${sep}${t('appDeploy.announce.more', { count: hidden })}`
    : shown.join(sep);
  return { next, text };
}

/**
 * 薄 hook：页面接线 `const announcement = useDeploymentAnnouncement(deployments, t)`。
 *
 * 无迁移的拍**不写 state**（保留上一条文本）——同一状态重复轮询不得改写/清空
 * live region，否则读屏会把同一段文字当成新消息反复播报（测试 (c) 反证）。
 */
export function useDeploymentAnnouncement(
  rows: readonly DeploymentStatusRow[],
  t: Translate,
): string {
  const prevRef = useRef<Map<string, string>>(new Map());
  const [text, setText] = useState('');
  useEffect(() => {
    const diff = diffDeploymentAnnouncements(prevRef.current, rows, t);
    prevRef.current = diff.next;
    if (diff.text) setText(diff.text);
  }, [rows, t]);
  return text;
}
