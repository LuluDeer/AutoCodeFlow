// ALLOW: Wave 44–58 功能与测试集中本文件（WorkbenchStructuredLaunchForm@L252 函数体 554 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  DatePicker,
  Input,
  InputNumber,
  Select,
  Switch,
  Tag,
  Typography,
  theme,
} from 'antd';
import {
  DownOutlined,
  FormOutlined,
  HistoryOutlined,
  ThunderboltOutlined,
  UndoOutlined,
  UpOutlined,
} from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import { useTranslation } from 'react-i18next';
import {
  buildInitialLaunchValues,
  formatStructuredLaunchPrompt,
  getEmployeeInputSchema,
  sanitizeSavedLaunchValues,
  type EmployeeInputField,
  type EmployeeInputSchema,
} from '../../api/askUser';
import { message } from '../../utils/toast';

const { Text } = Typography;

export interface WorkbenchStructuredLaunchFormProps {
  /** 当前选中的数字员工 ID；空值时不请求、直接返回 `null`。 */
  employeeId: string | null | undefined;
  /** 可选指定员工版本 ID；缺省时由后端自动定位生效/最新版本。 */
  versionId?: string | null;
  /** 点击「生成结构化指令填入输入框」时回调，传入格式化指令文本与结构化参数值。 */
  onFillPrompt: (promptText: string, values: Record<string, unknown>) => void;
  /** 禁用输入与按钮（如正在发起会话或员工状态加载中）。 */
  disabled?: boolean;
  /** 有 Schema 时默认是否展开面板（默认 true）。 */
  defaultExpanded?: boolean;
  className?: string;
}

interface LaunchFormCopy {
  defaultTitle: string;
  requiredSummary: (count: number) => string;
  restoredBadge: string;
  expand: string;
  collapse: string;
  optionalTag: string;
  yesLabel: string;
  noLabel: string;
  selectPlaceholder: string;
  multiSelectPlaceholder: string;
  textPlaceholder: string;
  numberPlaceholder: string;
  datePlaceholder: string;
  datetimePlaceholder: string;
  memoryHint: string;
  resetDefaults: string;
  resetDoneToast: string;
  generateAndFill: string;
  filledToast: string;
  requiredError: (label: string) => string;
  minError: (label: string, min: number) => string;
  maxError: (label: string, max: number) => string;
  patternError: (label: string) => string;
  validationSummaryToast: (count: number) => string;
  emptyPromptWarning: string;
}

const ZH_COPY: LaunchFormCopy = {
  defaultTitle: '结构化启动参数',
  requiredSummary: (count) => `${count} 项必填`,
  restoredBadge: '已记忆上次填写',
  expand: '展开',
  collapse: '收起',
  optionalTag: '选填',
  yesLabel: '是',
  noLabel: '否',
  selectPlaceholder: '请选择…',
  multiSelectPlaceholder: '请选择一项或多项…',
  textPlaceholder: '请输入…',
  numberPlaceholder: '请输入数值',
  datePlaceholder: '选择日期',
  datetimePlaceholder: '选择日期与时间',
  memoryHint: '已按当前员工自动记忆填写值',
  resetDefaults: '重置默认',
  resetDoneToast: '已恢复为表单默认值',
  generateAndFill: '生成结构化指令填入输入框',
  filledToast: '已生成结构化指令并填入输入框',
  requiredError: (label) => `请填写「${label}」`,
  minError: (label, min) => `「${label}」不能小于 ${min}`,
  maxError: (label, max) => `「${label}」不能大于 ${max}`,
  patternError: (label) => `「${label}」格式不符合要求`,
  validationSummaryToast: (count) => `请先完善 ${count} 项表单校验错误`,
  emptyPromptWarning: '请至少填写一项参数后再生成指令',
};

const EN_COPY: LaunchFormCopy = {
  defaultTitle: 'Structured Launch Parameters',
  requiredSummary: (count) => `${count} required`,
  restoredBadge: 'Restored last values',
  expand: 'Expand',
  collapse: 'Collapse',
  optionalTag: 'Optional',
  yesLabel: 'Yes',
  noLabel: 'No',
  selectPlaceholder: 'Select an option…',
  multiSelectPlaceholder: 'Select one or more…',
  textPlaceholder: 'Enter value…',
  numberPlaceholder: 'Enter a number',
  datePlaceholder: 'Select date',
  datetimePlaceholder: 'Select date & time',
  memoryHint: 'Values are remembered per employee',
  resetDefaults: 'Reset defaults',
  resetDoneToast: 'Restored schema defaults',
  generateAndFill: 'Generate & Fill Structured Prompt',
  filledToast: 'Structured prompt filled into input',
  requiredError: (label) => `"${label}" is required`,
  minError: (label, min) => `"${label}" must be at least ${min}`,
  maxError: (label, max) => `"${label}" must be at most ${max}`,
  patternError: (label) => `"${label}" does not match the required format`,
  validationSummaryToast: (count) =>
    `Please fix ${count} ${count === 1 ? 'field' : 'fields'} before continuing`,
  emptyPromptWarning: 'Please fill in at least one parameter first',
};

const STORAGE_PREFIX = 'autoflow.workbench.launch-form.v1.';

function storageKeyFor(employeeId: string): string {
  return `${STORAGE_PREFIX}${employeeId}`;
}

function readStoredValues(employeeId: string): unknown {
  try {
    const raw = window.localStorage.getItem(storageKeyFor(employeeId));
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

function writeStoredValues(
  employeeId: string,
  values: Record<string, unknown>,
): void {
  try {
    window.localStorage.setItem(
      storageKeyFor(employeeId),
      JSON.stringify(values),
    );
  } catch {
    /* 浏览器隐私模式或配额不足时静默降级，不中断表单使用 */
  }
}

function clearStoredValues(employeeId: string): void {
  try {
    window.localStorage.removeItem(storageKeyFor(employeeId));
  } catch {
    /* 忽略不可写存储异常 */
  }
}

function toSafeDayjs(raw: unknown): Dayjs | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const parsed = dayjs(raw);
  return parsed.isValid() ? parsed : null;
}

function validateFieldValue(
  field: EmployeeInputField,
  raw: unknown,
  copy: LaunchFormCopy,
): string | null {
  switch (field.kind) {
    case 'text':
    case 'textarea': {
      const str = typeof raw === 'string' ? raw.trim() : '';
      if (!str) {
        return field.required ? copy.requiredError(field.label) : null;
      }
      if (field.pattern) {
        try {
          const re = new RegExp(field.pattern);
          if (!re.test(str)) return copy.patternError(field.label);
        } catch {
          /* 后端已校验过 pattern；异常正则不阻塞前端提交 */
        }
      }
      return null;
    }
    case 'date':
    case 'datetime': {
      const str = typeof raw === 'string' ? raw.trim() : '';
      if (!str) {
        return field.required ? copy.requiredError(field.label) : null;
      }
      return null;
    }
    case 'number': {
      if (raw === undefined || raw === null || raw === '') {
        return field.required ? copy.requiredError(field.label) : null;
      }
      if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        return copy.requiredError(field.label);
      }
      if (field.min !== undefined && raw < field.min) {
        return copy.minError(field.label, field.min);
      }
      if (field.max !== undefined && raw > field.max) {
        return copy.maxError(field.label, field.max);
      }
      return null;
    }
    case 'boolean': {
      if (typeof raw !== 'boolean') {
        return field.required ? copy.requiredError(field.label) : null;
      }
      return null;
    }
    case 'single_select': {
      const str = typeof raw === 'string' ? raw.trim() : '';
      if (!str) {
        return field.required ? copy.requiredError(field.label) : null;
      }
      return null;
    }
    case 'multi_select': {
      const arr = Array.isArray(raw) ? raw : [];
      if (arr.length === 0) {
        return field.required ? copy.requiredError(field.label) : null;
      }
      return null;
    }
  }
}

export default function WorkbenchStructuredLaunchForm({
  employeeId,
  versionId,
  onFillPrompt,
  disabled = false,
  defaultExpanded = true,
  className,
}: WorkbenchStructuredLaunchFormProps) {
  const { i18n } = useTranslation();
  const { token } = theme.useToken();
  const isEn = (i18n.language || 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;

  const normalizedEmployeeId = employeeId?.trim() || '';
  const normalizedVersionId = versionId?.trim() || undefined;

  const [schema, setSchema] = useState<EmployeeInputSchema | null>(null);
  const [schemaVersion, setSchemaVersion] = useState<number | null>(null);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [restoredFromStorage, setRestoredFromStorage] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [expanded, setExpanded] = useState(defaultExpanded);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    abortRef.current?.abort();
    setSchema(null);
    setSchemaVersion(null);
    setValues({});
    setRestoredFromStorage(false);
    setFieldErrors({});
    setExpanded(defaultExpanded);

    if (!normalizedEmployeeId) return;

    const controller = new AbortController();
    abortRef.current = controller;

    void getEmployeeInputSchema(
      normalizedEmployeeId,
      normalizedVersionId ? { versionId: normalizedVersionId } : undefined,
      controller.signal,
    )
      .then((res) => {
        if (controller.signal.aborted) return;
        const nextSchema = res.inputSchema;
        if (!nextSchema || !Array.isArray(nextSchema.fields) || nextSchema.fields.length === 0) {
          setSchema(null);
          return;
        }
        const savedRaw = readStoredValues(normalizedEmployeeId);
        const savedSanitized = sanitizeSavedLaunchValues(nextSchema, savedRaw);
        const { values: initialValues, restoredKeys } = buildInitialLaunchValues(
          nextSchema,
          savedSanitized,
        );
        setSchema(nextSchema);
        setSchemaVersion(res.version ?? nextSchema.version ?? null);
        setValues(initialValues);
        setRestoredFromStorage(restoredKeys.length > 0);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        // 无 Schema 或被动探测失败时零视觉噪音，不影响用户直接在下方输入框自由对话
        setSchema(null);
      });

    return () => {
      controller.abort();
    };
  }, [normalizedEmployeeId, normalizedVersionId, defaultExpanded]);

  const updateField = useCallback(
    (key: string, nextValue: unknown) => {
      setValues((prev) => {
        const next = { ...prev, [key]: nextValue };
        if (normalizedEmployeeId) {
          writeStoredValues(normalizedEmployeeId, next);
        }
        return next;
      });
      setFieldErrors((prev) => {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
    },
    [normalizedEmployeeId],
  );

  const requiredCount = useMemo(
    () => (schema ? schema.fields.filter((f) => Boolean(f.required)).length : 0),
    [schema],
  );

  const handleResetDefaults = (): void => {
    if (!schema || !normalizedEmployeeId) return;
    clearStoredValues(normalizedEmployeeId);
    const { values: defaults } = buildInitialLaunchValues(schema, null);
    setValues(defaults);
    setRestoredFromStorage(false);
    setFieldErrors({});
    message.info(copy.resetDoneToast);
  };

  const handleGeneratePrompt = (): void => {
    if (!schema || disabled) return;

    const nextErrors: Record<string, string> = {};
    const normalizedValues: Record<string, unknown> = {};

    for (const field of schema.fields) {
      const raw = values[field.key];
      const err = validateFieldValue(field, raw, copy);
      if (err) {
        nextErrors[field.key] = err;
        continue;
      }
      if (field.kind === 'text' || field.kind === 'textarea' || field.kind === 'date' || field.kind === 'datetime') {
        const trimmed = typeof raw === 'string' ? raw.trim() : '';
        if (trimmed) normalizedValues[field.key] = trimmed;
      } else if (field.kind === 'single_select') {
        const trimmed = typeof raw === 'string' ? raw.trim() : '';
        if (trimmed) normalizedValues[field.key] = trimmed;
      } else if (field.kind === 'multi_select') {
        const arr = Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string' && v.length > 0) : [];
        if (arr.length > 0) normalizedValues[field.key] = Array.from(new Set(arr));
      } else if (field.kind === 'number') {
        if (typeof raw === 'number' && Number.isFinite(raw)) {
          normalizedValues[field.key] = raw;
        }
      } else if (field.kind === 'boolean') {
        if (typeof raw === 'boolean') {
          normalizedValues[field.key] = raw;
        }
      }
    }

    const errorCount = Object.keys(nextErrors).length;
    if (errorCount > 0) {
      setFieldErrors(nextErrors);
      setExpanded(true);
      message.warning(copy.validationSummaryToast(errorCount));
      return;
    }

    if (Object.keys(normalizedValues).length === 0) {
      message.warning(copy.emptyPromptWarning);
      return;
    }

    if (normalizedEmployeeId) {
      writeStoredValues(normalizedEmployeeId, values);
    }

    const promptText = formatStructuredLaunchPrompt(schema, normalizedValues, isEn);
    onFillPrompt(promptText, normalizedValues);
    message.success(copy.filledToast);
  };

  // 无 employeeId 或无有效 schema 时直接返回 null，保证零视觉噪音
  if (!normalizedEmployeeId || !schema || schema.fields.length === 0) {
    return null;
  }

  const formTitle = schema.title?.trim() || copy.defaultTitle;

  return (
    <div
      className={className}
      data-testid="workbench-structured-launch-form"
      data-employee-id={normalizedEmployeeId}
      style={{
        width: '100%',
        marginBottom: 10,
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadiusLG,
        boxShadow: token.boxShadowTertiary,
        overflow: 'hidden',
      }}
    >
      {/* 可折叠标题栏 */}
      <button
        type="button"
        aria-expanded={expanded}
        data-testid="workbench-launch-form-toggle"
        onClick={() => setExpanded((prev) => !prev)}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: '10px 14px',
          background: token.colorFillQuaternary,
          border: 'none',
          borderBottom: expanded ? `1px solid ${token.colorBorderSecondary}` : 'none',
          cursor: 'pointer',
          textAlign: 'left',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            minWidth: 0,
            flexWrap: 'wrap',
          }}
        >
          <FormOutlined
            style={{ color: token.colorPrimary, fontSize: 15, flexShrink: 0 }}
            aria-hidden
          />
          <Text strong style={{ fontSize: 13, color: token.colorTextHeading }}>
            {formTitle}
          </Text>
          {schemaVersion !== null ? (
            <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>
              v{schemaVersion}
            </Tag>
          ) : null}
          {requiredCount > 0 ? (
            <Tag color="blue" style={{ marginInlineEnd: 0, fontSize: 11 }}>
              {copy.requiredSummary(requiredCount)}
            </Tag>
          ) : null}
          {restoredFromStorage ? (
            <Tag
              icon={<HistoryOutlined />}
              color="default"
              style={{ marginInlineEnd: 0, fontSize: 11 }}
            >
              {copy.restoredBadge}
            </Tag>
          ) : null}
        </div>

        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            fontSize: 12,
            color: token.colorTextSecondary,
            flexShrink: 0,
          }}
        >
          <span>{expanded ? copy.collapse : copy.expand}</span>
          {expanded ? <UpOutlined aria-hidden /> : <DownOutlined aria-hidden />}
        </span>
      </button>

      {expanded ? (
        <div style={{ padding: '12px 14px 14px' }}>
          {schema.description ? (
            <div
              style={{
                marginBottom: 12,
                fontSize: 12,
                lineHeight: 1.5,
                color: token.colorTextSecondary,
              }}
            >
              {schema.description}
            </div>
          ) : null}

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: '12px 14px',
              alignItems: 'start',
            }}
          >
            {schema.fields.map((field) => {
              const val = values[field.key];
              const errMsg = fieldErrors[field.key];
              const fullSpan =
                field.kind === 'textarea' ||
                (field.kind === 'multi_select' && (field.options?.length ?? 0) > 3);

              return (
                <div
                  key={field.key}
                  data-testid={`launch-form-field-${field.key}`}
                  style={{
                    gridColumn: fullSpan ? '1 / -1' : undefined,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                    <Text strong style={{ fontSize: 12, color: token.colorText }}>
                      {field.required ? (
                        <span
                          style={{ color: token.colorError, marginRight: 3 }}
                          aria-hidden="true"
                        >
                          *
                        </span>
                      ) : null}
                      {field.label}
                    </Text>
                    {!field.required ? (
                      <Text type="secondary" style={{ fontSize: 11 }}>
                        ({copy.optionalTag})
                      </Text>
                    ) : null}
                  </div>

                  {field.description ? (
                    <Text
                      type="secondary"
                      style={{ fontSize: 11, lineHeight: 1.4, marginBottom: 2 }}
                    >
                      {field.description}
                    </Text>
                  ) : null}

                  {field.kind === 'text' ? (
                    <Input
                      value={typeof val === 'string' ? val : ''}
                      disabled={disabled}
                      allowClear
                      status={errMsg ? 'error' : undefined}
                      placeholder={field.placeholder || copy.textPlaceholder}
                      onChange={(e) => updateField(field.key, e.target.value)}
                    />
                  ) : null}

                  {field.kind === 'textarea' ? (
                    <Input.TextArea
                      value={typeof val === 'string' ? val : ''}
                      disabled={disabled}
                      autoSize={{ minRows: 2, maxRows: 5 }}
                      status={errMsg ? 'error' : undefined}
                      placeholder={field.placeholder || copy.textPlaceholder}
                      onChange={(e) => updateField(field.key, e.target.value)}
                    />
                  ) : null}

                  {field.kind === 'number' ? (
                    <InputNumber
                      value={typeof val === 'number' && Number.isFinite(val) ? val : null}
                      disabled={disabled}
                      min={field.min}
                      max={field.max}
                      status={errMsg ? 'error' : undefined}
                      placeholder={field.placeholder || copy.numberPlaceholder}
                      style={{ width: '100%' }}
                      onChange={(num) =>
                        updateField(
                          field.key,
                          typeof num === 'number' && Number.isFinite(num) ? num : undefined,
                        )
                      }
                    />
                  ) : null}

                  {field.kind === 'boolean' ? (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        minHeight: 32,
                      }}
                    >
                      <Switch
                        checked={Boolean(val)}
                        disabled={disabled}
                        checkedChildren={copy.yesLabel}
                        unCheckedChildren={copy.noLabel}
                        onChange={(checked) => updateField(field.key, checked)}
                      />
                      <Text style={{ fontSize: 12, color: token.colorTextSecondary }}>
                        {val ? copy.yesLabel : copy.noLabel}
                      </Text>
                    </div>
                  ) : null}

                  {field.kind === 'date' ? (
                    <DatePicker
                      value={toSafeDayjs(val)}
                      disabled={disabled}
                      format="YYYY-MM-DD"
                      status={errMsg ? 'error' : undefined}
                      placeholder={field.placeholder || copy.datePlaceholder}
                      style={{ width: '100%' }}
                      onChange={(_, dateStr) =>
                        updateField(
                          field.key,
                          typeof dateStr === 'string' ? dateStr : '',
                        )
                      }
                    />
                  ) : null}

                  {field.kind === 'datetime' ? (
                    <DatePicker
                      showTime
                      value={toSafeDayjs(val)}
                      disabled={disabled}
                      format="YYYY-MM-DD HH:mm:ss"
                      status={errMsg ? 'error' : undefined}
                      placeholder={field.placeholder || copy.datetimePlaceholder}
                      style={{ width: '100%' }}
                      onChange={(_, dateStr) =>
                        updateField(
                          field.key,
                          typeof dateStr === 'string' ? dateStr : '',
                        )
                      }
                    />
                  ) : null}

                  {field.kind === 'single_select' ? (
                    <Select
                      value={typeof val === 'string' && val ? val : undefined}
                      disabled={disabled}
                      allowClear={!field.required}
                      showSearch
                      optionFilterProp="label"
                      status={errMsg ? 'error' : undefined}
                      placeholder={field.placeholder || copy.selectPlaceholder}
                      style={{ width: '100%' }}
                      options={(field.options ?? []).map((opt) => ({
                        value: opt.value,
                        label: opt.label,
                        description: opt.description,
                      }))}
                      optionRender={(opt) => (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                          <span style={{ fontSize: 13 }}>{opt.data.label}</span>
                          {opt.data.description ? (
                            <span
                              style={{
                                fontSize: 11,
                                color: token.colorTextSecondary,
                                whiteSpace: 'normal',
                              }}
                            >
                              {opt.data.description}
                            </span>
                          ) : null}
                        </div>
                      )}
                      onChange={(nextVal) =>
                        updateField(
                          field.key,
                          typeof nextVal === 'string' ? nextVal : undefined,
                        )
                      }
                    />
                  ) : null}

                  {field.kind === 'multi_select' ? (
                    <Select
                      mode="multiple"
                      value={Array.isArray(val) ? (val as string[]) : []}
                      disabled={disabled}
                      allowClear
                      showSearch
                      optionFilterProp="label"
                      status={errMsg ? 'error' : undefined}
                      placeholder={field.placeholder || copy.multiSelectPlaceholder}
                      style={{ width: '100%' }}
                      options={(field.options ?? []).map((opt) => ({
                        value: opt.value,
                        label: opt.label,
                        description: opt.description,
                      }))}
                      optionRender={(opt) => (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                          <span style={{ fontSize: 13 }}>{opt.data.label}</span>
                          {opt.data.description ? (
                            <span
                              style={{
                                fontSize: 11,
                                color: token.colorTextSecondary,
                                whiteSpace: 'normal',
                              }}
                            >
                              {opt.data.description}
                            </span>
                          ) : null}
                        </div>
                      )}
                      onChange={(nextVals) =>
                        updateField(
                          field.key,
                          Array.isArray(nextVals) ? nextVals : [],
                        )
                      }
                    />
                  ) : null}

                  {errMsg ? (
                    <div
                      role="alert"
                      style={{ fontSize: 12, color: token.colorError, lineHeight: 1.4 }}
                    >
                      {errMsg}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>

          {/* 底部操作条 */}
          <div
            style={{
              marginTop: 14,
              paddingTop: 10,
              borderTop: `1px solid ${token.colorBorderSecondary}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Button
                type="text"
                size="small"
                icon={<UndoOutlined />}
                disabled={disabled}
                data-testid="workbench-launch-form-reset"
                onClick={handleResetDefaults}
              >
                {copy.resetDefaults}
              </Button>
              <Text type="secondary" style={{ fontSize: 11 }}>
                {copy.memoryHint}
              </Text>
            </div>

            <Button
              type="primary"
              size="small"
              icon={<ThunderboltOutlined />}
              disabled={disabled}
              data-testid="workbench-launch-form-fill"
              onClick={handleGeneratePrompt}
            >
              {copy.generateAndFill}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
