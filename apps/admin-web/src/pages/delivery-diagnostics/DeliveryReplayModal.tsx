// ALLOW: Wave 44–58 功能与测试集中本文件（DeliveryReplayModal@L67 函数体 467 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Controlled Batch Replay & Dry-Run Preview Modal for selected
 * event-subscription dead-letter delivery UUIDs (max 50 per batch).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ColumnsType } from 'antd/es/table';
import {
  Alert,
  Button,
  Input,
  Modal,
  Segmented,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  CheckCircleOutlined,
  ExperimentOutlined,
  PlayCircleOutlined,
  WarningOutlined,
} from '@ant-design/icons';

import {
  MAX_REPLAY_BATCH_SIZE,
  replayDeliveryFailures,
} from '../../api/deliveryDiagnostics';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import {
  replayItemStatusMeta,
  replayWarningLabel,
  shortId,
} from './deliveryDiagnosticsMeta';
import type {
  BiFn,
  DeliveryDiagnosticsReplayItem,
  DeliveryDiagnosticsReplayResponse,
} from './types';

const { Text } = Typography;

export type ReplayModalMode = 'dry_run' | 'live';

export interface DeliveryReplayModalProps {
  open: boolean;
  initialMode: ReplayModalMode;
  deliveryIds: string[];
  /** Optional preview map for quick target label display before calling replay. */
  endpointById?: ReadonlyMap<string, string | null>;
  onClose: () => void;
  /** Called after a non-dry-run replay completes with >= 1 replayed item. */
  onReplayCompleted: (replayedIds: string[]) => void;
  bi: BiFn;
}

export default function DeliveryReplayModal({
  open,
  initialMode,
  deliveryIds,
  endpointById,
  onClose,
  onReplayCompleted,
  bi,
}: DeliveryReplayModalProps) {
  const [mode, setMode] = useState<ReplayModalMode>(initialMode);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [outcome, setOutcome] = useState<DeliveryDiagnosticsReplayResponse | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const boundedIds = useMemo(
    () => Array.from(new Set(deliveryIds)).slice(0, MAX_REPLAY_BATCH_SIZE),
    [deliveryIds],
  );

  const executeReplay = useCallback(
    async (targetMode: ReplayModalMode, targetIds: string[], targetReason: string) => {
      if (targetIds.length === 0) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setSubmitting(true);
      try {
        const res = await replayDeliveryFailures(
          {
            deliveryIds: targetIds,
            dryRun: targetMode === 'dry_run',
            ...(targetReason.trim() ? { reason: targetReason.trim() } : {}),
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setOutcome(res);

        if (targetMode === 'dry_run') {
          const eligible = res.results.filter((r) => r.status === 'would_replay').length;
          message.info(
            bi(
              `预检完成：${eligible} / ${res.requested} 条可重放（无副作用）`,
              `Dry-run complete: ${eligible} / ${res.requested} eligible (no side effects)`,
            ),
          );
        } else {
          const replayedIds = res.results
            .filter((r) => r.status === 'replayed')
            .map((r) => r.deliveryId);
          if (res.succeeded > 0 && res.failed === 0) {
            message.success(
              bi(
                `批量重放成功：${res.succeeded} 条已重新投递`,
                `Batch replay succeeded: ${res.succeeded} deliveries replayed`,
              ),
            );
          } else if (res.succeeded > 0) {
            message.warning(
              bi(
                `部分重放完成：成功 ${res.succeeded}，失败 ${res.failed}`,
                `Partial replay: ${res.succeeded} succeeded, ${res.failed} failed`,
              ),
            );
          } else {
            message.error(
              bi(
                `重放未成功：失败 ${res.failed}，跳过 ${res.skipped}，未找到 ${res.notFound}`,
                `Replay unsuccessful: ${res.failed} failed, ${res.skipped} skipped, ${res.notFound} not found`,
              ),
            );
          }
          if (replayedIds.length > 0) {
            onReplayCompleted(replayedIds);
          }
        }
      } catch (err: unknown) {
        if (!controller.signal.aborted) {
          showApiError(err);
        }
      } finally {
        if (!controller.signal.aborted) {
          setSubmitting(false);
        }
      }
    },
    [bi, onReplayCompleted],
  );

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      return;
    }
    setMode(initialMode);
    setOutcome(null);
    setReason('');
    // When opened specifically via "Dry-Run Replay", run the side-effect-free preview immediately.
    if (initialMode === 'dry_run' && boundedIds.length > 0) {
      void executeReplay('dry_run', boundedIds, '');
    }
    return () => {
      abortRef.current?.abort();
    };
  }, [open, initialMode, boundedIds, executeReplay]);

  const dryRunEligibleIds = useMemo(() => {
    if (!outcome || !outcome.dryRun) return [];
    return outcome.results
      .filter((item) => item.status === 'would_replay')
      .map((item) => item.deliveryId);
  }, [outcome]);

  const columns = useMemo<ColumnsType<DeliveryDiagnosticsReplayItem>>(
    () => [
      {
        title: bi('投递 ID', 'Delivery ID'),
        dataIndex: 'deliveryId',
        width: 150,
        render: (id: string) => (
          <Tooltip title={id}>
            <Text code className="dd-mono" style={{ fontSize: 11 }}>
              {shortId(id)}
            </Text>
          </Tooltip>
        ),
      },
      {
        title: bi('目标端点与事件', 'Endpoint & Event'),
        key: 'target',
        width: 260,
        render: (_: unknown, row) => (
          <div className="dd-endpoint-cell">
            <Tooltip title={row.endpoint ?? undefined}>
              <span className="dd-endpoint-url" style={{ maxWidth: 240 }}>
                {row.endpoint ?? bi('—（订阅已不存在）', '— (missing subscription)')}
              </span>
            </Tooltip>
            <Space size={6} wrap>
              {row.eventType ? (
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {row.eventType}
                </Text>
              ) : null}
              {row.subscriptionEnabled === false ? (
                <Tag color="warning" style={{ margin: 0, fontSize: 10 }}>
                  {bi('订阅已停用', 'Sub Disabled')}
                </Tag>
              ) : null}
            </Space>
          </div>
        ),
      },
      {
        title: bi('执行结果', 'Outcome'),
        dataIndex: 'status',
        width: 120,
        render: (status: DeliveryDiagnosticsReplayItem['status']) => {
          const meta = replayItemStatusMeta(status, bi);
          return <Tag color={meta.tagColor}>{meta.label}</Tag>;
        },
      },
      {
        title: bi('告警 / 错误说明', 'Warnings / Error'),
        key: 'notes',
        render: (_: unknown, row) => (
          <Space orientation="vertical" size={4} style={{ width: '100%' }}>
            {row.warnings.length > 0 ? (
              <Space wrap size={[4, 4]}>
                {row.warnings.map((w) => (
                  <Tag key={w} icon={<WarningOutlined />} color="warning" style={{ margin: 0 }}>
                    {replayWarningLabel(w, bi)}
                  </Tag>
                ))}
              </Space>
            ) : null}
            {row.error ? (
              <Text type="danger" style={{ fontSize: 12 }}>
                {row.error}
              </Text>
            ) : row.warnings.length === 0 ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                —
              </Text>
            ) : null}
          </Space>
        ),
      },
    ],
    [bi],
  );

  const wouldReplayCount = outcome?.dryRun
    ? outcome.results.filter((r) => r.status === 'would_replay').length
    : 0;

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width={860}
      destroyOnHidden
      maskClosable={!submitting}
      data-testid="delivery-replay-modal"
      title={
        <Space size={8}>
          {mode === 'dry_run' ? <ExperimentOutlined /> : <PlayCircleOutlined />}
          <span>
            {mode === 'dry_run'
              ? bi('预检重放（Dry-Run 预览）', 'Dry-Run Replay Preview')
              : bi('受控批量重放失败投递', 'Controlled Batch Delivery Replay')}
          </span>
          <Tag color="blue" style={{ margin: 0 }}>
            {bi(`已选 ${boundedIds.length} / ${MAX_REPLAY_BATCH_SIZE}`, `${boundedIds.length} / ${MAX_REPLAY_BATCH_SIZE} selected`)}
          </Tag>
        </Space>
      }
      footer={
        <Space wrap>
          <Button onClick={onClose} disabled={submitting}>
            {bi('关闭', 'Close')}
          </Button>
          {mode === 'dry_run' ? (
            <>
              <Button
                icon={<ExperimentOutlined />}
                loading={submitting}
                disabled={boundedIds.length === 0}
                onClick={() => void executeReplay('dry_run', boundedIds, reason)}
                data-testid="delivery-replay-run-dryrun-btn"
              >
                {bi('重新预检', 'Re-run Dry-Run')}
              </Button>
              {dryRunEligibleIds.length > 0 ? (
                <Button
                  type="primary"
                  icon={<PlayCircleOutlined />}
                  loading={submitting}
                  onClick={() => {
                    setMode('live');
                    void executeReplay('live', dryRunEligibleIds, reason);
                  }}
                  data-testid="delivery-replay-promote-live-btn"
                >
                  {bi(
                    `确认执行正式重放 (${dryRunEligibleIds.length})`,
                    `Execute Live Replay (${dryRunEligibleIds.length})`,
                  )}
                </Button>
              ) : null}
            </>
          ) : (
            <>
              <Button
                icon={<ExperimentOutlined />}
                loading={submitting}
                disabled={boundedIds.length === 0}
                onClick={() => {
                  setMode('dry_run');
                  void executeReplay('dry_run', boundedIds, reason);
                }}
                data-testid="delivery-replay-switch-dryrun-btn"
              >
                {bi('先做预检 (Dry-Run)', 'Dry-Run First')}
              </Button>
              <Button
                type="primary"
                icon={<PlayCircleOutlined />}
                loading={submitting}
                disabled={boundedIds.length === 0}
                onClick={() => void executeReplay('live', boundedIds, reason)}
                data-testid="delivery-replay-execute-live-btn"
              >
                {bi(
                  `确认批量重放 (${boundedIds.length})`,
                  `Replay Selected (${boundedIds.length})`,
                )}
              </Button>
            </>
          )}
        </Space>
      }
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <Segmented<ReplayModalMode>
            value={mode}
            disabled={submitting}
            onChange={(val) => setMode(val)}
            options={[
              {
                value: 'dry_run',
                label: (
                  <Space size={4}>
                    <ExperimentOutlined />
                    <span>{bi('预检重放 (Dry-Run)', 'Dry-Run Preview')}</span>
                  </Space>
                ),
              },
              {
                value: 'live',
                label: (
                  <Space size={4}>
                    <PlayCircleOutlined />
                    <span>{bi('正式批量重放', 'Live Replay')}</span>
                  </Space>
                ),
              },
            ]}
          />
          <Text type="secondary" style={{ fontSize: 12 }}>
            {bi(
              '后端自动复用 SSRF 校验与 HMAC 签名，并发受控且写入审计日志',
              'Enforces SSRF pinning, HMAC signing, bounded concurrency & audit logging',
            )}
          </Text>
        </div>

        {mode === 'dry_run' ? (
          <Alert
            type="info"
            showIcon
            title={bi(
              'Dry-Run 预检模式不会发起外部 HTTP 请求，也不会变更死信状态，仅验证目标订阅与脱敏载荷。',
              'Dry-run mode validates target subscriptions and scrubbed payloads without sending outbound HTTP requests or mutating dead letters.',
            )}
          />
        ) : (
          <Alert
            type="warning"
            showIcon
            title={bi(
              '正式重放将向目标订阅端点重新发送所选事件载荷；成功后对应死信记录会被清理。',
              'Live replay dispatches the selected events to their subscription endpoints and removes dead letters that succeed.',
            )}
          />
        )}

        <div>
          <Text strong style={{ display: 'block', marginBottom: 6 }}>
            {bi('操作原因（写入审计日志，可选，最多 256 字符）', 'Operator Reason (recorded in audit log, optional, max 256 chars)')}
          </Text>
          <Input.TextArea
            rows={2}
            maxLength={256}
            showCount
            disabled={submitting}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={bi(
              '例如：下游 Webhook 网关 502 故障恢复后补推死信事件',
              'e.g. Replay dead letters after downstream webhook gateway 502 recovery',
            )}
            data-testid="delivery-replay-reason-input"
          />
        </div>

        {!outcome && boundedIds.length > 0 ? (
          <div>
            <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
              {bi('待处理投递 UUID 列表：', 'Selected delivery UUIDs:')}
            </Text>
            <Space wrap size={[6, 6]}>
              {boundedIds.slice(0, 12).map((id) => {
                const ep = endpointById?.get(id);
                return (
                  <Tooltip key={id} title={ep ? `${id} → ${ep}` : id}>
                    <Tag className="dd-mono" style={{ margin: 0, fontSize: 11 }}>
                      {shortId(id)}
                    </Tag>
                  </Tooltip>
                );
              })}
              {boundedIds.length > 12 ? (
                <Tag color="default" style={{ margin: 0 }}>
                  {bi(`其余 ${boundedIds.length - 12} 条…`, `+${boundedIds.length - 12} more…`)}
                </Tag>
              ) : null}
            </Space>
          </div>
        ) : null}

        {/* Live Outcome Summary + Per-Item Table */}
        {outcome ? (
          <Space orientation="vertical" size="small" style={{ width: '100%' }}>
            <div className="dd-replay-stats" data-testid="delivery-replay-outcome-stats">
              <div className="dd-replay-stat">
                <span className="dd-replay-stat-label">{bi('请求条数', 'Requested')}</span>
                <span className="dd-replay-stat-val">{outcome.requested}</span>
              </div>
              {outcome.dryRun ? (
                <div className="dd-replay-stat">
                  <span className="dd-replay-stat-label">{bi('可重放', 'Would Replay')}</span>
                  <span className="dd-replay-stat-val dd-replay-stat-val--success">
                    {wouldReplayCount}
                  </span>
                </div>
              ) : (
                <div className="dd-replay-stat">
                  <span className="dd-replay-stat-label">{bi('重放成功', 'Succeeded')}</span>
                  <span className="dd-replay-stat-val dd-replay-stat-val--success">
                    {outcome.succeeded}
                  </span>
                </div>
              )}
              <div className="dd-replay-stat">
                <span className="dd-replay-stat-label">{bi('失败', 'Failed')}</span>
                <span
                  className={`dd-replay-stat-val ${
                    outcome.failed > 0 ? 'dd-replay-stat-val--danger' : ''
                  }`}
                >
                  {outcome.failed}
                </span>
              </div>
              <div className="dd-replay-stat">
                <span className="dd-replay-stat-label">{bi('跳过', 'Skipped')}</span>
                <span
                  className={`dd-replay-stat-val ${
                    outcome.skipped > 0 ? 'dd-replay-stat-val--warning' : ''
                  }`}
                >
                  {outcome.skipped}
                </span>
              </div>
              <div className="dd-replay-stat">
                <span className="dd-replay-stat-label">{bi('不存在', 'Not Found')}</span>
                <span className="dd-replay-stat-val">{outcome.notFound}</span>
              </div>
            </div>

            {!outcome.dryRun && outcome.succeeded > 0 && outcome.failed === 0 ? (
              <Alert
                type="success"
                showIcon
                icon={<CheckCircleOutlined />}
                title={bi(
                  `全部 ${outcome.succeeded} 条死信已成功重放并从积压队列中移除。`,
                  `All ${outcome.succeeded} dead-letter deliveries were replayed and cleared.`,
                )}
              />
            ) : null}

            <Table<DeliveryDiagnosticsReplayItem>
              rowKey="deliveryId"
              size="small"
              loading={submitting}
              dataSource={outcome.results}
              columns={columns}
              pagination={outcome.results.length > 10 ? { pageSize: 10, size: 'small' } : false}
              scroll={{ x: 680 }}
              expandable={{
                rowExpandable: (record) => Boolean(record.payloadPreview),
                expandedRowRender: (record) => (
                  <pre className="dd-payload-pre" style={{ maxHeight: 220 }}>
                    {JSON.stringify(record.payloadPreview, null, 2)}
                  </pre>
                ),
              }}
            />
          </Space>
        ) : null}
      </Space>
    </Modal>
  );
}
