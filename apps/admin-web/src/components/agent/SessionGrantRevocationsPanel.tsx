/**
 * R302 · 会话详情页「撤销授权历史」只读面板。
 *
 * ## 定位
 * 与 `SessionGrantsPanel`（「现在还有哪些免审在生效」）互补：本面板回答「本会话
 * 历史上收回过哪些授权」。事实源是 append-only 审计表，**不随审批行 / 授权保留期
 * 清理**；撤销是终态，面板**刻意不提供**恢复 / 重新授权 / 撤销此撤销等任何写入口。
 *
 * ## 契约（admin-api R300-A 审计行投影）
 * · `GET /agent/sessions/:id/grant-revocations?limit=`，ADMIN-only，返回数组；
 * · 审计服务缺席 / 查询失败 ⇒ 503 `DEPENDENCY_UNAVAILABLE`：按**错误态**呈现，
 *   绝不回 200 空数组伪装「没有撤销」；会话不存在 ⇒ 404，同样走错误态。
 *
 * ## 口径约束
 * · 失败 / 方法缺失都落到面板自身的错误态 + 重试，不抛到渲染层、不阻塞审批表；
 * · 卸载后不 setState：effect 用 AbortController，在途请求 abort 后不再落状态；
 * · 时间格式化复用 `utils/timeFormat` 的 `formatDateTime`，不裸调 toLocaleString；
 * · `auditId`（审计行主键）作 rowKey；审批键只露短码，全文放 hover title。
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Space, Table, Tooltip, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { agentApi, type AgentSessionGrantRevocation } from '../../api/agent';
import { formatDateTime } from '../../utils/timeFormat';

const { Text, Paragraph } = Typography;

interface SessionGrantRevocationsPanelProps {
  sessionId: string;
  className?: string;
  /**
   * R308：外部刷新信号。递增即重拉（撤销/批量撤销成功后由页面 bump），
   * 使「撤销 → 历史出现」不依赖整页重载；不变不重复请求（默认 0）。
   */
  refreshToken?: number;
}

type RevocationsState =
  | { status: 'loading' }
  | { status: 'ready'; rows: AgentSessionGrantRevocation[] }
  | { status: 'error' };

/**
 * 审批键短码：前 8 位 + `…`，与仓内 audit 资源 ID、`SessionGrantsPanel` 参数摘要
 * 同一截断口径（见 `components/agent/SessionGrantsPanel.tsx` 的 `digestShort`）。
 * 仓内没有可复用的导出短码工具函数（`digestShort` 是同目录面板私有、面向摘要），
 * 故在本组件内本地实现；`null` / 空串回落占位符。
 */
function approvalKeyShort(key: string | null | undefined, dash: string): string {
  if (!key) return dash;
  return key.length > 8 ? `${key.slice(0, 8)}…` : key;
}

export default function SessionGrantRevocationsPanel({
  sessionId,
  className,
  refreshToken = 0,
}: SessionGrantRevocationsPanelProps) {
  const { t } = useTranslation();
  const [state, setState] = useState<RevocationsState>({ status: 'loading' });
  const [reloadToken, setReloadToken] = useState(0);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      // 容错：测试替身常只 mock 页面用到的方法；方法缺失时降级为失败态，不让页面崩掉。
      const fn = agentApi.listSessionGrantRevocations;
      if (typeof fn !== 'function') throw new Error('listSessionGrantRevocations unavailable');
      const rows = await fn(sessionId);
      if (signal?.aborted) return;
      const revocations = Array.isArray(rows) ? rows : [];
      setState({ status: 'ready', rows: revocations });
    } catch {
      if (signal?.aborted) return;
      // 不伪装成「没有撤销记录」：503（审计缺席 / 查询失败）/ 404 等一律如实落到
      // 错误态交操作者重试——读不到 ≠ 没有撤销。
      setState({ status: 'error' });
    }
  }, [sessionId]);

  useEffect(() => {
    const ac = new AbortController();
    void load(ac.signal);
    return () => ac.abort();
    // R308：refreshToken 变化即重拉（撤销成功后页面 bump）；effect 重跑时 abort 上一次
    // 在途请求 ⇒ 先发后至的旧响应不会覆盖新数据（沿用本文件既有 AbortController 口径，
    // 未新增依赖）。reloadToken 是面板内「重试」按钮的独立信号，两者互不替代。
  }, [load, reloadToken, refreshToken]);

  const dash = t('agents.grantRevocations.dash');

  if (state.status === 'loading') {
    return <Paragraph><Text type="secondary">{t('agents.grantRevocations.loading')}</Text></Paragraph>;
  }

  if (state.status === 'error') {
    return (
      <Space size={8} wrap>
        <Text type="danger">{t('agents.grantRevocations.loadFailed')}</Text>
        <Button size="small" onClick={() => setReloadToken((n) => n + 1)}>
          {t('agents.grantRevocations.retry')}
        </Button>
      </Space>
    );
  }

  if (state.rows.length === 0) {
    return <Paragraph><Text type="secondary">{t('agents.grantRevocations.empty')}</Text></Paragraph>;
  }

  return (
    <div className={className} style={{ marginBottom: 12 }}>
      <Typography.Title level={5}>{t('agents.grantRevocations.title')}</Typography.Title>
      <Paragraph>
        <Text type="secondary">{t('agents.grantRevocations.hint')}</Text>
      </Paragraph>
      <Table<AgentSessionGrantRevocation>
        rowKey="auditId"
        size="small"
        pagination={false}
        dataSource={state.rows}
        // R306：390px 抽屉里多列会把工具名/审批键压成逐字竖排——横向滚动兜住。
        // R307：新增「撤销原因」列（≤200 字，ellipsis + Tooltip 全文）按 240px 估；
        // 原 5 列基线 760 + 原因列 240 ≈ 1000，取 1020 留列内边距余量。
        scroll={{ x: 1020 }}
        columns={[
          {
            title: t('agents.grantRevocations.col.tool'),
            dataIndex: 'toolName',
            render: (toolName: string | null) =>
              toolName ? <Text code>{toolName}</Text> : <Text type="secondary">{dash}</Text>,
          },
          {
            title: t('agents.grantRevocations.col.approvalKey'),
            dataIndex: 'approvalKey',
            render: (approvalKey: string | null) => (
              <Text code title={approvalKey ?? undefined}>
                {approvalKeyShort(approvalKey, dash)}
              </Text>
            ),
          },
          {
            title: t('agents.grantRevocations.col.originalDecidedBy'),
            dataIndex: 'originalDecidedBy',
            render: (originalDecidedBy: string | null) => originalDecidedBy ?? dash,
          },
          {
            title: t('agents.grantRevocations.col.revokedBy'),
            dataIndex: 'revokedBy',
            render: (revokedBy: string | null) => revokedBy ?? dash,
          },
          {
            title: t('agents.grantRevocations.col.reason'),
            dataIndex: 'reason',
            render: (reason: string | null) => {
              // 旧审计行无 reason ⇒ null；前端不再脱敏（读面已是脱敏文本）。
              if (!reason) return dash;
              return (
                <Tooltip title={reason}>
                  <Text ellipsis style={{ maxWidth: 220 }}>{reason}</Text>
                </Tooltip>
              );
            },
          },
          {
            title: t('agents.grantRevocations.col.revokedAt'),
            dataIndex: 'revokedAt',
            render: (revokedAt: string | null) => formatDateTime(revokedAt),
          },
        ]}
      />
    </div>
  );
}
