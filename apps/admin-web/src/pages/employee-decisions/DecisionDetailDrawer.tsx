/**
 * P1 S4 · 待裁决详情抽屉。
 *
 * 只消费后端真实字段：`chosen/rationale` 存在时按 `decidedBy` 显示主脑建议或
 * 人工结论；字段为空时显示「等待主脑裁决」，不生成任何模拟建议。
 * `needsHuman`（红档升级标记）为真时只保留「人工覆盖」。
 */
import { useEffect, useState } from 'react';
import { Alert, Button, Drawer, Input, Radio, Space, Typography } from 'antd';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import {
  overrideEmployeeDecision,
  resolveEmployeeDecision,
  type DecisionDecidedBy,
  type DecisionOption,
  type DecisionStatus,
  type EmployeeDecision,
} from '../../api/employee-decisions';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';

function statusLabel(t: TFunction, status: DecisionStatus): string {
  switch (status) {
    case 'decided':
      return t('empDetail.decisions.status.decided');
    case 'applied':
      return t('empDetail.decisions.status.applied');
    case 'superseded':
      return t('empDetail.decisions.status.superseded');
    default:
      return t('empDetail.decisions.status.proposed');
  }
}

/** decidedBy 不能混译：brain=主脑裁决，human=人工裁决，manager=主管裁决，null=未裁决。 */
function decidedByLabel(t: TFunction, decidedBy: DecisionDecidedBy): string {
  switch (decidedBy) {
    case 'brain':
      return t('empDetail.decisions.decidedBy.brain');
    case 'human':
      return t('empDetail.decisions.decidedBy.human');
    case 'manager':
      return t('empDetail.decisions.decidedBy.manager');
    default:
      return t('empDetail.decisions.decidedBy.none');
  }
}

function optionLabel(options: DecisionOption[], key: string | null): string {
  if (!key) return '';
  const found = options.find((option) => option.key === key);
  return found ? `${found.key} · ${found.label}` : key;
}

export interface DecisionDetailDrawerProps {
  open: boolean;
  decision: EmployeeDecision | null;
  loading?: boolean;
  onClose: () => void;
  onChanged: () => void;
}

export default function DecisionDetailDrawer({
  open,
  decision,
  loading = false,
  onClose,
  onChanged,
}: DecisionDetailDrawerProps) {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState('');
  const [rationale, setRationale] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [validationError, setValidationError] = useState('');

  const decisionId = decision?.id;
  const serverChosen = decision?.chosen ?? null;
  const serverRationale = decision?.rationale ?? null;

  // 每次打开/切换事项都以服务端返回的字段重置草稿，避免上一事项的理由串到下一事项。
  useEffect(() => {
    if (!open || !decisionId) return;
    setChosen(serverChosen ?? '');
    setRationale(serverRationale ?? '');
    setValidationError('');
  }, [open, decisionId, serverChosen, serverRationale]);

  const submit = async (action: 'resolve' | 'override') => {
    if (!decision || submitting) return;
    if (!chosen || !rationale.trim()) {
      setValidationError(t('empDetail.decisions.rationale.required'));
      return;
    }
    setValidationError('');
    setSubmitting(true);
    try {
      const body = { chosen, rationale: rationale.trim() };
      if (action === 'override') {
        await overrideEmployeeDecision(decision.id, body);
        message.success(t('empDetail.decisions.overrideDone'));
      } else {
        await resolveEmployeeDecision(decision.id, body);
        message.success(t('empDetail.decisions.resolveDone'));
      }
      onChanged();
      onClose();
    } catch (error: unknown) {
      showApiError(error, t('empDetail.decisions.submitFail'));
    } finally {
      setSubmitting(false);
    }
  };

  const canAct = decision?.status === 'proposed';
  const needsHuman = decision?.needsHuman === true;
  const options = decision?.options ?? [];
  const evidence = Array.isArray(decision?.evidence) ? decision.evidence : [];
  const decidedBy = decision?.decidedBy ?? null;
  const suggestionTitle = decidedBy === 'human'
    ? t('empDetail.decisions.suggestion.human')
    : decidedBy === 'manager'
      ? t('empDetail.decisions.decidedBy.manager')
      : canAct
        ? t('empDetail.decisions.suggestion.brain')
        : decidedByLabel(t, decidedBy);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={560}
      keyboard
      destroyOnHidden
      title={t('empDetail.decisions.detail.title')}
    >
      <div data-testid="decision-detail-drawer" style={{ maxWidth: '100%', overflowX: 'hidden' }}>
        {loading || !decision ? (
          <div data-testid="decision-detail-loading">
            <Typography.Text type="secondary">{t('empDetail.decisions.detail.loading')}</Typography.Text>
          </div>
        ) : (
          <Space orientation="vertical" size={16} style={{ width: '100%' }}>
            <div data-testid="decision-detail-question">
              <Typography.Text strong>{t('empDetail.decisions.section.question')}</Typography.Text>
              <div style={{ wordBreak: 'break-word' }}>{decision.question}</div>
              <div>{t('empDetail.decisions.section.subject')}</div>
              <div style={{ wordBreak: 'break-word' }}>{`${decision.subjectType} · ${decision.subjectId}`}</div>
            </div>

            <div data-testid="decision-detail-evidence">
              <Typography.Text strong>{t('empDetail.decisions.section.evidence')}</Typography.Text>
              {evidence.length === 0 ? (
                <div><Typography.Text type="secondary">{t('empDetail.decisions.evidence.none')}</Typography.Text></div>
              ) : (
                <ul style={{ paddingLeft: 20, marginBottom: 0 }}>
                  {evidence.map((item, index) => (
                    <li key={`${index}-${item}`} style={{ wordBreak: 'break-word' }}>{item}</li>
                  ))}
                </ul>
              )}
            </div>

            <div data-testid="decision-detail-options">
              <Typography.Text strong>{t('empDetail.decisions.section.options')}</Typography.Text>
              <Radio.Group
                value={chosen}
                onChange={(event) => {
                  setChosen(event.target.value as string);
                  setValidationError('');
                }}
                disabled={!canAct}
                style={{ width: '100%' }}
              >
                <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                  {options.map((option) => (
                    <Radio key={option.key} value={option.key} style={{ maxWidth: '100%' }}>
                      <span>{`${option.key} · ${option.label}`}</span>
                      <div style={{ color: 'var(--acf-color-text-secondary)', wordBreak: 'break-word' }}>
                        {t('empDetail.decisions.option.impact', { impact: option.impact })}
                      </div>
                    </Radio>
                  ))}
                </Space>
              </Radio.Group>
            </div>

            <div data-testid="decision-detail-suggestion">
              <Typography.Text strong>{t('empDetail.decisions.section.suggestion')}</Typography.Text>
              {decision.chosen ? (
                <div style={{ wordBreak: 'break-word' }}>
                  <div>{suggestionTitle}</div>
                  <div>{optionLabel(options, decision.chosen)}</div>
                  {decision.rationale ? (
                    <Typography.Text type="secondary">{decision.rationale}</Typography.Text>
                  ) : null}
                </div>
              ) : (
                <Alert
                  type="info"
                  showIcon
                  title={t('empDetail.decisions.suggestion.waiting')}
                />
              )}
            </div>

            <div style={{ color: 'var(--acf-color-text-secondary)', wordBreak: 'break-word' }}>
              <div>{t('empDetail.decisions.meta.created', { time: formatDateTime(decision.createdAt) })}</div>
              <div>
                {decision.policyVersion
                  ? t('empDetail.decisions.meta.policy', { version: decision.policyVersion })
                  : t('empDetail.decisions.meta.noPolicy')}
              </div>
              {decision.decidedAt ? (
                <div>{t('empDetail.decisions.meta.decided', { time: formatDateTime(decision.decidedAt) })}</div>
              ) : null}
            </div>

            {canAct ? (
              <div data-testid="decision-detail-actions" style={{ width: '100%' }}>
                {needsHuman && (
                  <Alert
                    type="warning"
                    showIcon
                    style={{ marginBottom: 12 }}
                    title={t('empDetail.decisions.needsHuman.tip')}
                  />
                )}
                <Typography.Text strong>{t('empDetail.decisions.section.rationale')}</Typography.Text>
                <Input.TextArea
                  aria-label={t('empDetail.decisions.section.rationale')}
                  placeholder={t('empDetail.decisions.rationale.placeholder')}
                  rows={3}
                  value={rationale}
                  onChange={(event) => {
                    setRationale(event.target.value);
                    setValidationError('');
                  }}
                  data-testid="decision-detail-rationale"
                  style={{ marginTop: 8 }}
                />
                {validationError && (
                  <div data-testid="decision-detail-validation" style={{ color: 'var(--acf-color-danger-text)', marginTop: 4 }}>
                    {validationError}
                  </div>
                )}
                <Space size={8} wrap style={{ marginTop: 12 }}>
                  {!needsHuman && (
                    <Button
                      type="primary"
                      data-testid="decision-resolve"
                      loading={submitting}
                      onClick={() => void submit('resolve')}
                    >
                      {t('empDetail.decisions.action.resolve')}
                    </Button>
                  )}
                  <Button
                    danger={needsHuman}
                    data-testid="decision-override"
                    loading={submitting}
                    onClick={() => void submit('override')}
                  >
                    {t('empDetail.decisions.action.override')}
                  </Button>
                  <Button data-testid="decision-detail-close" onClick={onClose}>
                    {t('empDetail.decisions.cancel')}
                  </Button>
                </Space>
              </div>
            ) : (
              <Alert
                type="success"
                showIcon
                data-testid="decision-detail-readonly"
                title={t('empDetail.decisions.readonly.tip', {
                  status: statusLabel(t, decision.status),
                  decidedBy: decidedByLabel(t, decision.decidedBy),
                })}
              />
            )}
          </Space>
        )}
      </div>
    </Drawer>
  );
}
