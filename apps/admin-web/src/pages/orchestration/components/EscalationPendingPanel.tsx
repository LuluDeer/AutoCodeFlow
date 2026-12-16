/**
 * P4-E · 升级待处置面板（「被看见」的前端那一半）。
 *
 * 数据来自 `GET /orchestration/escalations/pending`（只读）：已升级节点 + 计数 +
 * 违约时刻 + 已升级时长。点击跳到对应 run 的深链，在目标节点行确认处置 ——
 * 面板本身**不发任何写请求**，因此不可能变成「自动放行」的旁路。
 *
 * 旧客户端缺少查询方法或查询成功但没有待办时隐藏面板；请求失败在本地提示并
 * 单独重试，不能把「不知道」当成「没有」，也不阻塞图列表。
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { EscalationPendingPage } from '../api';
import { displayDuration, displayTime, getOrchestrationApi, useT } from '../view';
import { RunStateLabel } from './Labels';
import PageNav from './PageNav';
import { ErrorBlock } from './Ui';

const PAGE_SIZE = 5;
const LEGACY_MAX_PAGE = 100; // EscalationPendingQueryDto.page 上限，仅用于旧版 OFFSET 分页。

export default function EscalationPendingPanel({ refreshKey = 0 }: { refreshKey?: number }) {
  // 整页刷新必须丢弃历史游标，从最新待办起点重读；面板重试则保留当前页。
  return <PendingList key={refreshKey} />;
}

function PendingList() {
  const t = useT();
  const navigate = useNavigate();
  // 游标栈的栈顶是当前页起点；仅旧服务端用数字页码。
  const [position, setPosition] = useState<string[] | number>(['']);
  const page = typeof position === 'number' ? position : position.length;
  const cursor = typeof position === 'number' ? undefined : position[page - 1];
  const [retryKey, setRetryKey] = useState(0);
  const [result, setResult] = useState<EscalationPendingPage | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      setStatus('loading');
      try {
        const api = await getOrchestrationApi();
        if (signal.aborted) return;
        const params = cursor === undefined
          ? { page, pageSize: PAGE_SIZE }
          : { cursor, pageSize: PAGE_SIZE };
        const next = typeof api.listEscalationPending === 'function'
          ? await api.listEscalationPending(params, signal)
          : null;
        if (signal.aborted) return;
        if (next && page > 1 && next.data.length === 0) {
          // 翻页期间待办可能已被处置。回到起点，首屏为空时直接隐藏，不再重试。
          setPosition(next.nextCursor === undefined ? 1 : ['']);
          return;
        }
        // 游标响应的 page 恒为 1；保留本地页码，续页加载时让页码与可见的行保持一致。
        setResult(next && { ...next, page });
        setStatus('ready');
      } catch {
        if (signal.aborted) return;
        setResult(null);
        setStatus('failed');
      }
    }
    void load();
    return () => controller.abort();
  }, [page, cursor, retryKey]);

  if (status === 'failed') {
    return (
      <ErrorBlock
        testId="orch-escalation-pending-error"
        title={t('orch.escalation.pending.loadFail')}
        onRetry={() => setRetryKey((key) => key + 1)}
        retryLabel={t('orch.refresh')}
      />
    );
  }
  if (!result || result.total <= 0 || result.data.length === 0) return null;
  const { data: items, total, nextCursor } = result;
  const loading = status === 'loading';

  const changePage = (target: number) => {
    if (nextCursor === undefined || typeof position === 'number') {
      // 旧服务端翻回第一页时也使用页码，避免重复探测不支持的游标。
      setPosition(target);
    } else if (target < page) {
      setPosition(position.slice(0, target));
    } else if (nextCursor) {
      setPosition([...position, nextCursor]);
    }
  };

  return (
    <section
      className="acf-orch-card"
      data-testid="orch-escalation-pending"
      aria-label={t('orch.escalation.pending.title')}
      aria-busy={loading}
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
              <span className="acf-orch-run-item__attempt">
                <RunStateLabel state={item.runState} />
              </span>
            </div>
            <div className="acf-orch-run-item__meta">
              {t('orch.escalation.label.slaAt')} {displayTime(item.slaAt)} ·{' '}
              <span data-testid="orch-escalation-pending-age">
                {t('orch.escalation.label.escalatedFor')}{' '}
                {displayDuration(item.escalatedForMs)}
              </span>
            </div>
          </li>
        ))}
      </ul>
      <PageNav
        page={result.page}
        pageSize={PAGE_SIZE}
        total={total}
        busy={loading}
        {...(nextCursor === undefined ? { maxPage: LEGACY_MAX_PAGE } : { hasNext: !!nextCursor })}
        onChange={changePage}
        label={t('orch.escalation.pending.title')}
      />
    </section>
  );
}
