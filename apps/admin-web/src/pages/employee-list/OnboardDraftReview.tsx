/**
 * W63-5 · 一句话雇员工 · 草稿卡步骤（从 OnboardEmployeeDrawer 外提，守单函数 300 行体量闸）。
 *
 * 纯展示 + 回调：状态与 API 调用全部留在 OnboardEmployeeDrawer，这里不直连网络。
 */
import { Alert, Button, Checkbox, Input, Space, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import type { OnboardingDraft } from './onboardingTypes';

const NAME_MAX = 64;

export interface OnboardDraftReviewProps {
  draft: OnboardingDraft;
  name: string;
  nameError: boolean;
  acceptedKeys: string[];
  applying: boolean;
  applyError: boolean;
  /** apply 因草稿过期失败（后端 params.reason === DRAFT_EXPIRED）→ 给「重新生成草稿」恢复入口。 */
  draftExpired?: boolean;
  /** 正在按原描述重新生成草稿。 */
  regenerating?: boolean;
  /** 重新生成草稿失败（可再试）。 */
  regenerateError?: boolean;
  onNameChange: (value: string) => void;
  onAcceptedChange: (keys: string[]) => void;
  onBack: () => void;
  onApply: () => void;
  onRegenerate?: () => void;
}

export default function OnboardDraftReview({
  draft,
  name,
  nameError,
  acceptedKeys,
  applying,
  applyError,
  draftExpired = false,
  regenerating = false,
  regenerateError = false,
  onNameChange,
  onAcceptedChange,
  onBack,
  onApply,
  onRegenerate,
}: OnboardDraftReviewProps) {
  const { t } = useTranslation();
  const sourceHint = draft.source === 'heuristic'
    ? t('employeeOnboarding.source.hint.heuristic')
    : null;

  return (
    <Space orientation="vertical" size={16} style={{ width: '100%' }} data-testid="onboard-draft-card">
      <div>
        <Tag color={draft.source === 'heuristic' ? 'orange' : 'blue'} data-testid="onboard-draft-source">
          {draft.source === 'heuristic'
            ? t('employeeOnboarding.source.heuristic')
            : t('employeeOnboarding.source.ai')}
        </Tag>
      </div>
      {sourceHint && (
        <Alert type="warning" showIcon title={sourceHint} data-testid="onboard-source-hint" />
      )}

      <div>
        <Typography.Text strong>{t('employeeOnboarding.section.name')}</Typography.Text>
        <Input
          data-testid="onboard-draft-name"
          aria-label={t('employeeOnboarding.section.name')}
          value={name}
          maxLength={NAME_MAX}
          status={nameError ? 'error' : undefined}
          disabled={applying}
          onChange={(event) => onNameChange(event.target.value)}
        />
        {nameError && (
          <Typography.Text type="danger" data-testid="onboard-name-error">
            {t('employeeOnboarding.name.required')}
          </Typography.Text>
        )}
      </div>

      <div>
        <Typography.Text strong>{t('employeeOnboarding.section.title')}</Typography.Text>
        <div data-testid="onboard-draft-title">{draft.title || t('employeeOnboarding.empty.value')}</div>
      </div>

      <div>
        <Typography.Text strong>{t('employeeOnboarding.section.persona')}</Typography.Text>
        <Typography.Paragraph style={{ marginBottom: 0, whiteSpace: 'pre-wrap' }} data-testid="onboard-draft-persona">
          {draft.personaPrompt || t('employeeOnboarding.empty.value')}
        </Typography.Paragraph>
      </div>

      <div>
        <Typography.Text strong>{t('employeeOnboarding.section.capabilities')}</Typography.Text>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 4 }}>
          {t('employeeOnboarding.capabilities.hint')}
        </Typography.Paragraph>
        {draft.capabilitySet.length === 0 ? (
          <Typography.Text type="secondary" data-testid="onboard-capabilities-empty">
            {t('employeeOnboarding.capabilities.empty')}
          </Typography.Text>
        ) : (
          <Checkbox.Group
            data-testid="onboard-capability-group"
            disabled={applying}
            value={acceptedKeys}
            options={draft.capabilitySet}
            onChange={(values) => onAcceptedChange(values.map((value) => String(value)))}
          />
        )}
      </div>

      <div>
        <Typography.Text strong>{t('employeeOnboarding.section.triggers')}</Typography.Text>
        {draft.triggerConfig.length === 0 ? (
          <div><Typography.Text type="secondary">{t('employeeOnboarding.triggers.empty')}</Typography.Text></div>
        ) : (
          <ul data-testid="onboard-trigger-list" style={{ paddingLeft: 20, marginBottom: 0 }}>
            {draft.triggerConfig.map((trigger, index) => (
              <li key={`${trigger.kind}-${trigger.expression}-${index}`}>
                {`${trigger.kind} · ${trigger.expression} · ${t('employeeOnboarding.trigger.timezone', { tz: trigger.timezone })}`}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <Typography.Text strong>{t('employeeOnboarding.section.grantRequests')}</Typography.Text>
        {draft.grantRequests.length === 0 ? (
          <div><Typography.Text type="secondary">{t('employeeOnboarding.grantRequests.empty')}</Typography.Text></div>
        ) : (
          <ul data-testid="onboard-grant-list" style={{ paddingLeft: 20, marginBottom: 0 }}>
            {draft.grantRequests.map((item) => (
              <li key={item.capabilityKey}>
                {item.reason ? `${item.capabilityKey} · ${item.reason}` : item.capabilityKey}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <Typography.Text strong>{t('employeeOnboarding.section.risks')}</Typography.Text>
        {draft.risks.length === 0 ? (
          <div><Typography.Text type="secondary">{t('employeeOnboarding.risks.empty')}</Typography.Text></div>
        ) : (
          <ul data-testid="onboard-risk-list" style={{ paddingLeft: 20, marginBottom: 0 }}>
            {draft.risks.map((risk, index) => (
              <li key={`${index}-${risk}`}>{risk}</li>
            ))}
          </ul>
        )}
      </div>

      {draftExpired && (
        <Alert
          type="warning"
          showIcon
          data-testid="onboard-draft-expired"
          title={t('employeeOnboarding.draftExpired.title')}
          action={
            <Button
              data-testid="onboard-regenerate"
              size="small"
              loading={regenerating}
              disabled={regenerating || applying}
              onClick={onRegenerate}
            >
              {t('employeeOnboarding.action.regenerate')}
            </Button>
          }
        />
      )}
      {regenerateError && (
        <Alert
          type="error"
          showIcon
          data-testid="onboard-regenerate-error"
          title={t('employeeOnboarding.regenerateError')}
        />
      )}
      {applyError && (
        <Alert
          type="error"
          showIcon
          data-testid="onboard-apply-error"
          title={t('employeeOnboarding.applyError')}
        />
      )}
      <div className="onboard-employee-drawer__actions">
        <Button data-testid="onboard-back" disabled={applying} onClick={onBack}>
          {t('employeeOnboarding.action.back')}
        </Button>
        <Button type="primary" data-testid="onboard-apply" loading={applying} onClick={onApply}>
          {t('employeeOnboarding.action.apply')}
        </Button>
      </div>
    </Space>
  );
}
