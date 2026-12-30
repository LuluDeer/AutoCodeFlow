import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Input, Modal, Typography } from 'antd';
import { changeLedgerApi, type ChangeLedgerDriftParams, type LedgerEntry } from './api';
import { resolveRollbackTarget } from './rollbackTarget';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';

interface RollbackModalProps {
  open: boolean;
  entry: LedgerEntry | null;
  onClose: () => void;
  onSubmitted: () => void;
  /** 冲突后显式重载最新数据的回调；未传时复用生产调用方的列表刷新 onSubmitted。 */
  onReloadLatest?: () => void;
}

interface DriftErrorBody {
  errorCode?: unknown;
  params?: unknown;
}

/**
 * 读取 409 错误体：共享 api/client.ts 的响应错误拦截器 reject 的是
 * `err.response?.data || err`（即顶层 `{code,errorCode,params}`），同时保留
 * 原始 axios error 的 `err.response.data` 兜底，兼容直接调用 axios 的场景。
 */
function readErrorBody(err: unknown): DriftErrorBody | null {
  const direct = err as DriftErrorBody | null;
  if (direct && typeof direct === 'object' && ('errorCode' in direct || 'params' in direct)) {
    return direct;
  }
  const nested = (err as { response?: { data?: DriftErrorBody } })?.response?.data;
  return nested && typeof nested === 'object' ? nested : null;
}

/** 从错误响应读取 409 漂移参数；结构异常时回退 null（不臆造版本）。 */
function readDriftParams(err: unknown): ChangeLedgerDriftParams | null {
  const params = readErrorBody(err)?.params;
  if (!params || typeof params !== 'object') return null;
  const raw = params as Record<string, unknown>;
  const num = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null;
  const str = (v: unknown): string | null =>
    typeof v === 'string' && v.trim() ? v : null;
  return {
    ledgerId: str(raw.ledgerId) ?? undefined,
    assetId: str(raw.assetId) ?? undefined,
    currentAssetVersion: num(raw.currentAssetVersion),
    targetAssetVersion: num(raw.targetAssetVersion),
    currentLedgerVersion: num(raw.currentLedgerVersion),
    currentUpdatedAt: str(raw.currentUpdatedAt),
    currentRolledBackAt: str(raw.currentRolledBackAt),
  };
}

function hasDriftVersion(drift: ChangeLedgerDriftParams | null): boolean {
  return Boolean(
    drift &&
      (typeof drift.currentAssetVersion === 'number' ||
        typeof drift.targetAssetVersion === 'number' ||
        typeof drift.currentLedgerVersion === 'number')
  );
}

function formatVersion(value: number | null | undefined, unknown: string): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? `v${value}`
    : unknown;
}

function formatTime(value: string | null | undefined, unknown: string): string {
  return typeof value === 'string' && value.trim() ? value : unknown;
}

/**
 * 回滚确认弹窗：填写原因、展示漂移风险。
 * 后端返回 409 状态漂移冲突时，弹窗内给出二次确认入口，重试携带
 * `allowDiverged: true`。
 */
export default function RollbackModal({
  open,
  entry,
  onClose,
  onSubmitted,
  onReloadLatest,
}: RollbackModalProps) {
  const { t } = useTranslation();
  const unknownText = t('changeLedger.modal.divergedUnknown');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [drift, setDrift] = useState<ChangeLedgerDriftParams | null>(null);
  const diverged = drift !== null;
  // 单飞锁：同一弹窗一次只允许一个在途回滚（连点/程序化重复触发只发一次请求）。
  const inFlightRef = useRef(false);
  const target = resolveRollbackTarget(entry);

  const handleClose = () => {
    if (submitting) return;
    setReason('');
    setDrift(null);
    onClose();
  };

  /** 仅在用户显式点击「重载最新」后触发；绝不自动重载，也不提交回滚。 */
  const handleReloadLatest = () => {
    if (submitting || !diverged || !entry) return;
    (onReloadLatest ?? onSubmitted)();
    handleClose();
  };

  const handleSubmit = async () => {
    if (!entry || inFlightRef.current) return;
    inFlightRef.current = true;
    setSubmitting(true);
    try {
      await changeLedgerApi.rollback(entry.id, {
        reason: reason.trim() || undefined,
        allowDiverged: diverged,
      });
      message.success(t('changeLedger.rollback.success'));
      onSubmitted();
      handleClose();
    } catch (err) {
      const errorCode = readErrorBody(err)?.errorCode;
      if (errorCode === 'CHANGE_LEDGER_STATE_DIVERGED') {
        // 没有 params 的旧后端 / 直接调用方仍进入冲突态，走既有兜底文案。
        setDrift(readDriftParams(err) ?? {});
      } else {
        showApiError(err);
      }
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={t('changeLedger.modal.title')}
      open={open}
      onCancel={handleClose}
      onOk={handleSubmit}
      okText={
        diverged
          ? t('changeLedger.modal.divergedConfirm')
          : t('changeLedger.modal.submit')
      }
      cancelText={t('changeLedger.modal.cancel')}
      confirmLoading={submitting}
      okButtonProps={{ danger: true }}
      destroyOnHidden
    >
      <Typography.Paragraph type="secondary">
        {t('changeLedger.modal.risk')}
      </Typography.Paragraph>
      {target && (
        <Typography.Paragraph
          strong
          data-testid="change-ledger-rollback-target"
          style={{ marginBottom: 12 }}
        >
          {target.kind === 'asset-version'
            ? t('changeLedger.modal.targetAssetVersion', { version: target.version })
            : t('changeLedger.modal.targetLedgerVersion', { version: target.version })}
        </Typography.Paragraph>
      )}
      {diverged && (
        <Alert
          type="warning"
          showIcon
          role="alert"
          style={{ marginBottom: 12 }}
          title={t('changeLedger.modal.diverged')}
          description={
            hasDriftVersion(drift)
              ? t('changeLedger.modal.divergedDetail', {
                  currentVersion: formatVersion(drift?.currentAssetVersion, unknownText),
                  targetVersion: formatVersion(drift?.targetAssetVersion, unknownText),
                  ledgerVersion: formatVersion(drift?.currentLedgerVersion, unknownText),
                  updatedAt: formatTime(drift?.currentUpdatedAt, unknownText),
                  rolledBackAt: formatTime(drift?.currentRolledBackAt, unknownText),
                })
              : t('changeLedger.modal.divergedSummary', {
                  id: entry?.id ?? '',
                  assetId: entry?.assetId ?? '',
                })
          }
          action={(
            <Button
              size="small"
              data-testid="change-ledger-reload-latest"
              onClick={handleReloadLatest}
            >
              {t('changeLedger.modal.reloadLatest')}
            </Button>
          )}
        />
      )}
      <Input.TextArea
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder={t('changeLedger.modal.reason')}
        rows={3}
        maxLength={500}
        showCount
      />
    </Modal>
  );
}
