/**
 * ADR-048（S0-c）：执行触发来源 / 触发者 / 执行谱系。
 *
 * 从 ExecutionInfoCard 抽出的独立子组件（`check-size-caps` 的 300 行函数体
 * 上限）。行为与抽离前逐字一致：任一事实源字段非空才渲染整块，存量执行
 * 四字段全 null 时返回 null（不改变原信息卡读面）。
 */
import { Button, Descriptions, Space, Typography } from 'antd';
import type { DescriptionsProps } from 'antd';
import { CopyOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import '../i18n';
import { message } from '../utils/toast';
import { copyText } from '../utils/clipboard';
import { agentSessionUrl } from '../utils/agentSessionUrl';
import type { TaskExecution } from '../api/tasks';

const { Text } = Typography;

/** ADR-048（S0-c）：triggerSource → 本地化标签（新事实源，不覆盖旧 triggerType 映射）。 */
const TRIGGER_SOURCE_T_KEYS: Record<string, string> = {
  human: 'execDetail.provenance.source.human',
  agent: 'execDetail.provenance.source.agent',
  schedule: 'execDetail.provenance.source.schedule',
  webhook: 'execDetail.provenance.source.webhook',
  dependency: 'execDetail.provenance.source.dependency',
  system: 'execDetail.provenance.source.system',
};

/** 执行谱系短 id：前 8 位；不足 8 位原样展示。 */
function shortExecutionId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}

/** 触发来源文本：新字段优先；为空回退既有 triggerType 标签（存量行兼容）。 */
function formatTriggerSource(
  data: TaskExecution | undefined,
  triggerLabels: Record<string, string>,
  t: TFunction,
): string {
  if (data?.triggerSource) {
    const key = TRIGGER_SOURCE_T_KEYS[data.triggerSource];
    return key ? t(key) : data.triggerSource;
  }
  return triggerLabels[data?.triggerType || ''] ?? data?.triggerType ?? '—';
}

/**
 * 触发者文本：`actorLabel` 优先；否则按 `actorType` 组合：
 * `api_key` → `API Key #id`、`user` → 用户 id、`agent_session` → 会话短 id。
 * 无主体时返回 `—`（不伪造）。
 */
function formatTriggerActor(
  context: TaskExecution['triggerContext'],
  t: TFunction,
): string {
  if (!context) return '—';
  const label = typeof context.actorLabel === 'string' ? context.actorLabel.trim() : '';
  if (label) return label;
  const rawId = context.actorId != null ? String(context.actorId).trim() : '';
  const actorId = rawId.length > 0 ? rawId : null;
  const fallbackId = (value: unknown): string | null =>
    value != null && String(value).trim().length > 0 ? String(value).trim() : null;
  switch (context.actorType) {
    case 'api_key': {
      const apiKeyId = actorId ?? fallbackId(context.apiKeyId);
      return apiKeyId ? `API Key #${apiKeyId}` : '—';
    }
    case 'user': {
      const userId = actorId ?? fallbackId(context.principalId);
      return userId ? t('execDetail.provenance.userActor', { id: userId }) : '—';
    }
    case 'agent_session': {
      const sessionId = actorId ?? fallbackId(context.agentSessionId);
      return sessionId ? shortExecutionId(sessionId) : '—';
    }
    default:
      // system（scheduler / webhook:<taskId> / dependency:<id>）等保留原始 actorId，
      // 它本身就是可诊断线索；无 id 时如实占位。
      return actorId ?? '—';
  }
}

export interface ExecutionTriggerProvenanceProps {
  data: TaskExecution | undefined;
  /** 既有 triggerType 标签映射，由 ExecutionInfoCard 传入，保证回退文案同源。 */
  triggerLabels: Record<string, string>;
  /** UI09 响应式列数，由 ExecutionInfoCard 传入，避免与信息卡主网格配置漂移。 */
  column: DescriptionsProps['column'];
}

export default function ExecutionTriggerProvenance({
  data,
  triggerLabels,
  column,
}: ExecutionTriggerProvenanceProps) {
  const { t } = useTranslation();
  // ADR-048（S0-c）：触发来源 / 触发者 / 执行谱系。任一事实源字段非空才渲染
  // 整块——存量行（四字段全 null）与改动前逐字节一致，不出现空壳/「undefined」。
  const triggerSourceText = formatTriggerSource(data, triggerLabels, t);
  const triggerActorText = formatTriggerActor(data?.triggerContext, t);
  const correlationId = data?.correlationId?.trim() || null;
  const parentExecutionId = data?.parentExecutionId?.trim() || null;
  // 新上下文优先；actorType=agent_session 时 actorId 也是会话 id（tool binder 的
  // 派生口径）；顶级 agentSessionId 是既有字段（旧 Agent 触发行只有它），作兼容回退。
  const contextActorId = data?.triggerContext?.actorId != null
    ? String(data.triggerContext.actorId).trim()
    : '';
  const lineageAgentSessionId =
    data?.triggerContext?.agentSessionId?.trim()
    || (data?.triggerContext?.actorType === 'agent_session' ? contextActorId : '')
    || data?.agentSessionId?.trim()
    || null;
  // 空对象 `{}` 视同未采集：不能让存量行因为一个空上下文多出三行占位。
  const context = data?.triggerContext;
  const hasTriggerContextValue = Boolean(
    context
    && (
      context.actorType
      || context.actorId != null
      || context.actorLabel
      || context.principalId != null
      || context.apiKeyId != null
      || context.agentSessionId
      || context.client
    ),
  );
  const hasProvenance = Boolean(
    data?.triggerSource
      || hasTriggerContextValue
      || correlationId
      || parentExecutionId
      || lineageAgentSessionId,
  );
  const hasLineage = Boolean(correlationId || parentExecutionId || lineageAgentSessionId);

  if (!hasProvenance) return null;

  return (
    <Descriptions column={column} size="small" style={{ marginTop: 4 }}>
      <Descriptions.Item label={t('execDetail.provenance.triggerSource')}>
        <Text style={{ fontSize: 12 }} data-testid="execution-trigger-source">
          {triggerSourceText}
        </Text>
      </Descriptions.Item>
      <Descriptions.Item label={t('execDetail.provenance.actor')}>
        <Text style={{ fontSize: 12, wordBreak: 'break-all' }} data-testid="execution-trigger-actor">
          {triggerActorText}
        </Text>
      </Descriptions.Item>
      <Descriptions.Item label={t('execDetail.provenance.lineage')}>
        {hasLineage ? (
          <Space orientation="vertical" size={2} style={{ width: '100%' }}>
            {correlationId && (
              <Space size={4}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {t('execDetail.provenance.correlation')}:
                </Text>
                <Text
                  code
                  style={{ fontSize: 12 }}
                  title={correlationId}
                  data-testid="execution-correlation-id"
                >
                  {shortExecutionId(correlationId)}
                </Text>
                <Button
                  type="text"
                  size="small"
                  icon={<CopyOutlined />}
                  aria-label={t('execDetail.provenance.copyCorrelationId')}
                  data-testid="copy-correlation-id"
                  onClick={async () => {
                    const ok = await copyText(correlationId);
                    if (ok) message.success(t('execDetail.provenance.correlationIdCopied'));
                    else message.error(t('execDetail.copyFail'));
                  }}
                />
              </Space>
            )}
            {parentExecutionId && (
              <Space size={4}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {t('execDetail.provenance.parentExecution')}:
                </Text>
                {/* 当前项目没有 /executions/:id 路由（执行详情是
                    /tasks/:taskId/executions/:execId）；父执行可能属于另一个任务，
                    拿当前 taskId 拼链接会打开错误任务，故按纯文本展示短 id。 */}
                <Text
                  code
                  style={{ fontSize: 12 }}
                  title={parentExecutionId}
                  data-testid="execution-parent-id"
                >
                  {shortExecutionId(parentExecutionId)}
                </Text>
              </Space>
            )}
            {lineageAgentSessionId && (
              <Space size={4}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {t('execDetail.provenance.agentSession')}:
                </Text>
                <Link
                  to={agentSessionUrl(lineageAgentSessionId)}
                  title={lineageAgentSessionId}
                  aria-label={t('execDetail.provenance.openAgentSession')}
                  data-testid="execution-agent-session-link"
                >
                  <Text code style={{ fontSize: 12 }}>
                    {shortExecutionId(lineageAgentSessionId)}
                  </Text>
                </Link>
              </Space>
            )}
          </Space>
        ) : '—'}
      </Descriptions.Item>
    </Descriptions>
  );
}
