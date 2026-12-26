/**
 * P1-4 · run 详情「在等谁、等多久」（Wave 35 读面的可见那一半）。
 *
 * 数据只来自 `GET /orchestration-runs/:id` 的 `waitingOn` / `waitingNodes`（后端
 * 只读派生，不改 run 的 state）。面板**不发请求、不写状态**：它把已经算好的等待
 * 事实翻成人话——等待类型、起始时间与已等待时长、SLA 倒计时、以及还有哪些节点在等。
 *
 * ## 三条口径
 * 1. **无等待 ⇒ 整块不渲染。** 空占位会让「没人在等」和「读不到」长得一样；run 的
 *    节点列表已经回答了「现在什么状态」，这里不额外占版面。
 * 2. **倒计时复用既有实现。** 数值一律来自 `api/employee-decisions.ts` 的
 *    `slaRemainingInfo()`——仓内已有 decisionColumns / DecisionCards / DecisionsPanel
 *    / EmployeeDecisionsPage 四处消费同一份实现，这里不新写一套时间逻辑，否则
 *    「几秒钟算超时」会出现第二个定义。时长文案复用 `view.ts` 的 `displayDuration`。
 *    该 import 不引入新的首屏重量级 vendor：`api/client.ts`（axios + 拦截器）本来
 *    就在登录壳的首屏路径上，`first-paint-no-unused-vendor` 守卫钉的是 monaco/charts。
 * 3. **`overdue` 取「后端判定 OR 本地时钟越过截止点」。** 后端是状态机真值（它与
 *    `sweepSlaBreaches` 的 `sla_at < now` 同边界），本地时钟负责把界面在两次读之间
 *    推过那条线。只信后端 ⇒ 倒计时永远不红；只信本地 ⇒ 时钟漂移让界面与后端打架。
 *
 * ## 不显示的东西
 * 不直出 `waitingOnKind` 原始 code（5 个闭集值各一个人话标签，未知值落
 * `orch.waiting.kind.other`）；不读会话侧 `waitingKind` 词表——那是另一个枚举，
 * 见 `api.ts` 里 `WaitingOnKind` 的注释。
 *
 * ## 为什么摘要与列表分开渲染
 * `waitingOn` 已经点名了「最该被看到的那个」节点，`waitingNodes` 含同一个节点。
 * 摘要行点名主节点、列表只补其余节点，合起来覆盖全部等待节点且面板里不会出现
 * 同一个节点两遍。
 */
import { useEffect, useState } from 'react';
import type { TFunction } from 'i18next';
import { slaRemainingInfo } from '../../../api/employee-decisions';
import type { RunDetail, WaitingNode } from '../api';
import { displayDuration, displayTime, useT } from '../view';

/**
 * 5 个闭集值各一个人话标签；未知取值落 other，绝不把 code 摊给用户看。
 *
 * 写成 switch 而不是 `Record<Kind, string>` + `t(variable)`：本仓的
 * `i18n-key-check` 把「t(变量/模板串)」判为动态键、静态不可验证，未登记即红
 * （`scripts/i18n-key-baseline.json` 的 dynamicCallFiles 归 lead 收口，本切片不动）。
 * 逐字面量调用顺带换来两件事：键存在性可静态校验；`default` 兜住后端新增取值，
 * 升级期间不会因为前端词表滞后而露出原始 code。
 */
function kindLabel(t: TFunction, kind: string): string {
  switch (kind) {
    case 'approval':
      return t('orch.waiting.kind.approval');
    case 'human_decision':
      return t('orch.waiting.kind.human_decision');
    case 'slave_node':
      return t('orch.waiting.kind.slave_node');
    case 'budget':
      return t('orch.waiting.kind.budget');
    case 'sla':
      return t('orch.waiting.kind.sla');
    default:
      return t('orch.waiting.kind.other');
  }
}

/**
 * 每秒推进的「现在」。只在真有 SLA 要倒数时才起表——run 详情页会长期开着，
 * 没有倒计时就不该常驻一个 1s 定时器。取值口径与 EmployeeDecisionsPage 一致：
 * `useState(() => Date.now())` + 1s `setInterval`。
 */
function useNowMs(active: boolean): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return nowMs;
}

interface CellProps {
  nowMs: number;
  t: TFunction;
}

/** 起始时刻 + 已等待多久；`since` 缺省时明说未知，不编造起点。 */
function SinceCell({ since, nowMs, t }: CellProps & { since: string | null }) {
  if (!since) {
    return (
      <span className="acf-orch-wait__muted" data-testid="orch-waiting-since">
        {t('orch.waiting.sinceUnknown')}
      </span>
    );
  }
  const waited = nowMs - Date.parse(since);
  return (
    <span data-testid="orch-waiting-since">
      {displayTime(since)}
      {' · '}
      {t('orch.waiting.waited', {
        duration: displayDuration(Number.isFinite(waited) ? waited : null),
      })}
    </span>
  );
}

/** SLA 倒计时；超时红态。阈值与文案都来自 slaRemainingInfo，不在这里另算。 */
function SlaCell({
  slaAt,
  overdue,
  nowMs,
  t,
}: CellProps & { slaAt: string | null; overdue: boolean }) {
  const info = slaRemainingInfo(slaAt, nowMs);
  if (!info) {
    return (
      <span className="acf-orch-wait__muted" data-testid="orch-waiting-sla-none">
        {slaAt ? t('orch.waiting.slaUnknown') : t('orch.waiting.noSla')}
      </span>
    );
  }
  const late = overdue || info.overdue;
  return (
    <span
      className={late ? 'acf-orch-wait__sla acf-orch-wait__sla--overdue' : 'acf-orch-wait__sla'}
      data-testid="orch-waiting-sla"
      data-overdue={late ? 'true' : 'false'}
    >
      {late
        ? t('orch.waiting.overdue', { duration: info.duration })
        : t('orch.waiting.remaining', { duration: info.duration })}
    </span>
  );
}

/** 单条等待事实：哪个节点在等、等什么、从何时起、还剩多久。 */
function WaitingRow({
  node,
  nowMs,
  t,
  testId,
}: CellProps & { node: WaitingNode; testId: string }) {
  return (
    <li
      className="acf-orch-wait__row"
      data-testid={testId}
      data-node-run-id={node.nodeRunId}
    >
      <span className="acf-orch-wait__node">{node.nodeId}</span>
      <span
        className="acf-orch-wait__kind"
        data-testid={`${testId}-kind`}
        data-kind={node.waitingOnKind}
      >
        {kindLabel(t, node.waitingOnKind)}
      </span>
      <SinceCell since={node.since} nowMs={nowMs} t={t} />
      <SlaCell slaAt={node.slaAt} overdue={node.overdue} nowMs={nowMs} t={t} />
    </li>
  );
}

export default function WaitingOnPanel({ detail }: { detail: RunDetail }) {
  const t = useT();
  const summary = detail.waitingOn ?? null;
  const nodes = detail.waitingNodes ?? [];
  // 主等待节点：后端摘要优先；只有数组没有摘要时按第一个兜底（半升级/老后端）。
  const primary: WaitingNode | null = summary ?? nodes[0] ?? null;
  const nowMs = useNowMs(primary?.slaAt != null);
  // 无等待 ⇒ 不占位（理由见文件头第 1 条）；必须在所有 hook 之后返回。
  if (!primary) return null;

  const total = summary?.waitingNodeCount ?? nodes.length;
  // 摘要已点名主节点，列表只补「还有谁」，避免同一节点在面板里出现两遍。
  const others = nodes.filter((node) => node.nodeRunId !== primary.nodeRunId);

  return (
    <section
      className="acf-orch-panel acf-orch-wait"
      data-testid="orch-waiting-on"
      aria-label={t('orch.waiting.title')}
    >
      <div className="acf-orch-node-runs-head">
        <h3>{t('orch.waiting.title')}</h3>
        <span data-testid="orch-waiting-count">
          {t('orch.waiting.count', { total })}
        </span>
      </div>
      <ul className="acf-orch-run-list">
        <WaitingRow node={primary} nowMs={nowMs} t={t} testId="orch-waiting-primary" />
        {others.map((node) => (
          <WaitingRow
            key={node.nodeRunId}
            node={node}
            nowMs={nowMs}
            t={t}
            testId="orch-waiting-node"
          />
        ))}
      </ul>
    </section>
  );
}
