/**
 * W4-5：计划卡与授权范围面板（default export，供 lead 挂载到会话详情 / 工作台）。
 *
 *  - 无活跃卡：提供「进入计划模式」入口（可填简要目标）；
 *  - 提议中：批准（可在提案范围内收紧工具白名单 / 路径前缀，提交携带当前摘要指纹）或驳回；
 *  - 已批准 / 活跃：展示授权快照与范围，提供「退出计划模式恢复」；
 *  - 已退出 / 已驳回：只读留痕展示。
 *
 * 归属校验在后端按会话 `createdBy` 收口；前端不重复造权限口径。
 * 词条单元 `agentPlan` 由 lead 跑 `npm run i18n:units` 登记后随路由懒加载。
 */
import { useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Input,
  Modal,
  Popconfirm,
  Space,
  Tag,
  Typography,
} from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import '../../i18n';
import { planApi, type PlanCard, type PlanScope } from './api';
import { showApiError } from '../../utils/error';

const { Text } = Typography;

const STATUS_COLOR: Record<string, string> = {
  proposed: 'gold',
  approved: 'green',
  exited: 'default',
  rejected: 'red',
};

interface PlanCardPanelProps {
  sessionId: string;
  compact?: boolean;
}

function splitCsv(text: string): string[] {
  return text
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export default function PlanCardPanel({ sessionId, compact }: PlanCardPanelProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const [enterOpen, setEnterOpen] = useState(false);
  const [goal, setGoal] = useState('');
  const [approveOpen, setApproveOpen] = useState(false);
  const [toolsText, setToolsText] = useState('');
  const [prefixesText, setPrefixesText] = useState('');

  const activeQuery = useQuery({
    queryKey: ['agent-plan-active', sessionId],
    queryFn: () => planApi.active(sessionId),
  });
  const card: PlanCard | null = activeQuery.data?.card ?? null;
  const grant = activeQuery.data?.grant ?? null;

  const invalidate = () =>
    void queryClient.invalidateQueries({ queryKey: ['agent-plan-active', sessionId] });

  const enterMutation = useMutation({
    mutationFn: () => planApi.enter(sessionId, { goal: goal.trim() }),
    onSuccess: () => {
      setEnterOpen(false);
      setGoal('');
      invalidate();
    },
    onError: (err) => showApiError(err),
  });

  const approveMutation = useMutation({
    mutationFn: (target: PlanCard) => {
      const scope: PlanScope = {
        tools: splitCsv(toolsText),
        pathPrefixes: splitCsv(prefixesText),
      };
      return planApi.approve(target.id, { digest: target.planDigest, allowedScope: scope });
    },
    onSuccess: () => {
      setApproveOpen(false);
      invalidate();
    },
    onError: (err) => showApiError(err),
  });

  const rejectMutation = useMutation({
    mutationFn: (id: string) => planApi.reject(id),
    onSuccess: invalidate,
    onError: (err) => showApiError(err),
  });

  const exitMutation = useMutation({
    mutationFn: () => planApi.exit(sessionId),
    onSuccess: invalidate,
    onError: (err) => showApiError(err),
  });

  const statusLabel = (status: string): string => {
    switch (status) {
      case 'proposed':
        return t('agentPlan.card.status.proposed');
      case 'approved':
        return t('agentPlan.card.status.approved');
      case 'exited':
        return t('agentPlan.card.status.exited');
      case 'rejected':
        return t('agentPlan.card.status.rejected');
      default:
        return status;
    }
  };

  const openApprove = (target: PlanCard) => {
    setToolsText((target.allowedScope.tools ?? []).join(', '));
    setPrefixesText((target.allowedScope.pathPrefixes ?? []).join(', '));
    setApproveOpen(true);
  };

  const renderScope = (scope: PlanScope) => {
    const tools = scope.tools ?? [];
    const prefixes = scope.pathPrefixes ?? [];
    if (tools.length === 0 && prefixes.length === 0) {
      return <Text type="secondary">{t('agentPlan.card.emptyScope')}</Text>;
    }
    return (
      <Space orientation="vertical" size={4}>
        <Space size={[4, 4]} wrap>
          <Text type="secondary">{t('agentPlan.card.scopeTools')}:</Text>
          {tools.length === 0 ? (
            <Text type="secondary">—</Text>
          ) : (
            tools.map((tool) => <Tag key={tool}>{tool}</Tag>)
          )}
        </Space>
        <Space size={[4, 4]} wrap>
          <Text type="secondary">{t('agentPlan.card.scopePrefixes')}:</Text>
          {prefixes.length === 0 ? (
            <Text type="secondary">—</Text>
          ) : (
            prefixes.map((prefix) => <Tag key={prefix}>{prefix}</Tag>)
          )}
        </Space>
      </Space>
    );
  };

  return (
    <Card size={compact ? 'small' : 'medium'} title={t('agentPlan.panel.title')}>
      {activeQuery.isLoading ? null : !card ? (
        <Space orientation="vertical" size={12}>
          <Text type="secondary">{t('agentPlan.panel.noCard')}</Text>
          <Button type="primary" onClick={() => setEnterOpen(true)}>
            {t('agentPlan.panel.enterButton')}
          </Button>
        </Space>
      ) : (
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          {grant ? <Alert type="info" showIcon title={t('agentPlan.panel.grantActiveTip')} /> : null}
          <Space size={[8, 8]} wrap>
            <Tag color={STATUS_COLOR[card.status] ?? 'default'}>{statusLabel(card.status)}</Tag>
            <Text type="secondary">
              {t('agentPlan.card.baseMode')}: {card.baseMode}
            </Text>
            <Text type="secondary">
              {t('agentPlan.card.digest')}: {card.planDigest.slice(0, 12)}
            </Text>
          </Space>

          <Descriptions column={1} size={compact ? 'small' : 'middle'}>
            <Descriptions.Item label={t('agentPlan.card.steps')}>
              <Space orientation="vertical" size={4}>
                {card.steps.map((step) => (
                  <Space key={step.title} orientation="vertical" size={0}>
                    <Text>{step.title}</Text>
                    {step.detail ? <Text type="secondary">{step.detail}</Text> : null}
                  </Space>
                ))}
              </Space>
            </Descriptions.Item>
            <Descriptions.Item label={t('agentPlan.card.resources')}>
              {card.resources.length === 0 ? (
                <Text type="secondary">—</Text>
              ) : (
                <Space size={[4, 4]} wrap>
                  {card.resources.map((resource) => (
                    <Tag key={resource}>{resource}</Tag>
                  ))}
                </Space>
              )}
            </Descriptions.Item>
            <Descriptions.Item label={t('agentPlan.card.sideEffects')}>
              {card.sideEffects.length === 0 ? (
                <Text type="secondary">—</Text>
              ) : (
                <Space orientation="vertical" size={4}>
                  {card.sideEffects.map((item) => (
                    <Text key={item}>{item}</Text>
                  ))}
                </Space>
              )}
            </Descriptions.Item>
            <Descriptions.Item label={t('agentPlan.card.scope')}>
              {renderScope(card.allowedScope)}
            </Descriptions.Item>
          </Descriptions>

          <Space size={[8, 8]} wrap>
            {card.status === 'proposed' ? (
              <>
                <Button type="primary" onClick={() => openApprove(card)}>
                  {t('agentPlan.card.approveButton')}
                </Button>
                <Button
                  danger
                  loading={rejectMutation.isPending}
                  onClick={() => rejectMutation.mutate(card.id)}
                >
                  {t('agentPlan.card.rejectButton')}
                </Button>
              </>
            ) : null}
            {card.status === 'approved' ? (
              <Popconfirm
                title={t('agentPlan.card.exitConfirm')}
                onConfirm={() => exitMutation.mutate()}
              >
                <Button loading={exitMutation.isPending}>
                  {t('agentPlan.card.exitButton')}
                </Button>
              </Popconfirm>
            ) : null}
          </Space>
        </Space>
      )}

      <Modal
        open={enterOpen}
        title={t('agentPlan.enter.modalTitle')}
        okText={t('agentPlan.enter.submit')}
        cancelText={t('agentPlan.common.cancel')}
        onOk={() => enterMutation.mutate()}
        onCancel={() => setEnterOpen(false)}
        confirmLoading={enterMutation.isPending}
      >
        <Input.TextArea
          value={goal}
          onChange={(event) => setGoal(event.target.value)}
          placeholder={t('agentPlan.enter.goalPlaceholder')}
          autoSize={{ minRows: 3 }}
        />
      </Modal>

      <Modal
        open={approveOpen}
        title={t('agentPlan.approve.modalTitle')}
        okText={t('agentPlan.approve.submit')}
        cancelText={t('agentPlan.common.cancel')}
        onOk={() => card && approveMutation.mutate(card)}
        onCancel={() => setApproveOpen(false)}
        confirmLoading={approveMutation.isPending}
      >
        <Space orientation="vertical" size={12}>
          <Space orientation="vertical" size={4}>
            <Text>{t('agentPlan.approve.toolsLabel')}</Text>
            <Input.TextArea
              value={toolsText}
              onChange={(event) => setToolsText(event.target.value)}
              placeholder={t('agentPlan.approve.toolsPlaceholder')}
              autoSize={{ minRows: 2 }}
            />
          </Space>
          <Space orientation="vertical" size={4}>
            <Text>{t('agentPlan.approve.prefixesLabel')}</Text>
            <Input.TextArea
              value={prefixesText}
              onChange={(event) => setPrefixesText(event.target.value)}
              placeholder={t('agentPlan.approve.prefixesPlaceholder')}
              autoSize={{ minRows: 2 }}
            />
          </Space>
          <Text type="secondary">{t('agentPlan.approve.digestNote')}</Text>
        </Space>
      </Modal>
    </Card>
  );
}
