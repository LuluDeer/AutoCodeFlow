/** 非根 node_run 建行表单：值形状、校验与请求体构造（纯函数，无 React 依赖）。 */
import type { TFunction } from 'i18next';
import type { CreateNodeRunPayload, RunDto } from '../api';

/** 与服务端 createNodeRun 一致，暂停和阻塞时仍可建行。 */
export function canCreateNodeRun(state: RunDto['state']): boolean {
  return state === 'created' || state === 'running' || state === 'paused' || state === 'blocked';
}

export type FieldName =
  | 'nodeKey'
  | 'attempt'
  | 'assignedEmployeeId'
  | 'assignedCloneId'
  | 'budgetAllocationId'
  | 'inputSnapshot'
  | 'idempotencyKey';

export type FieldErrors = Partial<Record<FieldName, string>>;

export interface NodeRunCreateFormValues {
  nodeKey: string;
  attempt: string;
  assignedEmployeeId: string;
  assignedCloneId: string;
  budgetAllocationId: string;
  inputSnapshot: string;
  idempotencyKey: string;
}

export interface NodeRunCreateValidation {
  errors: FieldErrors;
  payload?: CreateNodeRunPayload;
}

export const MAX_ATTEMPT = 5;
export const MAX_IDEMPOTENCY_KEY = 256;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function createEmptyFormValues(defaultNodeKey?: string): NodeRunCreateFormValues {
  return {
    nodeKey: defaultNodeKey ?? '',
    attempt: '1',
    assignedEmployeeId: '',
    assignedCloneId: '',
    budgetAllocationId: '',
    inputSnapshot: '{}',
    idempotencyKey: '',
  };
}

export function validateNodeRunCreateForm(
  values: NodeRunCreateFormValues,
  t: TFunction,
): NodeRunCreateValidation {
  const errors: FieldErrors = {};

  const trimmedNodeKey = values.nodeKey.trim();
  if (!trimmedNodeKey) {
    errors.nodeKey = t('orch.nodeRunCreate.nodeKey.required');
  }

  const attemptText = values.attempt.trim();
  const attemptNumber = Number(attemptText);
  if (
    !/^\d+$/.test(attemptText) ||
    !Number.isInteger(attemptNumber) ||
    attemptNumber < 1 ||
    attemptNumber > MAX_ATTEMPT
  ) {
    errors.attempt = t('orch.nodeRunCreate.attempt.invalid');
  }

  const uuidFields: Array<{ field: FieldName; value: string; label: string }> = [
    {
      field: 'assignedEmployeeId',
      value: values.assignedEmployeeId.trim(),
      label: t('orch.nodeRunCreate.assignedEmployeeId.label'),
    },
    {
      field: 'assignedCloneId',
      value: values.assignedCloneId.trim(),
      label: t('orch.nodeRunCreate.assignedCloneId.label'),
    },
    {
      field: 'budgetAllocationId',
      value: values.budgetAllocationId.trim(),
      label: t('orch.nodeRunCreate.budgetAllocationId.label'),
    },
  ];
  for (const item of uuidFields) {
    if (item.value && !UUID_RE.test(item.value)) {
      errors[item.field] = t('orch.nodeRunCreate.error.uuid', { field: item.label });
    }
  }

  let snapshot: Record<string, unknown> = {};
  const rawSnapshot = values.inputSnapshot.trim();
  if (rawSnapshot) {
    try {
      const parsed: unknown = JSON.parse(rawSnapshot);
      if (!isRecord(parsed)) {
        errors.inputSnapshot = t('orch.nodeRunCreate.inputSnapshot.invalid');
      } else {
        snapshot = parsed;
      }
    } catch {
      errors.inputSnapshot = t('orch.nodeRunCreate.inputSnapshot.invalid');
    }
  }

  const trimmedIdem = values.idempotencyKey.trim();
  if (trimmedIdem.length > MAX_IDEMPOTENCY_KEY) {
    errors.idempotencyKey = t('orch.nodeRunCreate.idempotencyKey.tooLong');
  }

  if (Object.keys(errors).length > 0) return { errors };

  const payload: CreateNodeRunPayload = {
    nodeKey: trimmedNodeKey,
    attempt: attemptNumber,
    // 生成契约把 @IsObject() 的 inputSnapshot 收成 Record<string, never>（缺
    // additionalProperties），这里仅在表单边界断言为 JSON 对象；不改生成物。
    inputSnapshot: snapshot as unknown as CreateNodeRunPayload['inputSnapshot'],
  };
  if (uuidFields[0].value) payload.assignedEmployeeId = uuidFields[0].value;
  if (uuidFields[1].value) payload.assignedCloneId = uuidFields[1].value;
  if (uuidFields[2].value) payload.budgetAllocationId = uuidFields[2].value;
  if (trimmedIdem) payload.idempotencyKey = trimmedIdem;
  return { errors, payload };
}
