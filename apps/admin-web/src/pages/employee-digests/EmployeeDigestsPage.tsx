/**
 * R40-W2：员工周期汇总（日报 / 周报）页面（/employee-digests）。
 *
 * 功能：
 * · 周期汇总 Tab：员工 / 周期类型筛选、分页列表、手动立即生成（Modal）、
 *   详情 Drawer（指标条 + Markdown 正文 + 复制 / 下载 .md）；
 * · 订阅计划 Tab：订阅列表、新建 / 编辑弹窗（推送时间 TimePicker、周报周几、
 *   通知开关、启停开关）、删除确认。
 *
 * 契约口径：
 * - 列表为服务端 SQL 分页；越权读 / 写由后端收口为 404/403，页面统一 showApiError；
 * - 日报推送上一自然日、周报推送上一完整周（周一 ~ 周日），口径在页面文案标明；
 * - 所有可见文案走 i18n（unit `employeeDigests`）。
 *
 * 体量拆分：
 * - 汇总 / 订阅 Tab 面板见 `DigestListPanel.tsx` / `SubscriptionListPanel.tsx`；
 * - 页面级状态与编排见 `useEmployeeDigestsPage.ts`；
 * - 本文件只保留 JSX 组装、生成 / 订阅弹窗与详情抽屉。
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Descriptions,
  Drawer,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Switch,
  Tabs,
  Tooltip,
  Typography,
} from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import {
  CopyOutlined,
  DownloadOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import type {
  AccessibleEmployee,
  Digest,
  DigestPeriodType,
  Subscription,
} from './types';
import {
  formatSuccessRate,
  periodTypeLabel,
  sourceLabel,
  weekdayLabel,
} from './labels';
import { DigestListPanel } from './DigestListPanel';
import { SubscriptionListPanel } from './SubscriptionListPanel';
import {
  useEmployeeDigestsPage,
  type DigestFormValues,
  type SubFormValues,
} from './useEmployeeDigestsPage';
import PageHeader from '../../components/PageHeader';
import { PageCanvas } from '../../components/ui/page-kit';

const { Text, Paragraph } = Typography;

export function EmployeeDigestsPage() {
  const { t } = useTranslation();
  const vm = useEmployeeDigestsPage();

  return (
    <PageCanvas>
      <PageHeader
        title={t('employeeDigests.title')}
        description={t('employeeDigests.subtitle')}
        extra={
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => vm.onOpenSubModal(null)}
          >
            {t('employeeDigests.action.newSubscription')}
          </Button>
        }
      />

      <Tabs
        activeKey={vm.activeTab}
        onChange={vm.onActiveTabChange}
        items={[
          {
            key: 'digests',
            label: t('employeeDigests.tab.digests'),
            children: (
              <DigestListPanel
                employees={vm.employees}
                list={vm.list}
                employeeFilter={vm.employeeFilter}
                periodFilter={vm.periodFilter}
                page={vm.page}
                pageSize={vm.pageSize}
                onEmployeeFilter={vm.onEmployeeFilter}
                onPeriodFilter={vm.onPeriodFilter}
                onReload={vm.onReloadDigests}
                onPageChange={vm.onPageChange}
                onGenerate={vm.onGenerate}
                onOpenDetail={vm.onOpenDetail}
              />
            ),
          },
          {
            key: 'subscriptions',
            label: t('employeeDigests.tab.subscriptions'),
            children: (
              <SubscriptionListPanel
                subs={vm.subs}
                loading={vm.subsLoading}
                error={vm.subsError}
                employeeName={vm.employeeName}
                onOpenModal={vm.onOpenSubModal}
                onToggleNotify={vm.onToggleNotify}
                onToggleEnabled={vm.onToggleEnabled}
                onRemove={vm.onRemoveSub}
                onRetry={vm.onRetrySubs}
              />
            ),
          },
        ]}
      />

      <GenerateDigestModal
        open={vm.generateOpen}
        saving={vm.savingGenerate}
        employees={vm.employees}
        onClose={vm.onCloseGenerate}
        onSubmit={vm.onSubmitGenerate}
      />

      <SubscriptionModal
        open={vm.subModalOpen}
        saving={vm.savingSub}
        editing={vm.editingSub}
        employees={vm.employees}
        onClose={vm.onCloseSubModal}
        onSubmit={vm.onSubmitSub}
      />

      <DigestDrawer
        digest={vm.detail}
        open={vm.detailOpen}
        onClose={vm.onCloseDetail}
        employeeName={vm.detail ? vm.employeeName(vm.detail.employeeId) : ''}
        onCopy={vm.onCopy}
        onDownload={vm.onDownload}
      />
    </PageCanvas>
  );
}

// ── 手动生成 Modal ───────────────────────────────────────────────────────────

function GenerateDigestModal({
  open,
  saving,
  employees,
  onClose,
  onSubmit,
}: {
  open: boolean;
  saving: boolean;
  employees: AccessibleEmployee[];
  onClose: () => void;
  onSubmit: (values: DigestFormValues) => void;
}) {
  const { t } = useTranslation();
  const [employeeId, setEmployeeId] = useState('');
  const [periodType, setPeriodType] = useState<DigestPeriodType>('daily');
  const [periodLabel, setPeriodLabel] = useState('');

  useEffect(() => {
    if (open) {
      setEmployeeId('');
      setPeriodType('daily');
      setPeriodLabel('');
    }
  }, [open]);

  const valid = employeeId && periodType;

  return (
    <Modal
      open={open}
      title={t('employeeDigests.generate.title')}
      okText={t('employeeDigests.generate.submit')}
      cancelText={t('employeeDigests.action.close')}
      confirmLoading={saving}
      okButtonProps={{ disabled: !valid }}
      onCancel={onClose}
      onOk={() =>
        onSubmit({
          employeeId,
          periodType,
          periodLabel: periodLabel || undefined,
        })
      }
    >
      <Form layout="vertical">
        <Form.Item label={t('employeeDigests.generate.employee')}>
          <Select
            showSearch
            value={employeeId || undefined}
            placeholder={t('employeeDigests.generate.employee')}
            onChange={setEmployeeId}
            options={employees.map((e) => ({ value: e.id, label: e.name }))}
          />
        </Form.Item>
        <Form.Item label={t('employeeDigests.generate.periodType')}>
          <Select
            value={periodType}
            onChange={setPeriodType}
            options={(['daily', 'weekly'] as DigestPeriodType[]).map(
              (type) => ({
                value: type,
                label: periodTypeLabel(t, type),
              }),
            )}
          />
        </Form.Item>
        <Form.Item
          label={t('employeeDigests.generate.label')}
          help={t('employeeDigests.generate.labelHint')}
        >
          <Input
            value={periodLabel}
            onChange={(e) => setPeriodLabel(e.target.value)}
            placeholder={periodType === 'daily' ? 'YYYY-MM-DD' : 'YYYY-Www'}
            allowClear
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}

// ── 订阅计划 Modal ──────────────────────────────────────────────────────────

function SubscriptionModal({
  open,
  saving,
  editing,
  employees,
  onClose,
  onSubmit,
}: {
  open: boolean;
  saving: boolean;
  editing: Subscription | null;
  employees: AccessibleEmployee[];
  onClose: () => void;
  onSubmit: (values: SubFormValues) => void;
}) {
  const { t } = useTranslation();
  const [employeeId, setEmployeeId] = useState('');
  const [periodType, setPeriodType] = useState<DigestPeriodType>('daily');
  const [time, setTime] = useState<Dayjs | null>(dayjs().hour(18).minute(0));
  const [weekday, setWeekday] = useState(1);
  const [notifyEnabled, setNotifyEnabled] = useState(true);
  const [enabled, setEnabled] = useState(true);

  useEffect(() => {
    if (!open) return;
    if (editing) {
      setEmployeeId(editing.employeeId);
      setPeriodType(editing.periodType);
      setTime(dayjs().hour(editing.hour).minute(editing.minute));
      setWeekday(editing.weekday);
      setNotifyEnabled(editing.notifyEnabled);
      setEnabled(editing.enabled);
    } else {
      setEmployeeId('');
      setPeriodType('daily');
      setTime(dayjs().hour(18).minute(0));
      setWeekday(1);
      setNotifyEnabled(true);
      setEnabled(true);
    }
  }, [open, editing]);

  const valid = employeeId && periodType;

  return (
    <Modal
      open={open}
      title={
        editing
          ? t('employeeDigests.subscription.titleEdit')
          : t('employeeDigests.subscription.titleNew')
      }
      okText={t('employeeDigests.action.save')}
      cancelText={t('employeeDigests.action.close')}
      confirmLoading={saving}
      okButtonProps={{ disabled: !valid }}
      onCancel={onClose}
      onOk={() =>
        onSubmit({
          employeeId,
          periodType,
          time,
          weekday,
          notifyEnabled,
          enabled,
        })
      }
    >
      <Form layout="vertical">
        <Form.Item label={t('employeeDigests.subscription.employee')}>
          <Select
            showSearch
            value={employeeId || undefined}
            placeholder={t('employeeDigests.subscription.employee')}
            onChange={setEmployeeId}
            options={employees.map((e) => ({ value: e.id, label: e.name }))}
          />
        </Form.Item>
        <Form.Item label={t('employeeDigests.subscription.periodType')}>
          <Select
            value={periodType}
            onChange={(value: DigestPeriodType) => {
              setPeriodType(value);
              setTime(
                dayjs()
                  .hour(value === 'weekly' ? 17 : 18)
                  .minute(0),
              );
            }}
            options={(['daily', 'weekly'] as DigestPeriodType[]).map(
              (type) => ({
                value: type,
                label: periodTypeLabel(t, type),
              }),
            )}
          />
        </Form.Item>
        <Form.Item label={t('employeeDigests.subscription.time')}>
          <Select
            value={time ? time.hour() * 60 + time.minute() : undefined}
            onChange={(minutes) => {
              const hour = Math.floor(minutes / 60);
              const minute = minutes % 60;
              setTime(dayjs().hour(hour).minute(minute));
            }}
            options={[0, 15, 30, 45].flatMap((minute) =>
              Array.from({ length: 24 }, (_, hour) => ({
                value: hour * 60 + minute,
                label: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
              })),
            )}
          />
        </Form.Item>
        {periodType === 'weekly' && (
          <Form.Item label={t('employeeDigests.subscription.weekday')}>
            <Select
              value={weekday}
              onChange={setWeekday}
              options={[0, 1, 2, 3, 4, 5, 6].map((d) => ({
                value: d,
                label: weekdayLabel(t, d),
              }))}
            />
          </Form.Item>
        )}
        <Form.Item label={t('employeeDigests.subscription.notify')}>
          <Switch checked={notifyEnabled} onChange={setNotifyEnabled} />
        </Form.Item>
        <Form.Item label={t('employeeDigests.subscription.enabled')}>
          <Switch checked={enabled} onChange={setEnabled} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

// ── 详情 Drawer ─────────────────────────────────────────────────────────────

function DigestDrawer({
  digest,
  open,
  onClose,
  employeeName,
  onCopy,
  onDownload,
}: {
  digest: Digest | null;
  open: boolean;
  onClose: () => void;
  employeeName: string;
  onCopy: () => void;
  onDownload: () => void;
}) {
  const { t } = useTranslation();
  const m = digest?.metrics ?? null;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={520}
      title={
        digest
          ? `${employeeName} · ${digest.periodLabel}`
          : t('employeeDigests.title')
      }
      extra={
        digest ? (
          <Space>
            <Tooltip title={t('employeeDigests.action.copy')}>
              <Button
                icon={<CopyOutlined />}
                onClick={onCopy}
                disabled={!digest.contentMarkdown}
              />
            </Tooltip>
            <Tooltip title={t('employeeDigests.action.download')}>
              <Button
                icon={<DownloadOutlined />}
                onClick={onDownload}
                disabled={!digest.contentMarkdown}
              />
            </Tooltip>
          </Space>
        ) : undefined
      }
    >
      {digest && (
        <>
          <Descriptions column={2} size="small">
            <Descriptions.Item label={t('employeeDigests.column.periodType')}>
              {periodTypeLabel(t, digest.periodType)}
            </Descriptions.Item>
            <Descriptions.Item label={t('employeeDigests.column.source')}>
              {sourceLabel(t, digest.triggerSource)}
            </Descriptions.Item>
            <Descriptions.Item label={t('employeeDigests.metrics.created')}>
              {m?.createdCount ?? '—'}
            </Descriptions.Item>
            <Descriptions.Item label={t('employeeDigests.metrics.active')}>
              {m?.activeCount ?? '—'}
            </Descriptions.Item>
            <Descriptions.Item label={t('employeeDigests.metrics.completed')}>
              {m?.completedCount ?? '—'}
            </Descriptions.Item>
            <Descriptions.Item label={t('employeeDigests.metrics.failed')}>
              {m?.failedCount ?? '—'}
            </Descriptions.Item>
            <Descriptions.Item label={t('employeeDigests.metrics.successRate')}>
              {formatSuccessRate(m?.successRate ?? null)}
            </Descriptions.Item>
            <Descriptions.Item label={t('employeeDigests.metrics.reports')}>
              {m
                ? `${t('employeeDigests.metrics.urgentParen', { total: m.proactiveReportCount, urgent: m.urgentReportCount })}`
                : '—'}
            </Descriptions.Item>
          </Descriptions>

          {m && m.highlightTitles.length > 0 && (
            <>
              <Paragraph type="secondary" style={{ marginTop: 16 }}>
                {t('employeeDigests.digest.highlights')}
              </Paragraph>
              <ul>
                {m.highlightTitles.map((title) => (
                  <li key={title}>{title}</li>
                ))}
              </ul>
            </>
          )}

          {m && m.blockerSummaries.length > 0 && (
            <>
              <Paragraph type="secondary">
                {t('employeeDigests.digest.blockers')}
              </Paragraph>
              <ul>
                {m.blockerSummaries.map((summary) => (
                  <li key={summary}>{summary}</li>
                ))}
              </ul>
            </>
          )}

          <Paragraph type="secondary" style={{ marginTop: 16 }}>
            {t('employeeDigests.digest.body')}
          </Paragraph>
          {digest.contentMarkdown ? (
            <pre
              style={{
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                margin: 0,
              }}
            >
              {digest.contentMarkdown}
            </pre>
          ) : (
            <Text type="secondary">{t('employeeDigests.digest.noBody')}</Text>
          )}
        </>
      )}
    </Drawer>
  );
}

export default EmployeeDigestsPage;
