import { useTranslation } from 'react-i18next';
import type { AgentSession } from '../api/agent';
import { formatIncidentCause, incidentCause } from '../utils/incident';

/**
 * incident 会话的一行事件原因（纯文本）。
 *
 * 收件箱与 Agent 会话分属两个 i18n 路由单元：本组件只服务 Agent 会话，
 * key 必须落在 `agentSessions` 单元内；收件箱那侧用自己的文案。
 */
export default function AgentIncidentCause({ session, prefix }: {
  session: AgentSession;
  /** true 时加「原因：」前缀，用于列表行的第二行。 */
  prefix?: boolean;
}) {
  const { t } = useTranslation();
  const cause = incidentCause(session);
  if (!cause) return null;
  const text = formatIncidentCause(cause, (address, appName) => (appName
    ? t('agents.executorOfflineWithApp', { address, app: appName })
    : t('agents.executorOffline', { address })));
  return <>{prefix ? t('agents.rowCause', { message: text }) : text}</>;
}

