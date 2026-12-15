/** 建行表单字段组：字段顺序、文案与 testid 契约集中在这里。 */
import type { TFunction } from 'i18next';
import NodeRunCreateField from './NodeRunCreateField';
import {
  MAX_ATTEMPT,
  type FieldErrors,
  type FieldName,
  type NodeRunCreateFormValues,
} from './nodeRunCreateForm';

interface NodeRunCreateFieldsProps {
  idPrefix: string;
  values: NodeRunCreateFormValues;
  errors: FieldErrors;
  disabled: boolean;
  onChange: (field: FieldName, value: string) => void;
  t: TFunction;
}

export default function NodeRunCreateFields({
  idPrefix,
  values,
  errors,
  disabled,
  onChange,
  t,
}: NodeRunCreateFieldsProps) {
  const id = (name: string) => `${idPrefix}-${name}`;
  const field = (name: FieldName, value: string) => onChange(name, value);

  return (
    <>
      <NodeRunCreateField
        id={id('nodeKey')}
        label={t('orch.nodeRunCreate.nodeKey.label')}
        hint={t('orch.nodeRunCreate.nodeKey.hint')}
        error={errors.nodeKey}
        testId="orch-node-run-create-node-key"
        errorTestId="orch-node-run-create-node-key-error"
        value={values.nodeKey}
        onChange={(value) => field('nodeKey', value)}
        disabled={disabled}
        placeholder={t('orch.nodeRunCreate.nodeKey.placeholder')}
        autoFocus
        required
      />

      <div className="acf-orch-node-run-form__grid">
        <NodeRunCreateField
          id={id('attempt')}
          label={t('orch.nodeRunCreate.attempt.label')}
          hint={t('orch.nodeRunCreate.attempt.hint')}
          error={errors.attempt}
          testId="orch-node-run-create-attempt"
          errorTestId="orch-node-run-create-attempt-error"
          value={values.attempt}
          onChange={(value) => field('attempt', value)}
          disabled={disabled}
          variant="number"
          inputMode="numeric"
          min={1}
          max={MAX_ATTEMPT}
          step={1}
          ariaRequired
        />
        <NodeRunCreateField
          id={id('idempotencyKey')}
          label={t('orch.nodeRunCreate.idempotencyKey.label')}
          hint={t('orch.nodeRunCreate.idempotencyKey.hint')}
          error={errors.idempotencyKey}
          testId="orch-node-run-create-idempotency-key"
          errorTestId="orch-node-run-create-idempotency-key-error"
          value={values.idempotencyKey}
          onChange={(value) => field('idempotencyKey', value)}
          disabled={disabled}
        />
      </div>

      <NodeRunCreateField
        id={id('assignedEmployeeId')}
        label={t('orch.nodeRunCreate.assignedEmployeeId.label')}
        hint={t('orch.nodeRunCreate.assignedEmployeeId.hint')}
        error={errors.assignedEmployeeId}
        testId="orch-node-run-create-assigned-employee"
        errorTestId="orch-node-run-create-assigned-employee-error"
        value={values.assignedEmployeeId}
        onChange={(value) => field('assignedEmployeeId', value)}
        disabled={disabled}
      />

      <div className="acf-orch-node-run-form__grid">
        <NodeRunCreateField
          id={id('assignedCloneId')}
          label={t('orch.nodeRunCreate.assignedCloneId.label')}
          hint={t('orch.nodeRunCreate.assignedCloneId.hint')}
          error={errors.assignedCloneId}
          testId="orch-node-run-create-assigned-clone"
          errorTestId="orch-node-run-create-assigned-clone-error"
          value={values.assignedCloneId}
          onChange={(value) => field('assignedCloneId', value)}
          disabled={disabled}
        />
        <NodeRunCreateField
          id={id('budgetAllocationId')}
          label={t('orch.nodeRunCreate.budgetAllocationId.label')}
          hint={t('orch.nodeRunCreate.budgetAllocationId.hint')}
          error={errors.budgetAllocationId}
          testId="orch-node-run-create-budget-allocation"
          errorTestId="orch-node-run-create-budget-allocation-error"
          value={values.budgetAllocationId}
          onChange={(value) => field('budgetAllocationId', value)}
          disabled={disabled}
        />
      </div>

      <NodeRunCreateField
        id={id('inputSnapshot')}
        label={t('orch.nodeRunCreate.inputSnapshot.label')}
        hint={t('orch.nodeRunCreate.inputSnapshot.hint')}
        error={errors.inputSnapshot}
        testId="orch-node-run-create-input-snapshot"
        errorTestId="orch-node-run-create-input-snapshot-error"
        value={values.inputSnapshot}
        onChange={(value) => field('inputSnapshot', value)}
        disabled={disabled}
        variant="textarea"
        rows={4}
      />
    </>
  );
}
