/**
 * P4-E · 升级待处置面板（「被看见」的前端那一半）。
 *
 * 数据来自 `GET /orchestration/escalations/pending`（只读）：已升级节点 + 计数 +
 * 违约时刻 + 已升级时长。点击跳到对应 run 的深链，由抽屉里的处置三动作收口 ——
 * 面板本身**不发任何写请求**，因此不可能变成「自动放行」的旁路。
 *
 * 两条防御：
 *   · 滚动升级窗口里后端可能还没这条路由（前端先上线）：`typeof` 判一下就静默
 *     不渲染，绝不把图列表一起拖红；
 *   · 请求失败同样只是不渲染：这是辅助视图，不是主数据。
 */
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { EscalationPendingItem } from '../api';
import { displayDuration, getOrchestrationApi, useT } from '../view';

export default function EscalationPendingPanel() {
  const t = useT();
  const navigate = useNavigate();
  const [items, setItems] = useState<EscalationPendingItem[] | null>(null);
  const [total, setTotal] = useState(0);

  const load = useCallback(async () => {
    const api = await getOrchestrationApi();
    if (typeof api.listEscalationPending !== 'function') return;
    try {
      const page = await api.listEscalationPending({ page: 1, pageSize: 5 });
      setItems(page.data);
      setTotal(page.total);
    } catch {
      setItems(null);
      setTotal(0);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (total <= 0 || items === null || items.length === 0) return null;

  return (
    <section
      className="acf-orch-card"
      data-testid="orch-escalation-pending"
      aria-label={t('orch.escalation.pending.title')}
    >
      <header className="acf-orch-node-runs-head">
        <h2>{t('orch.escalation.pending.title')}</h2>
        <span data-testid="orch-escalation-pending-total">
          {t('orch.escalation.pending.total', { total })}
        </span>
      </header>
      <p className="acf-orch-panel__hint">{t('orch.escalation.pending.hint')}</p>
      <ul className="acf-orch-run-list">
        {items.map((item) => (
          <li className="acf-orch-run-item" key={item.nodeRunId}>
            <div className="acf-orch-run-item__head">
              <button
                type="button"
                className="acf-btn acf-btn--link"
                data-testid="orch-escalation-open"
                onClick={() =>
                  navigate(
                    `/orchestration-runs/${encodeURIComponent(item.runId)}?nodeRunId=${encodeURIComponent(item.nodeRunId)}`,
                  )
                }
              >
                {item.nodeKey ?? item.nodeRunId}
              </button>
              <span className="acf-orch-run-item__attempt">{item.runState}</span>
            </div>
            <div className="acf-orch-run-item__meta">
              {t('orch.escalation.label.slaAt')} {item.slaAt ?? '—'} ·{' '}
              <span data-testid="orch-escalation-pending-age">
                {t('orch.escalation.label.escalatedFor')}{' '}
                {item.escalatedForMs === null ? '—' : displayDuration(item.escalatedForMs)}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
