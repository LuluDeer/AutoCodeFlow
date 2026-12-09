/**
 * R296 · 审批 tab 内「本会话生效的免审授权」只读面板（自取数、不提供撤销）。
 *
 * ## 背景
 * 批准时选 `scope=session` 会派生 `aprs-` 行，但审批列表刻意隐藏这些派生行，
 * 操作者看不到本会话有哪些免审在生效。后端 `GET /agent/sessions/:id/grants`
 * 返回当前生效授权（按 expiresAt 升序、上限 100），本面板只做只读展示。
 *
 * ## 口径约束
 * · 失败 / 方法缺失都落到面板自身的失败态 + 重试，**不抛到渲染层**，也不阻塞审批表；
 * · 卸载后不 setState：effect 用 AbortController，在途请求 abort 后不再落状态；
 * · 时间格式化复用 `utils/timeFormat` 的 `formatDateTime`，不裸调 toLocaleString。
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, Space, Table, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { agentApi, type AgentSessionGrant } from '../../api/agent';
import { formatDateTime } from '../../utils/timeFormat';

const { Text, Paragraph } = Typography;

interface SessionGrantsPanelProps {
  sessionId: string;
}

type GrantsState =
  | { status: 'loading' }
  | { status: 'ready'; grants: AgentSessionGrant[] }
  | { status: 'error' };

/** 参数摘要短码：取前 8 位 + `…`；`null` / 空串回落占位符。 */
function digestShort(digest: string | null): string {
  if (!digest) return '—';
  return `${digest.slice(0, 8)}…`;
}

export default function SessionGrantsPanel({ sessionId }: SessionGrantsPanelProps) {
  const { t } = useTranslation();
  const [state, setState] = useState<GrantsState>({ status: 'loading' });
  const [reloadToken, setReloadToken] = useState(0);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      // 容错：测试替身常只 mock 页面用到的方法；方法缺失时降级为失败态，不让页面崩掉。
      const fn = agentApi.listSessionGrants;
      if (typeof fn !== 'function') throw new Error('listSessionGrants unavailable');
      const rows = await fn(sessionId);
      if (signal?.aborted) return;
      const grants = Array.isArray(rows) ? rows : [];
      setState({ status: 'ready', grants });
    } catch {
      if (signal?.aborted) return;
      // 不伪装成「没有授权」：失败态如实呈现，交操作者重试。
      setState({ status: 'error' });
    }
  }, [sessionId]);

  useEffect(() => {
    const ac = new AbortController();
    void load(ac.signal);
    return () => ac.abort();
  }, [load, reloadToken]);

  if (state.status === 'loading') {
    return <Paragraph><Text type="secondary">{t('agents.grants.loading')}</Text></Paragraph>;
  }

  if (state.status === 'error') {
    return (
      <Space size={8} wrap>
        <Text type="danger">{t('agents.grants.loadFailed')}</Text>
        <Button size="small" onClick={() => setReloadToken((n) => n + 1)}>
          {t('agents.grants.retry')}
        </Button>
      </Space>
    );
  }

  if (state.grants.length === 0) {
    return <Paragraph><Text type="secondary">{t('agents.grants.empty')}</Text></Paragraph>;
  }

  return (
    <div style={{ marginBottom: 12 }}>
      <Typography.Title level={5}>{t('agents.grants.title')}</Typography.Title>
      <Paragraph>
        <Text type="secondary">{t('agents.grants.hint')}</Text>
      </Paragraph>
      <Table<AgentSessionGrant>
        rowKey="approvalKey"
        size="small"
        pagination={false}
        dataSource={state.grants}
        columns={[
          {
            title: t('agents.grants.col.tool'),
            dataIndex: 'toolName',
            render: (toolName: string) => <Text code>{toolName}</Text>,
          },
          {
            title: t('agents.grants.col.digest'),
            dataIndex: 'argsDigest',
            render: (digest: string | null) => digestShort(digest),
          },
          {
            title: t('agents.grants.col.decidedBy'),
            dataIndex: 'decidedBy',
            render: (decidedBy: string | null) => decidedBy ?? '—',
          },
          {
            title: t('agents.grants.col.expiresAt'),
            dataIndex: 'expiresAt',
            render: (expiresAt: string | null) => formatDateTime(expiresAt),
          },
        ]}
      />
    </div>
  );
}
