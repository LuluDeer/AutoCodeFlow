/**
 * 非根 node_run 建行入口：抽屉 / 运行面板里的「新建节点实例」按钮 + 表单对话框。
 *
 * 契约：
 *  · 提交真实调用 POST /orchestration-runs/:id/node-runs（api.createNodeRun），
 *    请求体取生成 schema CreateOrchestrationNodeRunDto；
 *  · 不做乐观更新：成功 = 服务端 2xx → 关闭表单并交由页面重拉 run 详情 / 节点实例；
 *  · 失败保留全部输入，错误在表单内 role=alert 展示（区分 403/404/409/400 并带服务端文案）；
 *  · 提交中禁用重复提交；Esc / 取消走 ModalDialog 的 dialogFocus 层栈，只关本层。
 *
 * 表单字段/校验分别拆在同目录的 NodeRunCreateFields / NodeRunCreateField /
 * nodeRunCreateForm，保持本组件只负责状态、提交与对话框生命周期。
 */
import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { getOrchestrationApi, httpStatus, resolveErrorText, useT } from '../view';
import { ModalDialog } from './Ui';
import NodeRunCreateFields from './NodeRunCreateFields';
import {
  createEmptyFormValues,
  validateNodeRunCreateForm,
  type FieldErrors,
  type FieldName,
  type NodeRunCreateFormValues,
} from './nodeRunCreateForm';
import '../node-run-create.css';

interface NodeRunCreateProps {
  runId: string;
  /** 节点抽屉打开时预填当前节点 nodeKey；运行面板入口留空由用户输入。 */
  defaultNodeKey?: string;
  /** 建行成功后的读模型重拉（run 详情 / 节点实例列表）；不做乐观更新。 */
  onCreated: () => void;
  /** 同一页面可能同时挂载多个入口（抽屉 + 运行面板），用不同 testid 区分。 */
  triggerTestId?: string;
}

export default function NodeRunCreate({
  runId,
  defaultNodeKey,
  onCreated,
  triggerTestId = 'orch-node-run-create-open',
}: NodeRunCreateProps) {
  const t = useT();
  const formId = useId();
  const errorRef = useRef<HTMLDivElement | null>(null);

  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<NodeRunCreateFormValues>(() =>
    createEmptyFormValues(defaultNodeKey),
  );
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (formError) errorRef.current?.focus();
  }, [formError]);

  const resetForm = () => {
    setValues(createEmptyFormValues(defaultNodeKey));
    setFieldErrors({});
    setFormError(null);
  };

  const openForm = () => {
    resetForm();
    setOpen(true);
  };

  const closeForm = () => {
    // 在途提交期间不允许关闭：否则请求落地时表单状态与页面读模型脱节。
    if (submitting) return;
    setOpen(false);
    setFieldErrors({});
    setFormError(null);
  };

  const updateField = (field: FieldName, value: string) => {
    setValues((prev) => ({ ...prev, [field]: value }));
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
    setFormError(null);
  };

  const submit = async () => {
    if (submitting) return;
    const { errors, payload } = validateNodeRunCreateForm(values, t);
    if (!payload || Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      setFormError(Object.values(errors).filter(Boolean).join(' '));
      return;
    }
    setFieldErrors({});
    setFormError(null);
    setSubmitting(true);
    try {
      const api = await getOrchestrationApi();
      await api.createNodeRun(runId, payload);
      setSubmitting(false);
      setOpen(false);
      resetForm();
      onCreated();
    } catch (err: unknown) {
      setSubmitting(false);
      const status = httpStatus(err);
      const statusMessage =
        status === 403
          ? t('orch.nodeRunCreate.error.forbidden')
          : status === 404
            ? t('orch.nodeRunCreate.error.notFound')
            : status === 409
              ? t('orch.nodeRunCreate.error.conflict')
              : status === 400
                ? t('orch.nodeRunCreate.error.badRequest')
                : undefined;
      setFormError(
        resolveErrorText(err, {
          statusMessage,
          fallback: t('orch.nodeRunCreate.error.fallback'),
        }),
      );
    }
  };

  const handleFormKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    const target = event.target as HTMLElement;
    // textarea 的 Enter 是换行；按钮的 Enter 由浏览器按原生点击语义处理。
    if (target.tagName === 'TEXTAREA' || target.tagName === 'BUTTON') return;
    event.preventDefault();
    void submit();
  };

  return (
    <div className="acf-orch-node-run-create">
      <button
        type="button"
        className="acf-btn acf-orch-node-run-create__trigger"
        data-testid={triggerTestId}
        onClick={openForm}
      >
        {t('orch.nodeRunCreate.open')}
      </button>

      <ModalDialog
        open={open}
        title={t('orch.nodeRunCreate.title')}
        onClose={closeForm}
        onConfirm={() => void submit()}
        confirmLabel={t('orch.nodeRunCreate.submit')}
        cancelLabel={t('orch.nodeRunCreate.cancel')}
        closeLabel={t('orch.dialog.close')}
        busy={submitting}
        testId="orch-node-run-create-dialog"
      >
        <form
          className="acf-orch-node-run-form"
          data-testid="orch-node-run-create-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          onKeyDown={handleFormKeyDown}
        >
          {formError ? (
            <div
              ref={errorRef}
              tabIndex={-1}
              className="acf-orch-node-run-form__error"
              role="alert"
              data-testid="orch-node-run-create-error"
            >
              {formError}
            </div>
          ) : null}
          <p className="acf-orch-field__hint">{t('orch.nodeRunCreate.hint')}</p>
          <NodeRunCreateFields
            idPrefix={formId}
            values={values}
            errors={fieldErrors}
            disabled={submitting}
            onChange={updateField}
            t={t}
          />
        </form>
      </ModalDialog>
    </div>
  );
}
