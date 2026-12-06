import { useState } from 'react';
import { Card, Table, Tag, Button, Space, Typography, Row, Col, Statistic, Modal, Alert, Checkbox } from 'antd';
import { message } from '../utils/toast';
import { useTranslation } from 'react-i18next';
import '../i18n';
import { useIsMobile } from '../hooks/useIsMobile';
import { TaskExecution } from '../api/tasks';
// F-35（DEEP_REVIEW 0ef3bbe）：时长格式统一走 utils/timeFormat（含小时档），
// 删除本文件内与 ExecutorDetailPage 逐字节重复的内联实现。
import { formatDurationShort, formatDateTime } from '../utils/timeFormat';
// python_task_multiversion（P2-3）：failureReason 行与 Dashboard 共用标签映射，
// 不再走通用格式化器露出 interpreter_unavailable 这类裸枚举。
import { failureReasonLabel } from '../utils/failure-reason-label';
// triggerLabel：触发方式复用 utils/trigger-label 的唯一事实源（不再露出 manual 等裸 token）。
import { triggerLabel } from '../utils/trigger-label';
// ENUM-CONTRACT：状态色只认 utils/status-color 的唯一事实源（含后端
// ExecutionStatus.WAITING），不再在本组件复刻 ternary —— 后端加值不会再漏改这里。
import { EXECUTION_TAG_COLOR } from '../utils/status-color';

const { Text } = Typography;

/**
 * ENUM-LABELS：执行状态 → `execs.status.*` 本地化文案。
 *
 * i18n 守卫只认**字面量键**，`t('execs.status.' + val)` 这种动态键会被拦（并引入
 * 裸 key 风险），故把后端 ExecutionStatus 全集（pending/running/waiting/success/
 * failed/timeout/killed/cancelled）逐一写成静态键，与 ExecutionsPage 的 STATUS_MAP
 * 同口径。未知值由调用方回退原 token，语义与 failureReasonLabel 的兜底一致。
 */
const EXEC_STATUS_LABELS = (t: (key: string) => string): Record<string, string> => ({
  pending: t('execs.status.pending'),
  running: t('execs.status.running'),
  waiting: t('execs.status.waiting'),
  success: t('execs.status.success'),
  failed: t('execs.status.failed'),
  timeout: t('execs.status.timeout'),
  killed: t('execs.status.killed'),
  cancelled: t('execs.status.cancelled'),
});

/**
 * ENUM-LABELS / ENUM-COLOR：对比表单元格与顶部汇总卡共用同一状态渲染口径——
 * 文案取 `execs.status.*`（调用方预建静态键，i18n 守卫不会失明），颜色取
 * `EXECUTION_TAG_COLOR`（与重试链/项目页同事实源）；未知值回退原 token / 中性色。
 * 汇总卡不再写 `success ? 绿 : failed ? 红 : 主色` 的 ternary，避免后端加值时漂移。
 */
function statusTag(status: unknown, labels: Record<string, string>): React.ReactNode {
  const key = String(status ?? '—');
  return <Tag color={EXECUTION_TAG_COLOR[key] ?? 'default'}>{labels[key] ?? key}</Tag>;
}

/**
 * MOBILE-CARD-01：移动卡片复用桌面列 render 的窄类型。
 * 卡片只读列定义里的 render / title，格式化逻辑仍只有桌面列一处，杜绝复制。
 */
type MobileCol = {
  title: React.ReactNode;
  dataIndex: keyof TaskExecution;
  key: string;
  render?: (value: unknown, record: TaskExecution) => React.ReactNode;
};

const HIGHLIGHT_KEYS = new Set(['params', 'exitCode', 'duration', 'failureReason']);

function formatCompareValue(key: string, val: unknown): string {
  if (key === 'startTime' || key === 'endTime') {
    return val ? formatDateTime(String(val)) : '—';
  }
  if (key === 'duration' && typeof val === 'number') {
    return formatDurationShort(val);
  }
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'object') return JSON.stringify(val, null, 2);
  return String(val);
}

function compareKeyOf(val: unknown): string {
  if (val === null || val === undefined || val === '') return '';
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

interface ExecutionCompareProps {
  executions: TaskExecution[];
}

export const COMPARE_MAX = 5;

interface ExecutionCompareModalProps {
  open: boolean;
  onClose: () => void;
  /** 全量候选执行（modal 内按 compareIds 过滤取数） */
  executions: TaskExecution[];
  compareIds: string[];
}

/**
 * FEAT-03: 从孤儿组件 ExecutionCompare 拆出的纯对比视图——由调用方
 * （如 ExecutionsPage 的表格多选）提供入口与本页数据，modal 只负责渲染。
 * 独立自带的旧入口（default export）保留兼容。
 */
export function ExecutionCompareModal({ open, onClose, executions, compareIds }: ExecutionCompareModalProps) {
  const { t } = useTranslation();
  const statusLabels = EXEC_STATUS_LABELS(t);
  // MOBILE-CARD-01：≤768px 做结构级降级——对比表改紧凑卡片列表，桌面 Table 原样。
  const isMobile = useIsMobile();
  // 畸形数据防御：后端 items 偶发含 null 元素（异常形状）时，直接读 e.id 会抛错
  // ⇒ 整页白屏。先滤掉空元素，再沿用 R190「缺失执行不渲染列」的既有口径。
  const safeExecutions = executions.filter((e): e is TaskExecution => e != null);
  const selectedExecutions = safeExecutions.filter(e => compareIds.includes(e.id));
  if (selectedExecutions.length === 0) return null;

  /**
   * R190（P3-6）：**只为「真的有数据」的执行渲染列**。
   *
   * ## 病（R188 复核纠正了 R169 的机制描述）
   * 列是按 `compareIds` 展开的，而 `exec` 要从 `selectedExecutions` 里找。`compareIds` 是页面
   * 透传的**活的选中集**（antd 受控 `selectedRowKeys`，**不会**因数据变化被 prune），
   * 而 `executions` 会**刷新**。两者一旦不同步（选中后列表刷新把某条顶掉、或换了筛选条件），
   * `exec?.xxx` 全 `undefined` ⇒ **整整一列全是 `-`**。
   * ⚠️ 这比「缺一列」更糟：`-` 在本表里通常读作「**这条执行该项没有值**」，
   * 而真相是「**我们没取到这条执行**」—— **同一个符号两个相反语义**。
   *
   * ## 修法：**按有数据的集合渲染列**，并对缺失的**显式告知**
   * ① 不为缺失的执行渲染列（**杜绝全 `-` 列**）；
   * ② 但**也不静默丢弃** —— 少了几条要明说（否则用户以为「你只对比了 3 条」而其实选了 5 条，
   *    这又是另一种假事实）。
   */
  const availableIds = compareIds.filter(id => safeExecutions.some(e => e.id === id));
  const missingCount = compareIds.length - availableIds.length;

  const cols = [
    { title: t('execCompare.col.metric'), dataIndex: 'metric', key: 'metric', width: 140 },
    ...availableIds.map(id => {
      const exec = selectedExecutions.find(e => e.id === id);
      return {
        title: <Text copyable={{ text: id }} ellipsis style={{ maxWidth: '100%' }}>{exec?.startTime ? formatDateTime(exec.startTime) : id.slice(0, 8)}</Text>,
        key: id,
        // UI 打磨：定宽 + 外层 scroll.x——此前 5 列对比时每列仅 ~160px，
        // 全量时间表头互相顶挤
        width: 200,
        render: (_: unknown, record: { metric: string; key: string }) => {
          const val = exec?.[record.key as keyof TaskExecution];
          // 状态：文案与颜色都走 statusTag（汇总卡同源），不再各写一份。
          if (record.key === 'status') return statusTag(val, statusLabels);
          // P2-3：失败分类显示本地化标签（未知值在 failureReasonLabel 内回退原 token），
          // triggerType 复用 triggerLabel（manual → 手动），差异高亮仍按原始值集合计算。
          let display: string;
          if (record.key === 'triggerType') {
            display = triggerLabel(typeof val === 'string' ? val : null, t) || '—';
          } else if (record.key === 'failureReason') {
            display = failureReasonLabel(typeof val === 'string' ? val : null, t) || '—';
          } else {
            display = formatCompareValue(record.key, val);
          }
          const shouldHighlight =
            HIGHLIGHT_KEYS.has(record.key) &&
            new Set(
              selectedExecutions.map(item => compareKeyOf(item[record.key as keyof TaskExecution])),
            ).size > 1;
          return (
            <Text mark={shouldHighlight} style={{ whiteSpace: 'pre-wrap' }}>
              {display}
            </Text>
          );
        },
      };
    }),
  ];

  const rows = [
    { metric: t('execCompare.metric.status'), key: 'status' },
    { metric: t('execCompare.metric.triggerType'), key: 'triggerType' },
    { metric: t('execCompare.metric.taskVersion'), key: 'taskVersion' },
    { metric: t('execCompare.metric.retryCount'), key: 'retryCount' },
    { metric: t('execCompare.metric.startTime'), key: 'startTime' },
    { metric: t('execCompare.metric.endTime'), key: 'endTime' },
    { metric: t('execCompare.metric.duration'), key: 'duration' },
    { metric: t('execCompare.metric.params'), key: 'params' },
    { metric: t('execCompare.metric.exitCode'), key: 'exitCode' },
    { metric: t('execCompare.metric.failureReason'), key: 'failureReason' },
    { metric: t('execCompare.metric.errorMessage'), key: 'errorMessage' },
  ];

  // MOBILE-CARD-01：移动卡片的每一格直接调用 cols 中对应执行列的 render——
  // 状态 Tag、失败分类标签、时长格式化、差异高亮全部同源，不复制格式化逻辑。
  const cellOf = (id: string, key: string): React.ReactNode => {
    const col = cols.find(c => c.key === id) as { render?: (v: unknown, r: { metric: string; key: string }) => React.ReactNode } | undefined;
    return col?.render?.(undefined, { metric: '', key }) ?? '—';
  };

  return (
    <Modal
      title={t('execCompare.title')}
      open={open}
      onCancel={onClose}
      footer={null}
      width={Math.min(240 + availableIds.length * 260, 1100)}
    >
      {/* R190（P3-6）：**缺失的选中项要显式告知**，不能静默丢弃——
          否则用户以为「只对比了 3 条」，而其实她选了 5 条（又是另一种假事实）。 */}
      {missingCount > 0 ? (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          title={t('execCompare.missingData', { missing: missingCount, total: compareIds.length })}
        />
      ) : null}
      <Row gutter={[12, 12]} style={{ marginBottom: 16 }} wrap>
        {selectedExecutions.map((exec, idx) => (
          // UI 打磨：24/5 等非整数 span 会生成非法 ant-col-4.8 类导致卡片宽度
          // 失控，改用 flex 等分
          <Col flex="1 1 0" style={{ minWidth: 150, maxWidth: 260 }} key={exec.id}>
            <Card size="small" title={t('execCompare.execTitle', { idx: idx + 1 })}>
              <Statistic
                title={t('execCompare.stat.status')}
                value={exec.status}
                // antd 会把 value 直接 String() 化（React 节点 ⇒ [object Object]），
                // 故走 formatter 渲染 Tag：文案/颜色与对比表同源于 statusTag。
                formatter={(value) => statusTag(value, statusLabels)}
                styles={{ content: { fontSize: 16 } }}
              />
              <Statistic title={t('execCompare.stat.duration')} value={exec.duration ?? 0} suffix="ms" />
            </Card>
          </Col>
        ))}
      </Row>
      {isMobile ? (
        /* MOBILE-CARD-01：390px 下对比表 scroll.x = 140 + n*200 必然横向溢出
           （n≥2 即 ≥540），改紧凑卡片列表；每格仍走上面 cols 的 render。 */
        <div data-testid="execution-compare-mobile" className="acf-compare-mobile-list">
          {availableIds.map(id => (
            <Card
              key={id}
              size="small"
              title={cols.find(c => c.key === id)?.title}
              style={{ marginBottom: 12 }}
            >
              {rows.map(row => (
                <div
                  key={row.key}
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, padding: '4px 0' }}
                >
                  <Text type="secondary" style={{ flex: '0 0 auto' }}>{row.metric}</Text>
                  <span style={{ minWidth: 0, textAlign: 'right', whiteSpace: 'pre-wrap' }}>
                    {cellOf(id, row.key)}
                  </span>
                </div>
              ))}
            </Card>
          ))}
        </div>
      ) : (
        <Table
          columns={cols}
          dataSource={rows}
          rowKey="metric"
          pagination={false}
          size="small"
          // UI 打磨：列宽合计超过 Modal 可用宽时横向滚动，不再挤压表头
          scroll={{ x: 140 + availableIds.length * 200 }}
        />
      )}
    </Modal>
  );
}

export default function ExecutionCompare({ executions }: ExecutionCompareProps) {
  const { t } = useTranslation();
  const statusLabels = EXEC_STATUS_LABELS(t);
  // MOBILE-CARD-01：默认导出入口同样在 ≤768px 降级（虽为兼容保留的孤儿入口）。
  const isMobile = useIsMobile();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareIds, setCompareIds] = useState<string[]>([]);

  const columns = [
    { title: t('execCompare.table.id'), dataIndex: 'id', key: 'id', width: 280, render: (v: string) => <Text copyable={{ text: v }}>{v.slice(0, 8)}...</Text> },
    { title: t('execCompare.table.status'), dataIndex: 'status', key: 'status', render: (v: string) => statusTag(v, statusLabels) },
    { title: t('execCompare.table.triggerType'), dataIndex: 'triggerType', key: 'triggerType', render: (v: string) => triggerLabel(v, t) || '—' },
    { title: t('execCompare.table.startTime'), dataIndex: 'startTime', key: 'startTime', render: (v: string) => v ? formatDateTime(v) : '—' },
    { title: t('execCompare.table.duration'), dataIndex: 'duration', key: 'duration', render: (v: number) => v ?? '—' },
  ];

  const rowSelection = {
    selectedRowKeys: selectedIds,
    onChange: (keys: React.Key[]) => setSelectedIds(keys as string[]),
  };

  const handleCompare = () => {
    if (selectedIds.length < 2) {
      message.warning(t('execCompare.minSelect'));
      return;
    }
    if (selectedIds.length > COMPARE_MAX) {
      message.warning(t('execCompare.maxCompare', { max: COMPARE_MAX }));
      return;
    }
    setCompareIds(selectedIds);
    setCompareOpen(true);
  };

  return (
    <>
      <Space style={{ marginBottom: 16 }}>
        <Button onClick={() => setSelectedIds([])}>{t('execCompare.clearSelection')}</Button>
        <Button type="primary" disabled={selectedIds.length < 2} onClick={handleCompare}>
          {t('execCompare.compare')} {selectedIds.length > 0 ? `(${selectedIds.length})` : ''}
        </Button>
      </Space>

      {isMobile ? (
        /* MOBILE-CARD-01：兼容入口的移动卡片——勾选沿用桌面 rowSelection 的同一份
           selectedIds；每格复用 columns 的 render，不复制格式化。 */
        <div data-testid="execution-compare-mobile-picker" className="acf-compare-mobile-list">
          {(executions as TaskExecution[]).map(row => (
            <Card
              key={row.id}
              size="small"
              title={
                <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Checkbox
                    checked={selectedIds.includes(row.id)}
                    onChange={(e) => setSelectedIds(ids => e.target.checked
                      ? [...ids, row.id]
                      : ids.filter(x => x !== row.id))}
                  />
                  {(columns as MobileCol[])[0].render?.(row.id, row)}
                </span>
              }
              style={{ marginBottom: 12 }}
            >
              {(columns as MobileCol[]).slice(1).map(col => (
                <div key={col.key} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '4px 0' }}>
                  <Text type="secondary">{col.title}</Text>
                  <span>{col.render ? col.render(row[col.dataIndex], row) : String(row[col.dataIndex] ?? '')}</span>
                </div>
              ))}
            </Card>
          ))}
        </div>
      ) : (
        <Table
          rowKey="id"
          columns={columns}
          dataSource={executions}
          rowSelection={rowSelection}
          pagination={{ pageSize: 10 }}
        />
      )}

      <ExecutionCompareModal
        open={compareOpen}
        onClose={() => setCompareOpen(false)}
        executions={executions}
        compareIds={compareIds}
      />
    </>
  );
}
