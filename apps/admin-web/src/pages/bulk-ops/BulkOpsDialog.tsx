/**
 * W4-10 批量操作共享弹窗：参数采集 → 预览（dryRun）→ 确认执行 → 结果摘要。
 *
 * 工具条与独立面板复用同一流程；归属 / 状态合法性由后端逐项校验，失败项在
 * 预览与结果视图中列出编号尾号与原因。
 */
import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  InputNumber,
  Modal,
  Select,
  Space,
  Tag,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';

import { employeesApi } from '../../api/employees';
import { showApiError } from '../../utils/error';
import {
  WORK_ITEM_STATUS_OPTIONS,
  type BulkRunResult,
  type BulkWorkItemParams,
} from './api';
import { BULK_RESOURCE_ACTIONS, type BulkResourceKey } from './actions';
import { useBulkOpsRunner } from './useBulkOpsRunner';

const { Text } = Typography;

type Phase = 'compose' | 'preview' | 'done';

export interface BulkOpsDialogProps {
  open: boolean;
  resource: BulkResourceKey;
  actionKey: string;
  ids: string[];
  onClose: () => void;
  onCompleted?: (result: BulkRunResult) => void;
}

/** 取编号后 6 位作为失败项摘要标识。 */
function itemTail(id: string): string {
  return id.slice(-6);
}

export default function BulkOpsDialog({
  open,
  resource,
  actionKey,
  ids,
  onClose,
  onCompleted,
}: BulkOpsDialogProps) {
  const { t } = useTranslation();
  const { running, preview, run } = useBulkOpsRunner();

  const meta = useMemo(
    () => BULK_RESOURCE_ACTIONS[resource].find((a) => a.key === actionKey),
    [resource, actionKey],
  );

  const [params, setParams] = useState<BulkWorkItemParams>({});
  const [phase, setPhase] = useState<Phase>('compose');
  const [previewResult, setPreviewResult] = useState<BulkRunResult | null>(null);
  const [runResult, setRunResult] = useState<BulkRunResult | null>(null);
  const [employees, setEmployees] = useState<Array<{ id: string; name: string }>>([]);

  // 弹窗打开 / 切换动作时复位流程与参数
  useEffect(() => {
    if (!open) return;
    setParams({});
    setPhase('compose');
    setPreviewResult(null);
    setRunResult(null);
  }, [open, resource, actionKey]);

  // 改派动作需要员工候选
  useEffect(() => {
    if (!open || meta?.needsParams !== 'employeeId') return;
    let cancelled = false;
    employeesApi
      .list()
      .then((page) => {
        if (cancelled) return;
        setEmployees(
          page.items.map((emp) => ({
            id: String(emp.id),
            name: String(emp.name ?? emp.id),
          })),
        );
      })
      .catch((err) => showApiError(err));
    return () => {
      cancelled = true;
    };
  }, [open, meta?.needsParams]);

  const paramsReady = useMemo(() => {
    if (meta?.needsParams === 'status') return Boolean(params.status);
    if (meta?.needsParams === 'priority') return params.priority !== undefined;
    if (meta?.needsParams === 'employeeId') return Boolean(params.employeeId);
    return true;
  }, [meta, params]);

  const runRequest = { resource, action: actionKey, ids, params };

  const handlePreview = async () => {
    try {
      const result = await preview(runRequest);
      setPreviewResult(result);
      setPhase('preview');
    } catch (err) {
      showApiError(err);
    }
  };

  const handleConfirm = async () => {
    try {
      const result = await run(runRequest);
      setRunResult(result);
      setPhase('done');
      onCompleted?.(result);
    } catch (err) {
      showApiError(err);
    }
  };

  const renderFailedItems = (result: BulkRunResult) => (
    <Space orientation="vertical" size={4} style={{ width: '100%' }}>
      {result.results
        .filter((r) => !r.ok)
        .map((item) => (
          <Space key={item.id} orientation="vertical" size={0}>
            <Tag>{t('bulkOps.itemTail', { tail: itemTail(item.id) })}</Tag>
            <Text type="secondary">{item.message ?? item.errorCode}</Text>
          </Space>
        ))}
    </Space>
  );

  const footer = () => {
    if (phase === 'compose') {
      return (
        <Space>
          <Button onClick={onClose}>{t('bulkOps.cancel')}</Button>
          <Button type="primary" loading={running} disabled={!paramsReady} onClick={handlePreview}>
            {t('bulkOps.preview')}
          </Button>
        </Space>
      );
    }
    if (phase === 'preview') {
      return (
        <Space>
          <Button onClick={() => setPhase('compose')}>{t('bulkOps.backToEdit')}</Button>
          <Button type="primary" loading={running} onClick={handleConfirm}>
            {t('bulkOps.confirmRun')}
          </Button>
        </Space>
      );
    }
    return <Button type="primary" onClick={onClose}>{t('bulkOps.confirmRun')}</Button>;
  };

  return (
    <Modal
      open={open}
      title={phase === 'done' ? t('bulkOps.runTitle') : t('bulkOps.previewTitle')}
      onCancel={onClose}
      footer={footer()}
      width={520}
    >
      {phase === 'compose' && meta?.needsParams === 'status' && (
        <Select
          style={{ width: '100%' }}
          placeholder={t('bulkOps.param.status')}
          value={params.status}
          onChange={(value) => setParams((p) => ({ ...p, status: value }))}
          options={WORK_ITEM_STATUS_OPTIONS.map((s) => ({ label: s, value: s }))}
        />
      )}
      {phase === 'compose' && meta?.needsParams === 'priority' && (
        <InputNumber
          style={{ width: '100%' }}
          placeholder={t('bulkOps.param.priority')}
          value={params.priority}
          onChange={(value) =>
            setParams((p) => ({ ...p, priority: typeof value === 'number' ? value : undefined }))
          }
        />
      )}
      {phase === 'compose' && meta?.needsParams === 'employeeId' && (
        <Select
          style={{ width: '100%' }}
          placeholder={t('bulkOps.param.employeeIdPlaceholder')}
          value={params.employeeId}
          onChange={(value) => setParams((p) => ({ ...p, employeeId: value }))}
          options={employees.map((emp) => ({ label: emp.name, value: emp.id }))}
        />
      )}

      {phase === 'preview' && previewResult && (
        <Space orientation="vertical" style={{ width: '100%' }}>
          <Alert
            type={previewResult.failed > 0 ? 'warning' : 'success'}
            showIcon
            title={t('bulkOps.previewSummary', {
              succeeded: previewResult.succeeded,
              failed: previewResult.failed,
            })}
          />
          {previewResult.failed > 0 && renderFailedItems(previewResult)}
        </Space>
      )}

      {phase === 'done' && runResult && (
        <Space orientation="vertical" style={{ width: '100%' }}>
          <Alert
            type={runResult.failed > 0 ? 'warning' : 'success'}
            showIcon
            title={t('bulkOps.runSummary', {
              succeeded: runResult.succeeded,
              failed: runResult.failed,
            })}
          />
          {runResult.failed > 0 && renderFailedItems(runResult)}
        </Space>
      )}
    </Modal>
  );
}
