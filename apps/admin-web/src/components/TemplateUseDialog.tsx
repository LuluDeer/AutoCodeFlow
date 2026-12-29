import { useEffect, useMemo, useRef, useState } from 'react';
import { Form, Input, Modal, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { taskTemplatesApi, type TaskTemplate } from '../api/task-templates';
import { queryKeys } from '../api/queries';
import { showApiError } from '../utils/error';
import { message } from '../utils/toast';
import { CONTROL_CHARS_GLOBAL_RE } from '../utils/control-chars';
import ManifestParamsFields from './template-use/ManifestParamsFields';
import RawParamsEditor from './template-use/RawParamsEditor';
import './template-use/template-use-dialog.css';
import {
  buildInstantiateOverlay,
  buildStructuredParamInitialValues,
  buildStructuredParamOverlay,
  normalizeParam,
  readManifestParams,
  readStoredTemplateParams,
  type ManifestParamEntry,
} from './template-use/manifestParams';

/** 与 admin-api `TASK_NAME_MAX_LENGTH` 对齐（DB varchar(255)，按码点计）。 */
const TASK_NAME_MAX_LENGTH = 255;

function localStamp(now: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function defaultTaskName(templateName: string, now: Date = new Date()): string {
  const suffix = `-${localStamp(now)}`;
  const base = templateName.replace(CONTROL_CHARS_GLOBAL_RE, ' ').trim() || 'task';
  const room = Math.max(TASK_NAME_MAX_LENGTH - Array.from(suffix).length, 1);
  const head = Array.from(base).slice(0, room).join('').trim() || 'task';
  return `${head}${suffix}`;
}

interface TemplateUseDialogProps {
  template: TaskTemplate | null;
  onClose: () => void;
  onCreated: (id: string, name: string) => void;
}

/** 「使用模板」：采集任务名 + 清单声明的 params，实例化时以 body overlay 透传。 */
export default function TemplateUseDialog({ template, onClose, onCreated }: TemplateUseDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<{ name: string; params?: Record<string, unknown> }>();
  const [submitting, setSubmitting] = useState(false);
  const [rawParams, setRawParams] = useState('{}');
  const [rawError, setRawError] = useState<string | null>(null);
  const submittingRef = useRef(false);

  const manifestParams = useMemo(() => readManifestParams(template?.config), [template]);
  const entries = useMemo<ManifestParamEntry[]>(() => {
    if (!manifestParams) return [];
    return Object.entries(manifestParams)
      .map(([name, param]) => ({ name, param, type: normalizeParam(name, param) }))
      .filter((entry): entry is ManifestParamEntry => entry.type !== null);
  }, [manifestParams]);
  const useRawEditor = !!manifestParams && entries.length === 0;
  const storedParams = useMemo(
    () => entries.length > 0 ? readStoredTemplateParams(template?.config) : {},
    [entries.length, template],
  );

  // destroyOnHidden + preserve=false：每次打开都重新挂载 Form，默认任务名/参数在
  // 挂载期由 initialValues 带入。弹窗未连接时在 useEffect 里 setFieldsValue 会落空：
  // 输入框内部态不同步，真实浏览器上可见空值（jsdom 按 React prop 直写 DOM，测不出）。
  // 与 TemplateEditModal 同款初始化口径。
  const paramInitialValues = useMemo(
    () => buildStructuredParamInitialValues(entries, storedParams),
    [entries, storedParams],
  );
  const initialValues: { name: string; params?: Record<string, unknown> } = template
    ? { name: defaultTaskName(template.name), params: paramInitialValues }
    : { name: '', params: {} };

  // 原始 JSON 编辑器的文本/错误随模板切换复位；表单默认值走上面的 initialValues。
  useEffect(() => {
    if (!template) return;
    setRawParams('{}');
    setRawError(null);
  }, [template]);

  const close = () => {
    submittingRef.current = false;
    setSubmitting(false);
    form.resetFields();
    onClose();
  };

  const handleCancel = () => {
    if (submittingRef.current) return;
    close();
  };

  const parseRawParams = (): Record<string, unknown> | null => {
    try {
      const parsed: unknown = JSON.parse(rawParams);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setRawError(t('templates.useDialog.rawParamsObject'));
        return null;
      }
      setRawError(null);
      return parsed as Record<string, unknown>;
    } catch {
      setRawError(t('templates.useDialog.rawParamsInvalid'));
      return null;
    }
  };

  const handleConfirm = async () => {
    if (!template || submittingRef.current) return;
    // FORM-IDEM：submittingRef 此前只在 await validateFields() 之后才置位 ⇒
    // 校验在途窗口连点两次会各自通过入口判定、各发一次 instantiate。同步 ref
    // 锁前移到入口（React state 批处理挡不住同一帧连点），与 TaskFormPage 的
    // submitLockRef 同款纪律；外层 try/finally 覆盖所有提前 return，避免永久拒服。
    submittingRef.current = true;
    try {
      let values: { name?: string; params?: Record<string, unknown> };
      try {
        values = await form.validateFields();
      } catch {
        return;
      }
      const name = (values.name ?? '').trim();
      if (!name) return;

      const params = useRawEditor ? parseRawParams() : buildStructuredParamOverlay(
        entries,
        storedParams,
        values.params,
        (paramName) => form.isFieldTouched(['params', paramName]),
      );
      if (!params) return;

      setSubmitting(true);
      try {
        const created = await taskTemplatesApi.instantiate(
          template.id,
          buildInstantiateOverlay(name, params),
        );
        message.success(t('templates.useDialog.created', { name: created.name ?? name }));
        close();
        void queryClient.invalidateQueries({ queryKey: queryKeys.tasks.all });
        onCreated(created.id, created.name ?? name);
      } catch (err: unknown) {
        showApiError(err, t('templates.useDialog.fail'));
      } finally {
        setSubmitting(false);
      }
    } finally {
      submittingRef.current = false;
    }
  };

  return (
    <Modal
      open={template !== null}
      title={t('templates.useDialog.title')}
      okText={t('templates.useDialog.ok')}
      cancelText={t('templates.useDialog.cancel')}
      onOk={() => void handleConfirm()}
      onCancel={handleCancel}
      confirmLoading={submitting}
      okButtonProps={{ loading: submitting, disabled: submitting }}
      cancelButtonProps={{ disabled: submitting }}
      closable={!submitting}
      keyboard={!submitting}
      mask={{ closable: !submitting }}
      destroyOnHidden
      width={560}
    >
      {template && (
        <>
          {/* 只读来源：模板名以次级文本成行展示，不再用空 Form.Item 占一行空控件。 */}
          <div className="tpl-use-dialog-source">
            <Typography.Text type="secondary">
              {t('templates.useDialog.template', { name: template.name })}
            </Typography.Text>
          </div>
          <Form form={form} layout="vertical" preserve={false} initialValues={initialValues}>
            <Form.Item
              name="name"
              label={t('templates.useDialog.name')}
              rules={[{ required: true, whitespace: true, message: t('templates.useDialog.nameRequired') }]}
            >
              <Input
                data-testid="instantiate-name-input"
                placeholder={t('templates.useDialog.namePlaceholder')}
                maxLength={TASK_NAME_MAX_LENGTH}
                autoFocus
              />
            </Form.Item>
            {manifestParams && <ManifestParamsFields entries={entries} />}
          </Form>
          {useRawEditor && (
            <RawParamsEditor
              value={rawParams}
              onChange={(v) => { setRawParams(v); setRawError(null); }}
              entries={entries}
              error={rawError}
            />
          )}
          <span>{t('templates.useDialog.hint')}</span>
        </>
      )}
    </Modal>
  );
}
