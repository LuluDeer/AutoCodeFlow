/**
 * 编排图作者流：添加节点 / 添加边 / 启动运行。
 *
 * 契约：
 *  · 三张表单分别调用真实写面 POST /orchestration-graphs/:id/nodes|edges|runs，
 *    请求体取生成 schema（字段名见 graphAuthoringForm.ts），不造字段；
 *  · 不做乐观更新：成功 = 2xx → 关闭对话框 → 页面重拉图 / run 列表；
 *  · 失败保留全部输入，错误在表单内 role=alert 展示（区分 400/403/404/409 并带
 *    服务端 errorCode 词条），可修改后重试；
 *  · 提交中禁用输入与重复提交（state + in-flight ref 双闸）；Esc / 取消走
 *    ModalDialog 的 dialogFocus 层栈，只关本层；
 *  · 空图仍显示三个入口：启动运行在节点数 = 0 时由校验明确拒绝，不静默隐藏。
 */
import { useEffect, useId, useImperativeHandle, useRef, useState } from 'react';
import type { KeyboardEvent, Ref, RefObject } from 'react';
import type { TFunction } from 'i18next';
import type { GraphNode, RunDto } from '../api';
import { getOrchestrationApi, httpStatus, resolveErrorText, useT } from '../view';
import { ModalDialog } from './Ui';
import GraphAuthoringField from './GraphAuthoringField';
import {
  JOIN_POLICIES,
  NODE_TYPES,
  createEmptyEdgeFormValues,
  createEmptyNodeFormValues,
  createEmptyRunFormValues,
  duplicateNodeKeyError,
  nodeTypeSupportsJoin,
  validateEdgeForm,
  validateNodeForm,
  validateRunForm,
  type EdgeFieldErrors,
  type EdgeFieldName,
  type EdgeFormValues,
  type NodeFieldErrors,
  type NodeFieldName,
  type NodeFormValues,
  type RunFieldErrors,
  type RunFieldName,
  type RunFormValues,
} from './graphAuthoringForm';
import '../graph-authoring.css';

type AuthoringDialog = 'node' | 'edge' | 'run';

interface GraphAuthoringProps {
  graphId: string;
  graphVersion: number;
  nodes: readonly GraphNode[];
  /** 写成功后的读模型重拉（图 + run 列表）；不做乐观更新。 */
  onChanged: () => void;
  /** run 启动成功：页面切到新 run 并重拉 trace。 */
  onRunStarted?: (created: RunDto) => void;
  /** React 19 把 ref 当普通 prop：页面空图 CTA 用 openAddNode 打开同一张作者表单。 */
  ref?: Ref<GraphAuthoringHandle>;
}

export interface GraphAuthoringHandle {
  /** 打开「添加节点」作者表单（空图 CTA 的入口）。 */
  openAddNode: () => void;
}

function nodeKindLabel(t: TFunction, kind: GraphNode['nodeType']): string {
  switch (kind) {
    case 'agent_run':
      return t('orch.node.kind.agent_run');
    case 'employee_node':
      return t('orch.node.kind.employee_node');
    case 'human_approval':
      return t('orch.node.kind.human_approval');
    case 'script':
      return t('orch.node.kind.script');
    case 'sop':
      return t('orch.node.kind.sop');
    case 'wait_event':
      return t('orch.node.kind.wait_event');
    case 'merge_decision':
      return t('orch.node.kind.merge_decision');
  }
}

function nodeTypeOptions(t: TFunction): { value: string; label: string }[] {
  return [
    { value: '', label: t('orch.authoring.node.nodeType.placeholder') },
    ...NODE_TYPES.map((value) => ({ value, label: nodeKindLabel(t, value) })),
  ];
}

function joinPolicyOptions(t: TFunction): { value: string; label: string }[] {
  const labelOf: Record<(typeof JOIN_POLICIES)[number], string> = {
    all: t('orch.node.join.all'),
    any: t('orch.node.join.any'),
    brain: t('orch.node.join.brain'),
  };
  return [
    { value: '', label: t('orch.authoring.node.joinPolicy.placeholder') },
    ...JOIN_POLICIES.map((value) => ({ value, label: labelOf[value] })),
  ];
}

function authoringErrorText(err: unknown, t: TFunction, fallback: string): string {
  const status = httpStatus(err);
  const statusMessage =
    status === 403
      ? t('orch.authoring.error.forbidden')
      : status === 404
        ? t('orch.authoring.error.notFound')
        : status === 409
          ? t('orch.authoring.error.conflict')
          : status === 400
            ? t('orch.authoring.error.badRequest')
            : undefined;
  return resolveErrorText(err, { statusMessage, fallback });
}

/** 提交键 Enter：textarea 换行、按钮走原生点击；其余控件触发提交。 */
function isSubmitEnter(event: KeyboardEvent<HTMLFormElement>): boolean {
  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return false;
  const target = event.target as HTMLElement;
  return target.tagName !== 'TEXTAREA' && target.tagName !== 'BUTTON';
}

function FormAlert({
  errorRef,
  testId,
  text,
}: {
  errorRef: RefObject<HTMLDivElement | null>;
  testId: string;
  text: string;
}) {
  return (
    <div
      ref={errorRef}
      tabIndex={-1}
      className="acf-orch-authoring-form__error"
      role="alert"
      data-testid={testId}
    >
      {text}
    </div>
  );
}

interface DialogProps {
  graphId: string;
  onClose: () => void;
}

// ── 添加节点 ───────────────────────────────────────────────────────────────

function AddNodeDialog({
  graphId,
  nodes,
  onClose,
  onDone,
}: DialogProps & { nodes: readonly GraphNode[]; onDone: () => void }) {
  const t = useT();
  const formId = useId();
  const errorRef = useRef<HTMLDivElement | null>(null);
  const inFlight = useRef(false);
  const [values, setValues] = useState<NodeFormValues>(createEmptyNodeFormValues);
  const [fieldErrors, setFieldErrors] = useState<NodeFieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const existingNodeKeys = nodes.map((node) => node.nodeKey);

  useEffect(() => {
    if (formError) errorRef.current?.focus();
  }, [formError]);

  // 从空图 CTA 进来时页面可能已滚到别处：把作者表单的首个输入滚进视区并聚焦
  // （焦点本身由 ModalDialog 的 initialFocusSelector 先给到同一个 input）。
  useEffect(() => {
    const input = document.getElementById(`${formId}-node-key`);
    if (!input) return;
    input.scrollIntoView?.({ block: 'center' });
    input.focus();
  }, [formId]);

  const close = () => {
    if (submitting) return;
    onClose();
  };

  const updateField = (field: NodeFieldName, value: string) => {
    setValues((prev) => {
      if (field !== 'nodeType') return { ...prev, [field]: value };
      const nextType = value as NodeFormValues['nodeType'];
      return {
        ...prev,
        nodeType: nextType,
        joinPolicy: nodeTypeSupportsJoin(nextType) ? prev.joinPolicy : '',
      };
    });
    setFieldErrors((prev) => {
      if (field === 'nodeKey') {
        const duplicate = duplicateNodeKeyError(value, existingNodeKeys, t);
        if (duplicate) return { ...prev, nodeKey: duplicate };
      }
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
    setFormError(null);
  };

  const submit = async () => {
    if (inFlight.current) return;
    const { errors, payload } = validateNodeForm(values, t, { existingNodeKeys });
    if (!payload || Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      setFormError(Object.values(errors).filter(Boolean).join(' '));
      return;
    }
    setFieldErrors({});
    setFormError(null);
    inFlight.current = true;
    setSubmitting(true);
    try {
      const api = await getOrchestrationApi();
      await api.addGraphNode(graphId, payload);
      inFlight.current = false;
      setSubmitting(false);
      onDone();
    } catch (err: unknown) {
      inFlight.current = false;
      setSubmitting(false);
      setFormError(authoringErrorText(err, t, t('orch.authoring.node.error.fallback')));
    }
  };

  const id = (name: string) => `${formId}-${name}`;

  return (
    <ModalDialog
      open
      title={t('orch.authoring.node.title')}
      onClose={close}
      onConfirm={() => void submit()}
      confirmLabel={t('orch.authoring.node.submit')}
      cancelLabel={t('orch.authoring.cancel')}
      closeLabel={t('orch.dialog.close')}
      busy={submitting}
      testId="orch-add-node-dialog"
      initialFocusSelector="input, select, textarea"
    >
      <form
        className="acf-orch-authoring-form"
        data-testid="orch-add-node-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        onKeyDown={(event) => {
          if (!isSubmitEnter(event)) return;
          event.preventDefault();
          void submit();
        }}
      >
        {formError ? (
          <FormAlert errorRef={errorRef} testId="orch-add-node-error" text={formError} />
        ) : null}
        <p className="acf-orch-field__hint">{t('orch.authoring.node.hint')}</p>
        <GraphAuthoringField
          id={id('node-key')}
          label={t('orch.authoring.node.nodeKey.label')}
          hint={t('orch.authoring.node.nodeKey.hint')}
          error={fieldErrors.nodeKey}
          testId="orch-authoring-node-key"
          errorTestId="orch-authoring-node-key-error"
          value={values.nodeKey}
          onChange={(value) => updateField('nodeKey', value)}
          disabled={submitting}
          placeholder={t('orch.authoring.node.nodeKey.placeholder')}
          required
        />
        <div className="acf-orch-authoring-form__grid">
          <GraphAuthoringField
            id={id('node-type')}
            label={t('orch.authoring.node.nodeType.label')}
            hint={t('orch.authoring.node.nodeType.hint')}
            error={fieldErrors.nodeType}
            testId="orch-authoring-node-type"
            errorTestId="orch-authoring-node-type-error"
            value={values.nodeType}
            onChange={(value) => updateField('nodeType', value)}
            disabled={submitting}
            variant="select"
            options={nodeTypeOptions(t)}
            required
          />
          <GraphAuthoringField
            id={id('join-policy')}
            label={t('orch.authoring.node.joinPolicy.label')}
            hint={t('orch.authoring.node.joinPolicy.hint')}
            error={fieldErrors.joinPolicy}
            testId="orch-authoring-node-join-policy"
            errorTestId="orch-authoring-node-join-policy-error"
            value={values.joinPolicy}
            onChange={(value) => updateField('joinPolicy', value)}
            disabled={submitting || !nodeTypeSupportsJoin(values.nodeType)}
            variant="select"
            options={joinPolicyOptions(t)}
          />
        </div>
        <GraphAuthoringField
          id={id('config')}
          label={t('orch.authoring.node.config.label')}
          hint={t('orch.authoring.node.config.hint')}
          error={fieldErrors.config}
          testId="orch-authoring-node-config"
          errorTestId="orch-authoring-node-config-error"
          value={values.config}
          onChange={(value) => updateField('config', value)}
          disabled={submitting}
          variant="textarea"
          rows={3}
        />
        <div className="acf-orch-authoring-form__grid">
          <GraphAuthoringField
            id={id('sla-ms')}
            label={t('orch.authoring.node.slaMs.label')}
            hint={t('orch.authoring.node.slaMs.hint')}
            error={fieldErrors.slaMs}
            testId="orch-authoring-node-sla-ms"
            errorTestId="orch-authoring-node-sla-ms-error"
            value={values.slaMs}
            onChange={(value) => updateField('slaMs', value)}
            disabled={submitting}
            variant="number"
            inputMode="numeric"
            min={1}
            step={1}
          />
          <GraphAuthoringField
            id={id('max-attempts')}
            label={t('orch.authoring.node.maxAttempts.label')}
            hint={t('orch.authoring.node.maxAttempts.hint')}
            error={fieldErrors.maxAttempts}
            testId="orch-authoring-node-max-attempts"
            errorTestId="orch-authoring-node-max-attempts-error"
            value={values.maxAttempts}
            onChange={(value) => updateField('maxAttempts', value)}
            disabled={submitting}
            variant="number"
            inputMode="numeric"
            min={1}
            max={5}
            step={1}
          />
        </div>
      </form>
    </ModalDialog>
  );
}

// ── 添加边 ─────────────────────────────────────────────────────────────────

function AddEdgeDialog({
  graphId,
  nodes,
  onClose,
  onDone,
}: DialogProps & { nodes: readonly GraphNode[]; onDone: () => void }) {
  const t = useT();
  const formId = useId();
  const errorRef = useRef<HTMLDivElement | null>(null);
  const inFlight = useRef(false);
  const [values, setValues] = useState<EdgeFormValues>(createEmptyEdgeFormValues);
  const [fieldErrors, setFieldErrors] = useState<EdgeFieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const emptyGraph = nodes.length === 0;

  useEffect(() => {
    if (formError) errorRef.current?.focus();
  }, [formError]);

  const close = () => {
    if (submitting) return;
    onClose();
  };

  const updateField = (field: EdgeFieldName, value: string) => {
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
    if (inFlight.current) return;
    if (emptyGraph) {
      setFieldErrors({});
      setFormError(t('orch.authoring.edge.emptyNodes'));
      return;
    }
    const { errors, payload } = validateEdgeForm(values, t);
    if (!payload || Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      setFormError(Object.values(errors).filter(Boolean).join(' '));
      return;
    }
    setFieldErrors({});
    setFormError(null);
    inFlight.current = true;
    setSubmitting(true);
    try {
      const api = await getOrchestrationApi();
      await api.addGraphEdge(graphId, payload);
      inFlight.current = false;
      setSubmitting(false);
      onDone();
    } catch (err: unknown) {
      inFlight.current = false;
      setSubmitting(false);
      setFormError(authoringErrorText(err, t, t('orch.authoring.edge.error.fallback')));
    }
  };

  const id = (name: string) => `${formId}-${name}`;
  const nodeOptions = nodes.map((node) => ({
    value: node.id,
    label: `${node.nodeKey} · ${nodeKindLabel(t, node.nodeType)}`,
  }));

  return (
    <ModalDialog
      open
      title={t('orch.authoring.edge.title')}
      onClose={close}
      onConfirm={() => void submit()}
      confirmLabel={t('orch.authoring.edge.submit')}
      cancelLabel={t('orch.authoring.cancel')}
      closeLabel={t('orch.dialog.close')}
      busy={submitting}
      testId="orch-add-edge-dialog"
      initialFocusSelector="select, input, textarea"
    >
      <form
        className="acf-orch-authoring-form"
        data-testid="orch-add-edge-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        onKeyDown={(event) => {
          if (!isSubmitEnter(event)) return;
          event.preventDefault();
          void submit();
        }}
      >
        {formError ? (
          <FormAlert errorRef={errorRef} testId="orch-add-edge-error" text={formError} />
        ) : null}
        {emptyGraph ? (
          <p className="acf-orch-authoring-form__notice" role="status" data-testid="orch-add-edge-empty">
            {t('orch.authoring.edge.emptyNodes')}
          </p>
        ) : null}
        <p className="acf-orch-field__hint">{t('orch.authoring.edge.hint')}</p>
        <GraphAuthoringField
          id={id('from')}
          label={t('orch.authoring.edge.from.label')}
          hint={t('orch.authoring.edge.from.hint')}
          error={fieldErrors.fromNodeId}
          testId="orch-authoring-edge-from"
          errorTestId="orch-authoring-edge-from-error"
          value={values.fromNodeId}
          onChange={(value) => updateField('fromNodeId', value)}
          disabled={submitting}
          variant="select"
          options={[
            { value: '', label: t('orch.authoring.edge.from.placeholder') },
            ...nodeOptions,
          ]}
          required
        />
        <GraphAuthoringField
          id={id('to')}
          label={t('orch.authoring.edge.to.label')}
          hint={t('orch.authoring.edge.to.hint')}
          error={fieldErrors.toNodeId}
          testId="orch-authoring-edge-to"
          errorTestId="orch-authoring-edge-to-error"
          value={values.toNodeId}
          onChange={(value) => updateField('toNodeId', value)}
          disabled={submitting}
          variant="select"
          options={[
            { value: '', label: t('orch.authoring.edge.to.placeholder') },
            ...nodeOptions,
          ]}
          required
        />
        <GraphAuthoringField
          id={id('branch-key')}
          label={t('orch.authoring.edge.branchKey.label')}
          hint={t('orch.authoring.edge.branchKey.hint')}
          error={fieldErrors.branchKey}
          testId="orch-authoring-edge-branch-key"
          errorTestId="orch-authoring-edge-branch-key-error"
          value={values.branchKey}
          onChange={(value) => updateField('branchKey', value)}
          disabled={submitting}
        />
        <GraphAuthoringField
          id={id('condition')}
          label={t('orch.authoring.edge.condition.label')}
          hint={t('orch.authoring.edge.condition.hint')}
          error={fieldErrors.condition}
          testId="orch-authoring-edge-condition"
          errorTestId="orch-authoring-edge-condition-error"
          value={values.condition}
          onChange={(value) => updateField('condition', value)}
          disabled={submitting}
          variant="textarea"
          rows={3}
        />
      </form>
    </ModalDialog>
  );
}

// ── 启动运行 ───────────────────────────────────────────────────────────────

function StartRunDialog({
  graphId,
  graphVersion,
  nodes,
  onClose,
  onDone,
}: DialogProps & {
  graphVersion: number;
  nodes: readonly GraphNode[];
  onDone: (created: RunDto) => void;
}) {
  const t = useT();
  const formId = useId();
  const errorRef = useRef<HTMLDivElement | null>(null);
  const inFlight = useRef(false);
  const [values, setValues] = useState<RunFormValues>(() => createEmptyRunFormValues(graphVersion));
  const [fieldErrors, setFieldErrors] = useState<RunFieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const emptyGraph = nodes.length === 0;

  useEffect(() => {
    if (formError) errorRef.current?.focus();
  }, [formError]);

  const close = () => {
    if (submitting) return;
    onClose();
  };

  const updateField = (field: RunFieldName, value: string) => {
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
    if (inFlight.current) return;
    if (emptyGraph) {
      setFieldErrors({});
      setFormError(t('orch.authoring.run.emptyGraph'));
      return;
    }
    const { errors, payload } = validateRunForm(values, t);
    if (!payload || Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      setFormError(Object.values(errors).filter(Boolean).join(' '));
      return;
    }
    setFieldErrors({});
    setFormError(null);
    inFlight.current = true;
    setSubmitting(true);
    try {
      const api = await getOrchestrationApi();
      const created = await api.startGraphRun(graphId, payload);
      inFlight.current = false;
      setSubmitting(false);
      onDone(created);
    } catch (err: unknown) {
      inFlight.current = false;
      setSubmitting(false);
      setFormError(authoringErrorText(err, t, t('orch.authoring.run.error.fallback')));
    }
  };

  const id = (name: string) => `${formId}-${name}`;

  return (
    <ModalDialog
      open
      title={t('orch.authoring.run.title')}
      onClose={close}
      onConfirm={() => void submit()}
      confirmLabel={t('orch.authoring.run.submit')}
      cancelLabel={t('orch.authoring.cancel')}
      closeLabel={t('orch.dialog.close')}
      busy={submitting}
      testId="orch-start-run-dialog"
      initialFocusSelector="input, select, textarea"
    >
      <form
        className="acf-orch-authoring-form"
        data-testid="orch-start-run-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        onKeyDown={(event) => {
          if (!isSubmitEnter(event)) return;
          event.preventDefault();
          void submit();
        }}
      >
        {formError ? (
          <FormAlert errorRef={errorRef} testId="orch-start-run-error" text={formError} />
        ) : null}
        {emptyGraph ? (
          <p className="acf-orch-authoring-form__notice" role="status" data-testid="orch-start-run-empty">
            {t('orch.authoring.run.emptyGraph')}
          </p>
        ) : null}
        <p className="acf-orch-field__hint">{t('orch.authoring.run.hint')}</p>
        <div className="acf-orch-authoring-form__grid">
          <GraphAuthoringField
            id={id('graph-version')}
            label={t('orch.authoring.run.graphVersion.label')}
            hint={t('orch.authoring.run.graphVersion.hint')}
            error={fieldErrors.graphVersion}
            testId="orch-authoring-run-version"
            errorTestId="orch-authoring-run-version-error"
            value={values.graphVersion}
            onChange={(value) => updateField('graphVersion', value)}
            disabled={submitting}
            variant="number"
            inputMode="numeric"
            min={1}
            step={1}
            required
          />
          <GraphAuthoringField
            id={id('idempotency-key')}
            label={t('orch.authoring.run.idempotencyKey.label')}
            hint={t('orch.authoring.run.idempotencyKey.hint')}
            error={fieldErrors.idempotencyKey}
            testId="orch-authoring-run-idempotency-key"
            errorTestId="orch-authoring-run-idempotency-key-error"
            value={values.idempotencyKey}
            onChange={(value) => updateField('idempotencyKey', value)}
            disabled={submitting}
            placeholder={t('orch.authoring.run.idempotencyKey.placeholder')}
            required
          />
        </div>
        <GraphAuthoringField
          id={id('root-work-item-id')}
          label={t('orch.authoring.run.rootWorkItemId.label')}
          hint={t('orch.authoring.run.rootWorkItemId.hint')}
          error={fieldErrors.rootWorkItemId}
          testId="orch-authoring-run-root-work-item-id"
          errorTestId="orch-authoring-run-root-work-item-id-error"
          value={values.rootWorkItemId}
          onChange={(value) => updateField('rootWorkItemId', value)}
          disabled={submitting}
          placeholder={t('orch.authoring.run.rootWorkItemId.placeholder')}
          required
        />
        <GraphAuthoringField
          id={id('trace-id')}
          label={t('orch.authoring.run.traceId.label')}
          hint={t('orch.authoring.run.traceId.hint')}
          error={fieldErrors.traceId}
          testId="orch-authoring-run-trace-id"
          errorTestId="orch-authoring-run-trace-id-error"
          value={values.traceId}
          onChange={(value) => updateField('traceId', value)}
          disabled={submitting}
        />
        <GraphAuthoringField
          id={id('context-snapshot')}
          label={t('orch.authoring.run.contextSnapshot.label')}
          hint={t('orch.authoring.run.contextSnapshot.hint')}
          error={fieldErrors.contextSnapshot}
          testId="orch-authoring-run-context-snapshot"
          errorTestId="orch-authoring-run-context-snapshot-error"
          value={values.contextSnapshot}
          onChange={(value) => updateField('contextSnapshot', value)}
          disabled={submitting}
          variant="textarea"
          rows={3}
        />
      </form>
    </ModalDialog>
  );
}

// ── 入口工具条 ─────────────────────────────────────────────────────────────

export default function GraphAuthoring({
  graphId,
  graphVersion,
  nodes,
  onChanged,
  onRunStarted,
  ref,
}: GraphAuthoringProps) {
  const t = useT();
  const [dialog, setDialog] = useState<AuthoringDialog | null>(null);
  useImperativeHandle(ref, () => ({ openAddNode: () => setDialog('node') }), []);

  const close = () => setDialog(null);
  const handleDone = () => {
    setDialog(null);
    onChanged();
  };
  const handleRunDone = (created: RunDto) => {
    setDialog(null);
    onChanged();
    onRunStarted?.(created);
  };

  return (
    <>
      <div
        className="acf-orch-authoring acf-orch-actions"
        role="group"
        aria-label={t('orch.authoring.toolbar')}
      >
        <button
          type="button"
          className="acf-btn"
          data-testid="orch-add-node-open"
          onClick={() => setDialog('node')}
        >
          {t('orch.authoring.addNode')}
        </button>
        <button
          type="button"
          className="acf-btn"
          data-testid="orch-add-edge-open"
          onClick={() => setDialog('edge')}
        >
          {t('orch.authoring.addEdge')}
        </button>
        <button
          type="button"
          className="acf-btn acf-btn--primary"
          data-testid="orch-start-run-open"
          onClick={() => setDialog('run')}
        >
          {t('orch.authoring.startRun')}
        </button>
      </div>
      {dialog === 'node' ? (
        <AddNodeDialog graphId={graphId} nodes={nodes} onClose={close} onDone={handleDone} />
      ) : null}
      {dialog === 'edge' ? (
        <AddEdgeDialog
          graphId={graphId}
          nodes={nodes}
          onClose={close}
          onDone={handleDone}
        />
      ) : null}
      {dialog === 'run' ? (
        <StartRunDialog
          graphId={graphId}
          graphVersion={graphVersion}
          nodes={nodes}
          onClose={close}
          onDone={handleRunDone}
        />
      ) : null}
    </>
  );
}
