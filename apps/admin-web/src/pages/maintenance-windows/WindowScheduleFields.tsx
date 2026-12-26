/**
 * 维护窗口表单的排程配置与作用域/标签字段分组（从 WindowFormModal 拆分以控制单函数体量）。
 */
import type { FormInstance } from 'antd';
import {
  Alert,
  Button,
  Col,
  DatePicker,
  Divider,
  Form,
  Input,
  InputNumber,
  Row,
  Segmented,
  Select,
  Space,
  Typography,
} from 'antd';
import { GlobalOutlined, ProjectOutlined } from '@ant-design/icons';
import type { Dayjs } from 'dayjs';

import {
  MAX_WINDOW_DURATION_MINUTES,
  MAX_WINDOW_TASK_TAGS,
  type MaintenanceWindowScheduleType,
} from '../../api/maintenanceWindows';
import {
  CRON_PRESETS,
  formatDurationMinutes,
  isUuidShape,
  isValidCron5FieldShape,
  isValidIanaTimezone,
} from './formatters';
import type { BiFn, ProjectSelectOption } from './types';

const { Text } = Typography;
const { RangePicker } = DatePicker;

export type ScopeMode = 'global' | 'project';

export interface WindowScheduleFieldsProps {
  form: FormInstance;
  scheduleType: MaintenanceWindowScheduleType;
  scopeMode: ScopeMode;
  durationMinutes?: number;
  timezoneOptions: string[];
  projects: ProjectSelectOption[];
  onApplyOneTimePreset: (hours: number) => void;
  onMarkStale: () => void;
  bi: BiFn;
}

function ScopeAndTagsFields({
  form,
  scopeMode,
  projects,
  bi,
}: {
  form: FormInstance;
  scopeMode: ScopeMode;
  projects: ProjectSelectOption[];
  bi: BiFn;
}) {
  return (
    <>
      <Divider titlePlacement="start" style={{ marginBlock: 12 }}>
        {bi('生效作用域与标签匹配', 'Scope & Task Tag Matching')}
      </Divider>

      <Row gutter={16}>
        <Col xs={24} sm={10}>
          <Form.Item
            name="scopeMode"
            label={bi('作用范围', 'Scope')}
            rules={[{ required: true }]}
          >
            <Segmented<ScopeMode>
              block
              onChange={(val) => {
                if (val === 'global') {
                  form.setFieldValue('projectId', undefined);
                }
              }}
              options={[
                {
                  value: 'global',
                  label: (
                    <Space size={4}>
                      <GlobalOutlined />
                      {bi('全局', 'Global')}
                    </Space>
                  ),
                },
                {
                  value: 'project',
                  label: (
                    <Space size={4}>
                      <ProjectOutlined />
                      {bi('指定项目', 'Project')}
                    </Space>
                  ),
                },
              ]}
            />
          </Form.Item>
        </Col>
        <Col xs={24} sm={14}>
          {scopeMode === 'global' ? (
            <Alert
              type="info"
              showIcon
              style={{ marginTop: 22 }}
              title={bi(
                '全局窗口适用于平台内全部项目的定时任务（若下方指定标签则按标签过滤）。',
                'Global windows apply across all projects (further narrowed if task tags are set below).',
              )}
            />
          ) : (
            <Form.Item
              name="projectId"
              label={bi('目标项目', 'Target Project')}
              rules={[
                {
                  required: true,
                  message: bi('请选择或输入项目 UUID', 'Select a project'),
                },
                {
                  validator: (_, val: string | undefined) =>
                    !val?.trim() || isUuidShape(val)
                      ? Promise.resolve()
                      : Promise.reject(
                          new Error(
                            bi('项目 ID 须为合法 UUID', 'Must be a valid UUID'),
                          ),
                        ),
                },
              ]}
            >
              {projects.length > 0 ? (
                <Select<string>
                  showSearch
                  optionFilterProp="label"
                  placeholder={bi('选择归属项目', 'Select project')}
                  options={projects.map((p) => ({
                    value: p.id,
                    label: `${p.name} (${p.id.slice(0, 8)})`,
                  }))}
                />
              ) : (
                <Input
                  className="mw-mono"
                  placeholder="00000000-0000-0000-0000-000000000001"
                />
              )}
            </Form.Item>
          )}
        </Col>
      </Row>

      <Form.Item
        name="taskTags"
        label={bi(
          '匹配任务标签（可选，OR 交集语义；留空表示命中作用域内全部任务）',
          'Task Tags (Optional, OR matching; empty matches all tasks in scope)',
        )}
        rules={[
          {
            validator: (_, list: string[] | undefined) => {
              if (!list || list.length === 0) return Promise.resolve();
              if (list.length > MAX_WINDOW_TASK_TAGS) {
                return Promise.reject(
                  new Error(
                    bi(
                      `最多配置 ${MAX_WINDOW_TASK_TAGS} 个标签`,
                      `At most ${MAX_WINDOW_TASK_TAGS} tags allowed`,
                    ),
                  ),
                );
              }
              if (list.some((tag) => tag.trim().length > 64)) {
                return Promise.reject(
                  new Error(
                    bi('单个标签不能超过 64 字符', 'Each tag must be <= 64 chars'),
                  ),
                );
              }
              return Promise.resolve();
            },
          },
        ]}
      >
        <Select
          mode="tags"
          tokenSeparators={[',', ' ']}
          placeholder={bi(
            '输入标签后回车（如 billing、prod、db-write）',
            'Type tags and press Enter (e.g. billing, prod, db-write)',
          )}
        />
      </Form.Item>
    </>
  );
}

export default function WindowScheduleFields({
  form,
  scheduleType,
  scopeMode,
  durationMinutes,
  timezoneOptions,
  projects,
  onApplyOneTimePreset,
  onMarkStale,
  bi,
}: WindowScheduleFieldsProps) {
  return (
    <>
      <Divider titlePlacement="start" style={{ marginBlock: 12 }}>
        {bi('排程配置', 'Schedule Configuration')}
      </Divider>

      <Row gutter={16} align="middle">
        <Col xs={24} sm={12}>
          <Form.Item
            name="scheduleType"
            label={bi('排程形态', 'Schedule Type')}
            rules={[{ required: true }]}
          >
            <Segmented<MaintenanceWindowScheduleType>
              block
              options={[
                {
                  value: 'one_time',
                  label: bi('一次性时间区间 (one_time)', 'One-Time Range'),
                },
                {
                  value: 'recurring',
                  label: bi('周期性 Cron (recurring)', 'Recurring Cron'),
                },
              ]}
            />
          </Form.Item>
        </Col>
        <Col xs={24} sm={12}>
          <Form.Item
            name="timezone"
            label={bi('IANA 时区', 'IANA Timezone')}
            rules={[
              { required: true, message: bi('请选择时区', 'Select a timezone') },
              {
                validator: (_, val: string | undefined) =>
                  !val || isValidIanaTimezone(val)
                    ? Promise.resolve()
                    : Promise.reject(
                        new Error(
                          bi('请输入合法 IANA 时区名', 'Invalid IANA timezone'),
                        ),
                      ),
              },
            ]}
          >
            <Select
              showSearch
              options={timezoneOptions.map((tz) => ({ value: tz, label: tz }))}
            />
          </Form.Item>
        </Col>
      </Row>

      {scheduleType === 'one_time' ? (
        <Form.Item
          name="timeRange"
          label={bi('开始与结束时间', 'Start & End Datetime')}
          rules={[
            {
              required: true,
              message: bi('请选择完整的起止时间', 'Select start and end datetime'),
            },
            {
              validator: (_, val: [Dayjs, Dayjs] | undefined) => {
                if (!val || !val[0] || !val[1]) return Promise.resolve();
                if (val[1].valueOf() <= val[0].valueOf()) {
                  return Promise.reject(
                    new Error(
                      bi('结束时间必须晚于开始时间', 'End time must be after start time'),
                    ),
                  );
                }
                return Promise.resolve();
              },
            },
          ]}
          extra={
            <Space size={6} wrap style={{ marginTop: 6 }}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {bi('快捷填充：', 'Quick presets:')}
              </Text>
              {[2, 6, 24, 48].map((h) => (
                <Button
                  key={h}
                  size="small"
                  type="dashed"
                  onClick={() => onApplyOneTimePreset(h)}
                >
                  {bi(`+${h} 小时`, `+${h}h`)}
                </Button>
              ))}
            </Space>
          }
        >
          <RangePicker
            showTime={{ format: 'HH:mm' }}
            format="YYYY-MM-DD HH:mm"
            style={{ width: '100%' }}
          />
        </Form.Item>
      ) : (
        <Row gutter={16}>
          <Col xs={24} sm={14}>
            <Form.Item
              name="cronExpr"
              label={bi(
                '5 字段 Cron 表达式（分 时 日 月 周）',
                '5-Field Cron Expression',
              )}
              rules={[
                {
                  required: true,
                  whitespace: true,
                  message: bi(
                    '请输入 5 字段 Cron 表达式',
                    'Enter a 5-field cron expression',
                  ),
                },
                {
                  validator: (_, val: string | undefined) =>
                    !val?.trim() || isValidCron5FieldShape(val)
                      ? Promise.resolve()
                      : Promise.reject(
                          new Error(
                            bi(
                              '须为标准 5 字段 Cron（如 0 22 * * 5）',
                              'Must be a valid 5-field cron (e.g. 0 22 * * 5)',
                            ),
                          ),
                        ),
                },
              ]}
              extra={
                <Space size={4} wrap style={{ marginTop: 6 }}>
                  {CRON_PRESETS.map((preset) => (
                    <Button
                      key={preset.expr}
                      size="small"
                      type="dashed"
                      onClick={() => {
                        form.setFieldsValue({
                          cronExpr: preset.expr,
                          durationMinutes: preset.durationMinutes,
                        });
                        onMarkStale();
                      }}
                    >
                      {bi(preset.labelZh, preset.labelEn)}
                    </Button>
                  ))}
                </Space>
              }
            >
              <Input
                className="mw-mono"
                maxLength={100}
                placeholder="0 22 * * 5"
              />
            </Form.Item>
          </Col>
          <Col xs={24} sm={10}>
            <Form.Item
              name="durationMinutes"
              label={bi('单次持续时长（分钟）', 'Duration (Minutes)')}
              rules={[
                {
                  required: true,
                  message: bi('请输入持续分钟数', 'Enter duration in minutes'),
                },
                {
                  type: 'number',
                  min: 1,
                  max: MAX_WINDOW_DURATION_MINUTES,
                  message: bi(
                    `范围 1–${MAX_WINDOW_DURATION_MINUTES} 分钟`,
                    `Must be 1–${MAX_WINDOW_DURATION_MINUTES} minutes`,
                  ),
                },
              ]}
              extra={
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {bi('约合：', 'Approx: ')}
                  {formatDurationMinutes(durationMinutes, bi)}
                </Text>
              }
            >
              <InputNumber
                min={1}
                max={MAX_WINDOW_DURATION_MINUTES}
                precision={0}
                style={{ width: '100%' }}
              />
            </Form.Item>
          </Col>
        </Row>
      )}

      <ScopeAndTagsFields
        form={form}
        scopeMode={scopeMode}
        projects={projects}
        bi={bi}
      />
    </>
  );
}
