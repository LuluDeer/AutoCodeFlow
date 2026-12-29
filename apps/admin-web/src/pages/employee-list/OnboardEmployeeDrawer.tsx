/**
 * W63-5 · 「一句话雇员工」抽屉（合同 docs/plan/digital-employee-closeloop-v1.md §3/§4）。
 *
 * 三步：描述岗位 → 确认/微调草稿卡 → 创建完成。
 * 治理边界（与合同一致，不越权）：
 *  · 只创建 **draft** 员工 + **draft** 版本，不发布、不写授权申请、不授予任何权限；
 *  · 草稿卡每个区块都按 `normalizeOnboardingDraft` 归一（AI 缺席时后端返回启发式兜底，UI 不猜字段）；
 *  · 创建前名称必填校验；`acceptCapabilityKeys` 只提交草稿里真实存在的能力 key（未知 key 不发）。
 */
import './onboard-employee-drawer.css';
import { useEffect, useState } from 'react';
import { Alert, Button, Drawer, Input, Space, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import {
  applyOnboardingDraft,
  createOnboardingDraft,
  type OnboardingDraft,
} from '../../api/employeeOnboarding';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import OnboardDraftReview from './OnboardDraftReview';
import {
  buildOnboardingApplyPayload,
  normalizeOnboardingApplyResult,
  normalizeOnboardingDraft,
  onboardingDraftErrorReason,
} from './onboardingTypes';

const DESCRIPTION_MAX = 2000;

export interface OnboardEmployeeDrawerProps {
  open: boolean;
  /** 当前项目过滤器命中的项目 id（'default'/all 时由列表页传 undefined）。 */
  projectId?: string;
  onClose: () => void;
  /** 创建成功后跳转员工详情（由列表页注入 nav）。 */
  onCreated?: (employeeId: string) => void;
}

type OnboardStep = 'describe' | 'review' | 'result';

export default function OnboardEmployeeDrawer({
  open,
  projectId,
  onClose,
  onCreated,
}: OnboardEmployeeDrawerProps) {
  const { t } = useTranslation();
  const [step, setStep] = useState<OnboardStep>('describe');
  const [description, setDescription] = useState('');
  const [generating, setGenerating] = useState(false);
  const [draftError, setDraftError] = useState(false);
  const [draft, setDraft] = useState<OnboardingDraft | null>(null);
  const [draftName, setDraftName] = useState('');
  const [nameError, setNameError] = useState(false);
  const [acceptedKeys, setAcceptedKeys] = useState<string[]>([]);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState(false);
  // 草稿令牌 ≤30 分钟过期：apply 失败时按后端 params.reason 区分「过期」并给一键重新生成入口。
  const [draftExpired, setDraftExpired] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [regenerateError, setRegenerateError] = useState(false);
  const [created, setCreated] = useState<{ employeeId: string; pendingGrants: string[] } | null>(null);

  // 每次重新打开都回到初始态：上一次的草稿/勾选/错误不得串到下一次雇佣。
  useEffect(() => {
    if (!open) return;
    setStep('describe');
    setDescription('');
    setGenerating(false);
    setDraftError(false);
    setDraft(null);
    setDraftName('');
    setNameError(false);
    setAcceptedKeys([]);
    setApplying(false);
    setApplyError(false);
    setDraftExpired(false);
    setRegenerating(false);
    setRegenerateError(false);
    setCreated(null);
  }, [open]);

  const trimmedDescription = description.trim();
  const canGenerate = trimmedDescription.length > 0 && !generating;

  const handleGenerate = async () => {
    if (!trimmedDescription || generating) return;
    setGenerating(true);
    setDraftError(false);
    try {
      const raw = await createOnboardingDraft({
        description: trimmedDescription,
        ...(projectId ? { projectId } : {}),
      });
      const normalized = normalizeOnboardingDraft(raw);
      if (!normalized) {
        setDraftError(true);
        return;
      }
      setDraft(normalized);
      setDraftName(normalized.name);
      setNameError(false);
      setAcceptedKeys(normalized.capabilitySet);
      setApplyError(false);
      setDraftExpired(false);
      setRegenerateError(false);
      setStep('review');
    } catch (err: unknown) {
      setDraftError(true);
      showApiError(err, t('employeeOnboarding.draftError'));
    } finally {
      setGenerating(false);
    }
  };

  // 草稿过期恢复：用用户已填的描述（description 全程保留，不丢输入）重新生成草稿卡。
  const handleRegenerate = async () => {
    if (regenerating) return;
    if (!trimmedDescription) {
      setStep('describe');
      return;
    }
    setRegenerating(true);
    setRegenerateError(false);
    try {
      const raw = await createOnboardingDraft({
        description: trimmedDescription,
        ...(projectId ? { projectId } : {}),
      });
      const normalized = normalizeOnboardingDraft(raw);
      if (!normalized) {
        setRegenerateError(true);
        return;
      }
      setDraft(normalized);
      setDraftName(normalized.name);
      setNameError(false);
      setAcceptedKeys(normalized.capabilitySet);
      setDraftExpired(false);
      setApplyError(false);
      setStep('review');
    } catch (err: unknown) {
      setRegenerateError(true);
      showApiError(err, t('employeeOnboarding.draftError'));
    } finally {
      setRegenerating(false);
    }
  };

  const handleApply = async () => {
    if (!draft || applying) return;
    const name = draftName.trim();
    if (!name) {
      setNameError(true);
      return;
    }
    setNameError(false);
    setApplying(true);
    setApplyError(false);
    try {
      const raw = await applyOnboardingDraft(
        draft.draftId,
        buildOnboardingApplyPayload(draft, name, acceptedKeys),
      );
      const result = normalizeOnboardingApplyResult(raw);
      if (!result) {
        setApplyError(true);
        return;
      }
      setCreated({ employeeId: result.employeeId, pendingGrants: result.pendingGrants });
      setStep('result');
      message.success(t('employeeOnboarding.createdToast'));
    } catch (err: unknown) {
      if (onboardingDraftErrorReason(err) === 'DRAFT_EXPIRED') {
        // 过期是可恢复的：不显示通用失败条，改为「已过期 + 重新生成草稿」入口。
        setDraftExpired(true);
        setApplyError(false);
      } else {
        setApplyError(true);
        setDraftExpired(false);
      }
      showApiError(err, t('employeeOnboarding.applyError'));
    } finally {
      setApplying(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={640}
      destroyOnHidden
      title={t('employeeOnboarding.title')}
    >
      <div data-testid="onboard-employee-drawer" className="onboard-employee-drawer">
        <Typography.Paragraph type="secondary">
          {t('employeeOnboarding.subtitle')}
        </Typography.Paragraph>

        {step === 'describe' && (
          <Space orientation="vertical" size={12} style={{ width: '100%' }}>
            <Typography.Text strong>{t('employeeOnboarding.description.label')}</Typography.Text>
            <Input.TextArea
              data-testid="onboard-description"
              aria-label={t('employeeOnboarding.description.label')}
              placeholder={t('employeeOnboarding.description.placeholder')}
              value={description}
              maxLength={DESCRIPTION_MAX}
              rows={6}
              showCount
              disabled={generating}
              onChange={(event) => {
                setDescription(event.target.value);
                setDraftError(false);
              }}
            />
            {draftError && (
              <Alert
                type="error"
                showIcon
                data-testid="onboard-draft-error"
                title={t('employeeOnboarding.draftError')}
              />
            )}
            <div className="onboard-employee-drawer__actions">
              <Button onClick={onClose} disabled={generating}>
                {t('employeeOnboarding.action.cancel')}
              </Button>
              <Button
                type="primary"
                data-testid="onboard-generate"
                loading={generating}
                disabled={!canGenerate}
                onClick={() => void handleGenerate()}
              >
                {generating
                  ? t('employeeOnboarding.generating')
                  : t('employeeOnboarding.action.generate')}
              </Button>
            </div>
          </Space>
        )}

        {step === 'review' && draft && (
          <OnboardDraftReview
            draft={draft}
            name={draftName}
            nameError={nameError}
            acceptedKeys={acceptedKeys}
            applying={applying}
            applyError={applyError}
            draftExpired={draftExpired}
            regenerating={regenerating}
            regenerateError={regenerateError}
            onRegenerate={() => void handleRegenerate()}
            onNameChange={(value) => {
              setDraftName(value);
              setNameError(false);
            }}
            onAcceptedChange={setAcceptedKeys}
            onBack={() => setStep('describe')}
            onApply={() => void handleApply()}
          />
        )}

        {step === 'result' && created && (
          <Space orientation="vertical" size={16} style={{ width: '100%' }} data-testid="onboard-result">
            <Alert type="success" showIcon title={t('employeeOnboarding.result.title')} />
            <Typography.Paragraph style={{ marginBottom: 0 }}>
              {t('employeeOnboarding.result.description')}
            </Typography.Paragraph>
            <div data-testid="onboard-result-grants">
              <Typography.Text strong>{t('employeeOnboarding.result.pendingGrants.label')}</Typography.Text>
              <div>
                {created.pendingGrants.length === 0
                  ? t('employeeOnboarding.result.pendingGrants.none')
                  : t('employeeOnboarding.result.pendingGrants', { keys: created.pendingGrants.join(', ') })}
              </div>
            </div>
            <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
              {t('employeeOnboarding.result.nextHint')}
            </Typography.Paragraph>
            <div className="onboard-employee-drawer__actions">
              <Button onClick={onClose}>{t('employeeOnboarding.action.close')}</Button>
              <Button
                type="primary"
                data-testid="onboard-go-detail"
                onClick={() => {
                  onCreated?.(created.employeeId);
                  onClose();
                }}
              >
                {t('employeeOnboarding.action.goDetail')}
              </Button>
            </div>
          </Space>
        )}
      </div>
    </Drawer>
  );
}
