/**
 * W16-5：事件订阅过滤 DSL 条件行编辑器（R13 的 clause AND / values OR 口径；
 * R2 仅借组合思路）。本文件为独立组件，表单接线片段见交接单。
 *
 * 形状 `{ all: [{ field, op, values? }] }`；无有效条件时输出 null（不过滤）。
 * 白名单与上限与后端 event-subscription.util.ts 逐字对齐。
 */
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Empty, Input, Select, Space, Typography } from 'antd';
import {
  EVENT_FILTER_FIELDS,
  EVENT_FILTER_OPS,
  MAX_EVENT_FILTER_CLAUSES,
  MAX_EVENT_FILTER_VALUE_LENGTH,
  MAX_EVENT_FILTER_VALUES,
  type EventFilterClause,
  type EventFilterField,
  type EventFilterOp,
  type EventSubscriptionFilter,
} from '../../api/event-subscriptions';

const { Text } = Typography;

/** 字段值 → i18n 键后缀（点号不适合直接拼点分键）。 */
const FIELD_SUFFIX: Record<EventFilterField, string> = {
  event: 'event',
  'data.projectId': 'dataProjectId',
  'data.severity': 'dataSeverity',
  'data.status': 'dataStatus',
  'data.taskId': 'dataTaskId',
  'data.executorId': 'dataExecutorId',
  'data.approvalKey': 'dataApprovalKey',
};

export interface SubscriptionFilterEditorProps {
  value?: EventSubscriptionFilter | null;
  onChange: (next: EventSubscriptionFilter | null) => void;
  disabled?: boolean;
}

/** 逗号（中英文）分隔输入；空值不进入条件。 */
function parseFilterValues(text: string): string[] {
  return text
    .split(/[,，]/)
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
}

export function SubscriptionFilterEditor({
  value = null,
  onChange,
  disabled = false,
}: SubscriptionFilterEditorProps) {
  const { t } = useTranslation();
  const clauses = value?.all ?? [];
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [draftErrors, setDraftErrors] = useState<Record<number, string>>({});

  const fieldOptions = useMemo(
    () =>
      EVENT_FILTER_FIELDS.map((field) => ({
        value: field,
        label: t(`eventFilter.field.${FIELD_SUFFIX[field]}`),
      })),
    [t],
  );
  const opOptions = useMemo(
    () =>
      EVENT_FILTER_OPS.map((op) => ({
        value: op,
        label: t(`eventFilter.op.${op}`),
      })),
    [t],
  );

  const emit = (next: EventFilterClause[]) => {
    setDrafts({});
    setDraftErrors({});
    onChange(next.length > 0 ? { all: next } : null);
  };

  const patchClause = (index: number, patch: Partial<EventFilterClause>) => {
    emit(clauses.map((c, i) => (i === index ? { ...c, ...patch } : c)));
  };

  const commitValues = (index: number, text: string) => {
    const values = parseFilterValues(text);
    if (values.length > MAX_EVENT_FILTER_VALUES) {
      setDraftErrors((prev) => ({
        ...prev,
        [index]: t('eventFilter.error.tooManyValues', {
          max: MAX_EVENT_FILTER_VALUES,
        }),
      }));
      return;
    }
    if (values.some((v) => v.length > MAX_EVENT_FILTER_VALUE_LENGTH)) {
      setDraftErrors((prev) => ({
        ...prev,
        [index]: t('eventFilter.error.valueTooLong', {
          len: MAX_EVENT_FILTER_VALUE_LENGTH,
        }),
      }));
      return;
    }
    setDraftErrors((prev) => {
      const next = { ...prev };
      delete next[index];
      return next;
    });
    patchClause(index, { values });
  };

  return (
    <div data-testid="subscription-filter-editor">
      <Space orientation="vertical" size={8} style={{ width: '100%' }}>
        <Text strong>{t('eventFilter.title')}</Text>
        <Text type="secondary">{t('eventFilter.description')}</Text>

        {clauses.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={t('eventFilter.noClauses')}
          />
        ) : (
          clauses.map((clause, index) => {
            const valuesText =
              drafts[index] ?? (clause.values ?? []).join(', ');
            const isExists = clause.op === 'exists';
            return (
              <Space
                key={index}
                wrap
                size={8}
                data-testid={`subscription-filter-row-${index}`}
              >
                <Select
                  aria-label={t('eventFilter.col.field')}
                  value={clause.field}
                  options={fieldOptions}
                  disabled={disabled}
                  style={{ width: 220 }}
                  onChange={(field: EventFilterField) =>
                    patchClause(index, { field })
                  }
                />
                <Select
                  aria-label={t('eventFilter.col.op')}
                  value={clause.op}
                  options={opOptions}
                  disabled={disabled}
                  style={{ width: 160 }}
                  onChange={(op: EventFilterOp) =>
                    patchClause(index, {
                      op,
                      ...(op === 'exists' ? { values: undefined } : {}),
                    })
                  }
                />
                {!isExists && (
                  <Input
                    aria-label={t('eventFilter.col.values')}
                    value={valuesText}
                    placeholder={t('eventFilter.valuesPlaceholder')}
                    disabled={disabled}
                    style={{ width: 280 }}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [index]: e.target.value,
                      }))
                    }
                    onBlur={(e) => commitValues(index, e.target.value)}
                  />
                )}
                <Button
                  danger
                  size="small"
                  disabled={disabled}
                  onClick={() =>
                    emit(clauses.filter((_, i) => i !== index))
                  }
                >
                  {t('eventFilter.removeClause')}
                </Button>
                {draftErrors[index] && (
                  <Text type="danger">{draftErrors[index]}</Text>
                )}
              </Space>
            );
          })
        )}

        <Space wrap size={8}>
          <Button
            size="small"
            disabled={disabled || clauses.length >= MAX_EVENT_FILTER_CLAUSES}
            title={t('eventFilter.limitClauses', {
              max: MAX_EVENT_FILTER_CLAUSES,
            })}
            onClick={() =>
              emit([
                ...clauses,
                { field: 'event', op: 'eq', values: [] },
              ])
            }
          >
            {t('eventFilter.addClause')}
          </Button>
          {clauses.length > 0 && (
            <Button size="small" type="link" disabled={disabled} onClick={() => emit([])}>
              {t('eventFilter.clear')}
            </Button>
          )}
        </Space>
        <Text type="secondary">{t('eventFilter.hint')}</Text>
        <Text type="secondary">
          {t('eventFilter.valueHint', {
            max: MAX_EVENT_FILTER_VALUES,
            len: MAX_EVENT_FILTER_VALUE_LENGTH,
          })}
        </Text>
      </Space>
    </div>
  );
}

export default SubscriptionFilterEditor;
