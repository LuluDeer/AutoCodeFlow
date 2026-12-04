/**
 * 状态：未挂载（Console V5 收敛单一流程后无生产渲染路径）。
 * 生产 0 import、测试 0 引用；内容被 inspector/InspectorFacts 的 plan 摘要取代。
 * 保留原因与清理清单见 docs/design/workbench-contract.md「V5 收敛后的现状」；
 * 删除须连带退役上述测试与 50 个孤儿词条，勿单独删本文件。
 * 工作台方案卡 / 检查结果 / 确认按钮。文案与回调逐字保留，仅替换原生 p 与裸 px。
 */
import { Alert, Button, Card, Tag, Typography, theme } from 'antd';
import { useTranslation } from 'react-i18next';
import type { PreviewPlanResult } from '../../api/workbench';

type Translate = import('i18next').TFunction;

function checkLabel(t: Translate, status: string): string {
  switch (status) {
    case 'ok':
      return t('workbench.check.ok');
    case 'warn':
      return t('workbench.check.warn');
    case 'fail':
      return t('workbench.check.fail');
    default:
      return status;
  }
}
const CHECK_COLOR = { ok: 'green', warn: 'orange', fail: 'red' } as const;

export interface WorkbenchPlanSectionProps {
  result: PreviewPlanResult;
  canConfirm: boolean;
  committing: boolean;
  commitError: string | null;
  onConfirm: () => void;
}

export default function WorkbenchPlanSection({
  result, canConfirm, committing, commitError, onConfirm,
}: WorkbenchPlanSectionProps) {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  return (
    <Card title={t('workbench.preview.title')} style={{ marginBottom: token.padding }}>
      <Typography.Title level={4}>{result.card.title}</Typography.Title>
      <Typography.Paragraph>
        {t('workbench.card.trigger', { text: result.card.triggerText })}
      </Typography.Paragraph>
      <div style={{ marginBottom: token.paddingSM }}>
        {t('workbench.card.hints')}
        {result.card.capabilityHints.map((hint, i) => (
          <Tag key={`${hint}-${i}`} color="blue">{hint}</Tag>
        ))}
      </div>
      <Typography.Paragraph>
        {t('workbench.card.acceptance', { text: result.card.acceptanceText })}
      </Typography.Paragraph>
      <Typography.Paragraph>
        {t('workbench.card.budget', { max: result.card.budget.maxTurns })}
      </Typography.Paragraph>
      <div style={{ marginBottom: token.paddingSM }}>
        {t('workbench.card.checks')}
        {result.checks.map((check, i) => (
          <Tag key={`${check.field}-${i}`} color={CHECK_COLOR[check.status]}>
            {checkLabel(t, check.status)} · {check.field} · {check.message}
          </Tag>
        ))}
      </div>
      {!result.eligible ? (
        <Alert
          type="warning"
          showIcon
          title={t('workbench.notEligible')}
          style={{ marginBottom: token.paddingSM }}
        />
      ) : null}
      <Button
        type="primary"
        loading={committing}
        disabled={!canConfirm || committing}
        onClick={onConfirm}
      >
        {t('workbench.confirm.action')}
      </Button>
      {!canConfirm && result.eligible ? (
        <Typography.Text type="secondary" style={{ marginLeft: token.paddingSM }}>
          {t('workbench.hasFail')}
        </Typography.Text>
      ) : null}
      {commitError ? (
        <Alert type="error" showIcon title={commitError} style={{ marginTop: token.paddingSM }} />
      ) : null}
    </Card>
  );
}
