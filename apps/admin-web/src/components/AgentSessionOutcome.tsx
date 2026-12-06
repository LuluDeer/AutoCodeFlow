import { Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import type { AgentSession } from '../api/agent';
import { incidentCause, incidentSamples, isIncident } from '../utils/incident';
import AgentIncidentCause from './AgentIncidentCause';
import { isModelRouteBlockedError } from '../utils/model-route-error';

/** Present the persisted question and final answer as text, not as JSON or a
 * 200-character step preview. Never treat a tool result as the Agent's answer. */
export default function AgentSessionOutcome({ session }: { session: AgentSession }) {
  const { t } = useTranslation();
  const question = session.contextJson?.question;
  const answer = session.status === 'succeeded' ? session.resultJson?.conclusion : null;
  const cause = incidentCause(session);
  const samples = incidentSamples(session);
  const style = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } as const;
  const analysisBlocked = isModelRouteBlockedError(session.errorMessage);
  return <>
    {cause && <section aria-label={t('agents.incidentCauseHeading')}>
      <Typography.Title level={5}>{t('agents.incidentCauseHeading')}</Typography.Title>
      <Typography.Paragraph style={style}>
        <AgentIncidentCause session={session} />
      </Typography.Paragraph>
      {samples.length > 1 && (
        <Typography.Text type="secondary">
          {t('agents.incidentSamples', { count: samples.length })}
        </Typography.Text>
      )}
      {analysisBlocked && (
        <Typography.Paragraph type="secondary">
          {t('agents.analysisSkipped')}
        </Typography.Paragraph>
      )}
    </section>}
    {!cause && isIncident(session) && analysisBlocked && <section aria-label={t('agents.incidentCauseHeading')}>
      <Typography.Title level={5}>{t('agents.incidentCauseHeading')}</Typography.Title>
      <Typography.Paragraph type="secondary">{t('agents.incidentCauseUnavailable')}</Typography.Paragraph>
      <Typography.Paragraph type="secondary">{t('agents.analysisSkipped')}</Typography.Paragraph>
    </section>}
    {typeof question === 'string' && question.trim() && <section aria-label={t('agents.questionHeading')}>
      <Typography.Title level={5}>{t('agents.questionHeading')}</Typography.Title>
      <Typography.Paragraph style={style}>{question}</Typography.Paragraph>
    </section>}
    {typeof answer === 'string' && answer.trim() ? <section aria-label={t('agents.answerHeading')}>
      <Typography.Title level={5}>{t('agents.answerHeading')}</Typography.Title>
      <Typography.Paragraph style={style}>{answer}</Typography.Paragraph>
    </section> : session.summary && <Typography.Paragraph type="secondary">{session.summary}</Typography.Paragraph>}
  </>;
}
