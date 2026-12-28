/**
 * 新建 / 编辑维护窗口弹窗（含保存前实时干跑冲突预演 `POST /maintenance-windows/conflict-preview`）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Col,
  Form,
  Input,
  Modal,
  Row,
  Select,
  Space,
  Switch,
  Tag,
  Typography,
} from 'antd';
import { ExperimentOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';

import {
  MAINTENANCE_WINDOW_MODES,
  createMaintenanceWindow,
  previewMaintenanceConflicts,
  updateMaintenanceWindow,
  type CalendarRangePresetDays,
  type MaintenanceWindowMode,
  type MaintenanceWindowScheduleType,
} from '../../api/maintenanceWindows';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import ConflictPreviewSection from './ConflictPreviewSection';
import WindowScheduleFields, { type ScopeMode } from './WindowScheduleFields';
import {
  buildTimezoneOptions,
  getBrowserTimezone,
  modeDesc,
  modeLabel,
  modeTagColor,
} from './formatters';
import type {
  BiFn,
  CandidateMaintenanceWindow,
  ConflictPreviewResponse,
  CreateMaintenanceWindowPayload,
  MaintenanceWindowItem,
  ProjectSelectOption,
  UpdateMaintenanceWindowPayload,
} from './types';

const { Text } = Typography;

const MS_PER_DAY = 86_400_000;
const MAX_PREVIEW_SPAN_MS = 31 * MS_PER_DAY - 60_000;

interface WindowFormValues {
  name: string;
  description?: string;
  mode: MaintenanceWindowMode;
  scheduleType: MaintenanceWindowScheduleType;
  enabled: boolean;
  timezone: string;
  timeRange?: [Dayjs, Dayjs];
  cronExpr?: string;
  durationMinutes?: number;
  scopeMode: ScopeMode;
  projectId?: string;
  taskTags?: string[];
  allowEmergencyOverride: boolean;
}

export interface WindowFormModalProps {
  open: boolean;
  editing: MaintenanceWindowItem | null;
  projects: ProjectSelectOption[];
  projectsMap: ReadonlyMap<string, ProjectSelectOption>;
  onClose: () => void;
  onSaved: () => void;
  bi: BiFn;
}

function sanitizeTags(raw: string[] | undefined): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const trimmed = item.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function computePreviewRange(
  values: WindowFormValues,
  previewDays: CalendarRangePresetDays,
): { start: string; end: string } {
  const nowMs = Date.now();
  const desiredSpanMs = previewDays * MS_PER_DAY;
  if (
    values.scheduleType === 'one_time' &&
    values.timeRange?.[0] &&
    values.timeRange?.[1]
  ) {
    const winStartMs = values.timeRange[0].valueOf();
    const winEndMs = values.timeRange[1].valueOf();
    const startMs =
      winStartMs >= nowMs && winEndMs - nowMs <= MAX_PREVIEW_SPAN_MS
        ? nowMs
        : winStartMs;
    const rawEndMs = Math.max(winEndMs, startMs + desiredSpanMs);
    const clampedEndMs = Math.min(rawEndMs, startMs + MAX_PREVIEW_SPAN_MS);
    const finalEndMs =
      clampedEndMs > startMs ? clampedEndMs : startMs + 3_600_000;
    return {
      start: new Date(startMs).toISOString(),
      end: new Date(finalEndMs).toISOString(),
    };
  }
  return {
    start: new Date(nowMs).toISOString(),
    end: new Date(nowMs + desiredSpanMs).toISOString(),
  };
}

function buildInitialValues(
  editing: MaintenanceWindowItem | null,
): WindowFormValues {
  if (editing) {
    return {
      name: editing.name,
      description: editing.description ?? '',
      mode: editing.mode,
      scheduleType: editing.scheduleType,
      enabled: editing.enabled,
      timezone: editing.timezone || getBrowserTimezone(),
      timeRange:
        editing.startsAt && editing.endsAt
          ? [dayjs(editing.startsAt), dayjs(editing.endsAt)]
          : undefined,
      cronExpr: editing.cronExpr ?? undefined,
      durationMinutes: editing.durationMinutes ?? 120,
      scopeMode: editing.projectId ? 'project' : 'global',
      projectId: editing.projectId ?? undefined,
      taskTags: editing.taskTags ?? [],
      allowEmergencyOverride: editing.allowEmergencyOverride,
    };
  }
  const defaultStart = dayjs().add(1, 'hour').startOf('hour');
  return {
    name: '',
    description: '',
    mode: 'freeze_block',
    scheduleType: 'one_time',
    enabled: true,
    timezone: getBrowserTimezone(),
    timeRange: [defaultStart, defaultStart.add(2, 'hour')],
    cronExpr: '0 22 * * 5',
    durationMinutes: 180,
    scopeMode: 'global',
    projectId: undefined,
    taskTags: [],
    allowEmergencyOverride: false,
  };
}

function toCandidatePayload(
  v: WindowFormValues,
  fallbackName: string,
): CandidateMaintenanceWindow {
  const isOneTime = v.scheduleType === 'one_time';
  return {
    name: v.name?.trim() || fallbackName,
    mode: v.mode,
    scheduleType: v.scheduleType,
    timezone: v.timezone.trim() || 'UTC',
    startsAt: isOneTime ? v.timeRange?.[0]?.toISOString() ?? null : null,
    endsAt: isOneTime ? v.timeRange?.[1]?.toISOString() ?? null : null,
    cronExpr: isOneTime ? null : v.cronExpr?.trim() ?? null,
    durationMinutes: isOneTime ? null : Number(v.durationMinutes),
    projectId: v.scopeMode === 'project' ? v.projectId?.trim() || null : null,
    taskTags: sanitizeTags(v.taskTags),
    allowEmergencyOverride: Boolean(v.allowEmergencyOverride),
  };
}

function BasicWindowFields({ bi }: { bi: BiFn }) {
  return (
    <>
      <Row gutter={16}>
        <Col xs={24} sm={16}>
          <Form.Item
            name="name"
            label={bi('窗口名称', 'Window Name')}
            rules={[
              {
                required: true,
                whitespace: true,
                message: bi('请输入维护窗口名称', 'Enter a window name'),
              },
              { max: 200 },
            ]}
          >
            <Input
              maxLength={200}
              placeholder={bi(
                '例如：季度财务关账冻结、周五晚数据库变更窗口',
                'e.g. Q4 Financial Close Freeze, Fri Night DB Maintenance',
              )}
            />
          </Form.Item>
        </Col>
        <Col xs={12} sm={4}>
          <Form.Item
            name="enabled"
            label={bi('启用', 'Enabled')}
            valuePropName="checked"
          >
            <Switch
              checkedChildren={bi('开', 'On')}
              unCheckedChildren={bi('关', 'Off')}
            />
          </Form.Item>
        </Col>
        <Col xs={12} sm={4}>
          <Form.Item
            name="allowEmergencyOverride"
            label={bi('紧急覆盖', 'Override')}
            tooltip={bi(
              '允许运维或审批流在冻结期间执行紧急覆盖放行',
              'Allow authorized operators or approvals to override this window in emergencies',
            )}
            valuePropName="checked"
          >
            <Switch
              checkedChildren={bi('允许', 'Yes')}
              unCheckedChildren={bi('禁止', 'No')}
            />
          </Form.Item>
        </Col>
      </Row>

      <Row gutter={16}>
        <Col xs={24} sm={12}>
          <Form.Item
            name="mode"
            label={bi('策略模式', 'Policy Mode')}
            rules={[{ required: true }]}
          >
            <Select<MaintenanceWindowMode>
              options={MAINTENANCE_WINDOW_MODES.map((m) => ({
                value: m,
                label: modeLabel(m, bi),
              }))}
              optionRender={(opt) => {
                const m = opt.value as MaintenanceWindowMode;
                return (
                  <div>
                    <Tag color={modeTagColor(m)}>{modeLabel(m, bi)}</Tag>
                    <div>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {modeDesc(m, bi)}
                      </Text>
                    </div>
                  </div>
                );
              }}
            />
          </Form.Item>
        </Col>
        <Col xs={24} sm={12}>
          <Form.Item
            name="description"
            label={bi('说明 / 值班联系人备注', 'Description & On-Call Notes')}
            rules={[{ max: 2000 }]}
          >
            <Input
              maxLength={2000}
              placeholder={bi(
                '变更单号、值班联络人或放行说明（可选）',
                'Change ticket, on-call owner, or release freeze notes (optional)',
              )}
            />
          </Form.Item>
        </Col>
      </Row>
    </>
  );
}

export default function WindowFormModal({
  open,
  editing,
  projects,
  projectsMap,
  onClose,
  onSaved,
  bi,
}: WindowFormModalProps) {
  const [form] = Form.useForm<WindowFormValues>();
  const [submitting, setSubmitting] = useState(false);
  const [previewDays, setPreviewDays] = useState<CalendarRangePresetDays>(14);
  const [includeExisting, setIncludeExisting] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewData, setPreviewData] =
    useState<ConflictPreviewResponse | null>(null);
  const [previewStale, setPreviewStale] = useState(false);
  const previewAbortRef = useRef<AbortController | null>(null);

  const scheduleType = Form.useWatch('scheduleType', form) ?? 'one_time';
  const scopeMode = Form.useWatch('scopeMode', form) ?? 'global';
  const durationMinutes = Form.useWatch('durationMinutes', form);

  const timezoneOptions = useMemo(
    () => buildTimezoneOptions(editing?.timezone),
    [editing?.timezone],
  );

  useEffect(() => {
    if (!open) {
      previewAbortRef.current?.abort();
      setPreviewData(null);
      setPreviewStale(false);
      return;
    }
    setPreviewData(null);
    setPreviewStale(false);
    setIncludeExisting(false);
    form.resetFields();
    form.setFieldsValue(buildInitialValues(editing));
    return () => {
      previewAbortRef.current?.abort();
    };
  }, [open, editing, form]);

  const applyOneTimePreset = (hours: number) => {
    const start = dayjs().add(15, 'minute').startOf('minute');
    form.setFieldValue('timeRange', [start, start.add(hours, 'hour')]);
    setPreviewStale(true);
  };

  const handlePreviewConflicts = async () => {
    const fields: (keyof WindowFormValues)[] = [
      'mode',
      'scheduleType',
      'timezone',
      'scopeMode',
      'taskTags',
      ...(scheduleType === 'one_time'
        ? (['timeRange'] as const)
        : (['cronExpr', 'durationMinutes'] as const)),
      ...(scopeMode === 'project' ? (['projectId'] as const) : []),
    ];
    try {
      await form.validateFields(fields);
    } catch {
      return;
    }

    const values = form.getFieldsValue(true) as WindowFormValues;
    const candidate = toCandidatePayload(
      values,
      bi('草稿维护窗口', 'Draft Window'),
    );
    const { start, end } = computePreviewRange(values, previewDays);

    previewAbortRef.current?.abort();
    const ctrl = new AbortController();
    previewAbortRef.current = ctrl;
    setPreviewLoading(true);
    try {
      const res = await previewMaintenanceConflicts(
        {
          start,
          end,
          projectId: candidate.projectId ?? undefined,
          candidateWindow: candidate,
          includeExistingWindows: includeExisting,
        },
        ctrl.signal,
      );
      if (!ctrl.signal.aborted) {
        setPreviewData(res);
        setPreviewStale(false);
      }
    } catch (err: unknown) {
      if (!ctrl.signal.aborted) {
        showApiError(
          err,
          bi('冲突预演失败，请检查排程参数', 'Conflict preview failed'),
        );
      }
    } finally {
      if (!ctrl.signal.aborted) setPreviewLoading(false);
    }
  };

  const handleSubmit = async () => {
    let v: WindowFormValues;
    try {
      v = await form.validateFields();
    } catch {
      return;
    }

    const candidate = toCandidatePayload(v, v.name.trim());
    const payload: CreateMaintenanceWindowPayload = {
      name: v.name.trim(),
      description: v.description?.trim() ? v.description.trim() : null,
      mode: candidate.mode,
      scheduleType: candidate.scheduleType,
      enabled: Boolean(v.enabled),
      timezone: candidate.timezone,
      startsAt: candidate.startsAt,
      endsAt: candidate.endsAt,
      cronExpr: candidate.cronExpr,
      durationMinutes: candidate.durationMinutes,
      projectId: candidate.projectId,
      taskTags: candidate.taskTags,
      allowEmergencyOverride: candidate.allowEmergencyOverride,
    };

    setSubmitting(true);
    try {
      if (editing) {
        const patch: UpdateMaintenanceWindowPayload = payload;
        await updateMaintenanceWindow(editing.id, patch);
        message.success(bi('维护窗口已更新', 'Maintenance window updated'));
      } else {
        await createMaintenanceWindow(payload);
        message.success(bi('维护窗口已创建', 'Maintenance window created'));
      }
      onClose();
      onSaved();
    } catch (err: unknown) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      width={840}
      destroyOnHidden
      onCancel={onClose}
      title={
        editing
          ? bi('编辑维护窗口', 'Edit Maintenance Window')
          : bi('新建维护窗口与发布冻结', 'Create Maintenance Window')
      }
      footer={
        <Space style={{ width: '100%', justifyContent: 'space-between' }} wrap>
          <Button
            icon={<ExperimentOutlined />}
            loading={previewLoading}
            onClick={() => void handlePreviewConflicts()}
            data-testid="mw-preview-conflicts-btn"
          >
            {bi('预览冲突 / Preview Conflicts', 'Preview Conflicts')}
          </Button>
          <Space>
            <Button onClick={onClose} disabled={submitting}>
              {bi('取消', 'Cancel')}
            </Button>
            <Button
              type="primary"
              loading={submitting}
              onClick={() => void handleSubmit()}
              data-testid="mw-save-window-btn"
            >
              {editing ? bi('保存修改', 'Save Changes') : bi('创建窗口', 'Create Window')}
            </Button>
          </Space>
        </Space>
      }
    >
      <Form<WindowFormValues>
        form={form}
        layout="vertical"
        onValuesChange={() => {
          if (previewData) setPreviewStale(true);
        }}
      >
        <BasicWindowFields bi={bi} />

        <WindowScheduleFields
          form={form}
          scheduleType={scheduleType}
          scopeMode={scopeMode}
          durationMinutes={durationMinutes}
          timezoneOptions={timezoneOptions}
          projects={projects}
          onApplyOneTimePreset={applyOneTimePreset}
          onMarkStale={() => setPreviewStale(true)}
          bi={bi}
        />
      </Form>

      <ConflictPreviewSection
        previewDays={previewDays}
        onPreviewDaysChange={setPreviewDays}
        includeExisting={includeExisting}
        onIncludeExistingChange={setIncludeExisting}
        previewLoading={previewLoading}
        previewData={previewData}
        previewStale={previewStale}
        projectsMap={projectsMap}
        bi={bi}
      />
    </Modal>
  );
}
