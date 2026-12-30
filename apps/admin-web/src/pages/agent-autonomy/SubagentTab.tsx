/**
 * W3-3：子代理 Tab。
 *
 * 有 `sessionId` 时直接对该会话操作；无 `sessionId` 时提供会话 ID 输入框。
 * 列表 / 派生 / 消息 / 停止 / 结论全部走 `agentAutonomyApi`，归属校验在后端按会话
 * `createdBy` 判定，前端不重复造权限口径。
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Button,
  Input,
  Modal,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { ColumnsType } from 'antd/es/table';
import {
  agentAutonomyApi,
  type SubagentResult,
  type SubagentSummary,
  type SubagentWaitAllResult,
} from './api';
import SpawnSubagentModal from './SpawnSubagentModal';
import SubagentWaitAllModal from './SubagentWaitAllModal';
import { showApiError } from '../../utils/error';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { formatDateTime } from '../../utils/timeFormat';
import { AGENT_SESSION_STATUS_COLOR } from '../../utils/status-color';
import { agentKindLabel, agentStatusLabel } from '../../utils/agent-label';

const { Text } = Typography;

/** 与后端 AGENT_TERMINAL_STATUSES 同口径：进入这些状态后无需再等待或轮询。 */
const TERMINAL_SUBAGENT_STATUSES = new Set([
  'succeeded',
  'failed',
  'aborted',
  'budget_exceeded',
]);

const SUBAGENT_REFETCH_INTERVAL_MS = 2000;
const WAIT_ALL_TIMEOUT_MS = 30000;

function isSubagentTerminal(status: string): boolean {
  return TERMINAL_SUBAGENT_STATUSES.has(status);
}

function isSubagentTimedOut(row: SubagentSummary): boolean {
  if (!row.subagentTimeoutAt || isSubagentTerminal(row.status)) return false;
  const deadline = Date.parse(row.subagentTimeoutAt);
  return Number.isFinite(deadline) && deadline <= Date.now();
}

interface SubagentTabProps {
  sessionId?: string;
}

export default function SubagentTab({ sessionId }: SubagentTabProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [sessionInput, setSessionInput] = useState('');
  const [spawnOpen, setSpawnOpen] = useState(false);
  const [messageTarget, setMessageTarget] = useState<SubagentSummary | null>(null);
  const [messageText, setMessageText] = useState('');
  const [resultTarget, setResultTarget] = useState<SubagentSummary | null>(null);
  const [resultData, setResultData] = useState<SubagentResult | null>(null);
  const [waitAllResult, setWaitAllResult] = useState<SubagentWaitAllResult | null>(null);

  const effectiveSessionId = sessionId ?? sessionInput.trim();

  const listQuery = useQuery({
    queryKey: ['agent-autonomy-subagents', effectiveSessionId],
    queryFn: () => agentAutonomyApi.listSubagents(effectiveSessionId),
    enabled: !!effectiveSessionId,
    refetchInterval: (query) => {
      const rows = query.state.data ?? [];
      return rows.some((row) => !isSubagentTerminal(row.status))
        ? SUBAGENT_REFETCH_INTERVAL_MS
        : false;
    },
  });

  const policyQuery = useQuery({
    queryKey: ['agent-autonomy-subagent-policy'],
    queryFn: () => agentAutonomyApi.getSubagentPolicy(),
    enabled: !!effectiveSessionId,
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['agent-autonomy-subagents'] });
  };

  const stopMutation = useMutation({
    mutationFn: (id: string) => agentAutonomyApi.stopSubagent(id),
    onSuccess: invalidate,
    onError: (err) => showApiError(err),
  });

  const sendMutation = useMutation({
    mutationFn: ({ id, message }: { id: string; message: string }) =>
      agentAutonomyApi.sendSubagentMessage(id, { message }),
    onSuccess: () => {
      setMessageTarget(null);
      setMessageText('');
      invalidate();
    },
    onError: (err) => showApiError(err),
  });

  const waitAllMutation = useMutation({
    mutationFn: () =>
      agentAutonomyApi.waitAllSubagents(effectiveSessionId, {
        timeoutMs: WAIT_ALL_TIMEOUT_MS,
      }),
    onSuccess: (data) => {
      setWaitAllResult(data);
      invalidate();
    },
    onError: (err) => showApiError(err),
  });

  const subagents = listQuery.data ?? [];
  const activeSubagentCount = subagents.filter(
    (row) => !isSubagentTerminal(row.status),
  ).length;

  const openResult = async (row: SubagentSummary) => {
    setResultTarget(row);
    setResultData(null);
    try {
      const data = await agentAutonomyApi.readSubagentResult(row.id);
      setResultData(data);
    } catch (err) {
      showApiError(err);
      setResultTarget(null);
    }
  };

  const columns: ColumnsType<SubagentSummary> = [
    {
      title: t('agentAutonomy.subagent.title'),
      dataIndex: 'title',
      render: (title: string | null, row) => (
        <Link to={`/agent-sessions?session=${row.id}`}>
          {title ?? row.id.slice(0, 8)}
        </Link>
      ),
    },
    {
      title: t('agentAutonomy.subagent.status'),
      dataIndex: 'status',
      width: 110,
      render: (status: string) => (
        <Tag color={AGENT_SESSION_STATUS_COLOR[status] ?? 'default'}>
          {agentStatusLabel(status, t)}
        </Tag>
      ),
    },
    {
      title: t('agentAutonomy.subagent.kind'),
      dataIndex: 'kind',
      width: 110,
      render: (kind: string) => agentKindLabel(kind, t),
    },
    { title: t('agentAutonomy.subagent.steps'), dataIndex: 'totalSteps', width: 80 },
    { title: t('agentAutonomy.subagent.toolCalls'), dataIndex: 'totalToolCalls', width: 90 },
    {
      title: t('agentAutonomy.subagent.tokens'),
      dataIndex: 'totalTokensIn',
      width: 100,
      render: (_: number, row) => row.totalTokensIn + row.totalTokensOut,
    },
    {
      title: t('agentAutonomy.subagent.createdAt'),
      dataIndex: 'createdAt',
      width: 170,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: t('agentAutonomy.subagent.timeoutAt'),
      dataIndex: 'subagentTimeoutAt',
      width: 190,
      render: (value: string | null, row) =>
        value ? (
          <Space size={4}>
            <span>{formatDateTime(value)}</span>
            {isSubagentTimedOut(row) && (
              <Tag color="volcano">{t('agentAutonomy.subagent.timeoutExpired')}</Tag>
            )}
          </Space>
        ) : (
          '—'
        ),
    },
    {
      title: t('agentAutonomy.common.submit'),
      key: 'actions',
      width: 230,
      render: (_, row) => (
        <Space>
          <Button size="small" onClick={() => setMessageTarget(row)}>
            {t('agentAutonomy.subagent.actionMessage')}
          </Button>
          <Button size="small" onClick={() => void openResult(row)}>
            {t('agentAutonomy.subagent.actionResult')}
          </Button>
          <Button
            size="small"
            danger
            onClick={(event) => {
              void dangerPopconfirm({ title: t('agentAutonomy.subagent.stopConfirm'), event })
                .then((confirmed) => { if (confirmed) stopMutation.mutate(row.id); });
            }}
          >
            {t('agentAutonomy.subagent.actionStop')}
          </Button>
        </Space>
      ),
    },
  ];

  return (
    <Space orientation="vertical" style={{ width: '100%' }}>
      {!sessionId && (
        <Input
          allowClear
          value={sessionInput}
          onChange={(e) => setSessionInput(e.target.value)}
          placeholder={t('agentAutonomy.panel.sessionIdInput')}
        />
      )}
      <Space>
        <Button
          type="primary"
          disabled={!effectiveSessionId}
          data-testid="spawn-subagent"
          onClick={() => setSpawnOpen(true)}
        >
          {t('agentAutonomy.subagent.spawnButton')}
        </Button>
        <Button
          disabled={!effectiveSessionId || activeSubagentCount === 0}
          loading={waitAllMutation.isPending}
          data-testid="wait-all-subagents"
          onClick={() => waitAllMutation.mutate()}
        >
          {t('agentAutonomy.subagent.waitAll')}
        </Button>
      </Space>
      {effectiveSessionId && policyQuery.data && (
        <Text type="secondary" data-testid="subagent-policy-summary">
          {t('agentAutonomy.subagent.policySummary', {
            used: activeSubagentCount,
            max: policyQuery.data.maxConcurrent,
            minutes: Math.round(policyQuery.data.timeoutMs / 60000),
          })}
        </Text>
      )}
      {!effectiveSessionId ? (
        <Text type="secondary">{t('agentAutonomy.subagent.noSessionTip')}</Text>
      ) : (
        <Table
          rowKey="id"
          loading={listQuery.isLoading}
          columns={columns}
          dataSource={listQuery.data ?? []}
          pagination={false}
          locale={{ emptyText: t('agentAutonomy.subagent.empty') }}
        />
      )}

      <SpawnSubagentModal
        open={spawnOpen}
        sessionId={effectiveSessionId}
        onClose={() => setSpawnOpen(false)}
        onSubmitted={invalidate}
      />

      <Modal
        open={!!messageTarget}
        title={t('agentAutonomy.subagent.messageTitle')}
        onCancel={() => {
          setMessageTarget(null);
          setMessageText('');
        }}
        footer={
          <Space>
            <Button
              onClick={() => {
                setMessageTarget(null);
                setMessageText('');
              }}
            >
              {t('agentAutonomy.common.cancel')}
            </Button>
            <Button
              type="primary"
              loading={sendMutation.isPending}
              disabled={!messageText.trim()}
              onClick={() =>
                messageTarget &&
                sendMutation.mutate({ id: messageTarget.id, message: messageText.trim() })
              }
            >
              {t('agentAutonomy.common.submit')}
            </Button>
          </Space>
        }
      >
        <Input.TextArea
          rows={4}
          maxLength={4000}
          value={messageText}
          onChange={(e) => setMessageText(e.target.value)}
          placeholder={t('agentAutonomy.subagent.messagePlaceholder')}
        />
      </Modal>

      <Modal
        open={!!resultTarget}
        title={t('agentAutonomy.subagent.resultTitle')}
        onCancel={() => setResultTarget(null)}
        footer={<Button onClick={() => setResultTarget(null)}>{t('agentAutonomy.common.cancel')}</Button>}
      >
        {resultData ? (
          <Space orientation="vertical" style={{ width: '100%' }}>
            <Text type="secondary">
              {t('agentAutonomy.subagent.resultSteps', { count: resultData.totalSteps })}
            </Text>
            {resultData.summary && (
              <>
                <Text strong>{t('agentAutonomy.subagent.resultSummary')}</Text>
                <Text>{resultData.summary}</Text>
              </>
            )}
            {resultData.lastAssistant?.content && (
              <>
                <Text strong>{t('agentAutonomy.subagent.resultLastAssistant')}</Text>
                <Text>{resultData.lastAssistant.content}</Text>
              </>
            )}
            {!resultData.summary && !resultData.lastAssistant?.content && (
              <Text type="secondary">{t('agentAutonomy.subagent.resultEmpty')}</Text>
            )}
          </Space>
        ) : null}
      </Modal>

      <SubagentWaitAllModal
        result={waitAllResult}
        onClose={() => setWaitAllResult(null)}
      />
    </Space>
  );
}
