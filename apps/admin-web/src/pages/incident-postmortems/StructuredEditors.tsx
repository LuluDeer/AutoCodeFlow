/**
 * W16-11 复盘结构化字段编辑器：时间线、根因（机制 + 安全网为何失效）、新增护栏。
 *
 * 每行一个结构化卡片，字段名与后端 jsonb 契约逐字对齐；仅在编辑态（非 published
 * 或拥有写权限时由父组件控制 `disabled`）可增删改。
 */
import { Button, Card, Input, Space } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import type { IncidentGuardrail, IncidentRootCause, IncidentTimelineEntry } from './types';

interface EditorProps<T> {
  value: T[];
  onChange: (next: T[]) => void;
  disabled?: boolean;
}

function RowActions({
  disabled,
  onRemove,
}: {
  disabled?: boolean;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Button
      size="small"
      danger
      type="link"
      icon={<DeleteOutlined />}
      disabled={disabled}
      onClick={onRemove}
    >
      {t('incidentPostmortems.action.remove')}
    </Button>
  );
}

function AddButton({
  disabled,
  onAdd,
}: {
  disabled?: boolean;
  onAdd: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Button size="small" icon={<PlusOutlined />} disabled={disabled} onClick={onAdd}>
      {t('incidentPostmortems.action.add')}
    </Button>
  );
}

export function TimelineEditor({ value, onChange, disabled }: EditorProps<IncidentTimelineEntry>) {
  const { t } = useTranslation();
  const patchRow = (idx: number, patch: Partial<IncidentTimelineEntry>) => {
    const next = value.map((row, i) => (i === idx ? { ...row, ...patch } : row));
    onChange(next);
  };
  return (
    <Space orientation="vertical" style={{ width: '100%' }} size={8}>
      {value.map((row, idx) => (
        <Card
          key={`${idx}-${row.at}`}
          size="small"
          extra={
            <RowActions
              disabled={disabled}
              onRemove={() => onChange(value.filter((_, i) => i !== idx))}
            />
          }
          title={`#${idx + 1}`}
        >
          <Space orientation="vertical" style={{ width: '100%' }} size={6}>
            <Input
              disabled={disabled}
              placeholder={t('incidentPostmortems.detail.at')}
              value={row.at}
              onChange={(e) => patchRow(idx, { at: e.target.value })}
            />
            <Input
              disabled={disabled}
              placeholder={t('incidentPostmortems.detail.event')}
              value={row.event}
              onChange={(e) => patchRow(idx, { event: e.target.value })}
            />
            <Input
              disabled={disabled}
              placeholder={t('incidentPostmortems.detail.evidence')}
              value={row.evidence ?? ''}
              onChange={(e) => patchRow(idx, { evidence: e.target.value })}
            />
          </Space>
        </Card>
      ))}
      <AddButton
        disabled={disabled}
        onAdd={() => onChange([...value, { at: new Date().toISOString(), event: '' }])}
      />
    </Space>
  );
}

export function RootCausesEditor({ value, onChange, disabled }: EditorProps<IncidentRootCause>) {
  const { t } = useTranslation();
  const patchRow = (idx: number, patch: Partial<IncidentRootCause>) => {
    onChange(value.map((row, i) => (i === idx ? { ...row, ...patch } : row)));
  };
  return (
    <Space orientation="vertical" style={{ width: '100%' }} size={8}>
      {value.map((row, idx) => (
        <Card
          key={idx}
          size="small"
          extra={
            <RowActions
              disabled={disabled}
              onRemove={() => onChange(value.filter((_, i) => i !== idx))}
            />
          }
          title={`#${idx + 1}`}
        >
          <Space orientation="vertical" style={{ width: '100%' }} size={6}>
            <Input
              disabled={disabled}
              placeholder={t('incidentPostmortems.detail.mechanismField')}
              value={row.mechanism}
              onChange={(e) => patchRow(idx, { mechanism: e.target.value })}
            />
            <Input.TextArea
              disabled={disabled}
              autoSize={{ minRows: 2, maxRows: 5 }}
              placeholder={t('incidentPostmortems.detail.whyField')}
              value={row.whyGuardrailsFailed}
              onChange={(e) => patchRow(idx, { whyGuardrailsFailed: e.target.value })}
            />
            <Input
              disabled={disabled}
              placeholder={t('incidentPostmortems.detail.category')}
              value={row.category ?? ''}
              onChange={(e) => patchRow(idx, { category: e.target.value })}
            />
          </Space>
        </Card>
      ))}
      <AddButton
        disabled={disabled}
        onAdd={() => onChange([...value, { mechanism: '', whyGuardrailsFailed: '' }])}
      />
    </Space>
  );
}

export function GuardrailsEditor({ value, onChange, disabled }: EditorProps<IncidentGuardrail>) {
  const { t } = useTranslation();
  const patchRow = (idx: number, patch: Partial<IncidentGuardrail>) => {
    onChange(value.map((row, i) => (i === idx ? { ...row, ...patch } : row)));
  };
  return (
    <Space orientation="vertical" style={{ width: '100%' }} size={8}>
      {value.map((row, idx) => (
        <Card
          key={idx}
          size="small"
          extra={
            <RowActions
              disabled={disabled}
              onRemove={() => onChange(value.filter((_, i) => i !== idx))}
            />
          }
          title={`#${idx + 1}`}
        >
          <Space orientation="vertical" style={{ width: '100%' }} size={6}>
            <Input
              disabled={disabled}
              placeholder={t('incidentPostmortems.detail.guardrailTitle')}
              value={row.title}
              onChange={(e) => patchRow(idx, { title: e.target.value })}
            />
            <Input.TextArea
              disabled={disabled}
              autoSize={{ minRows: 2, maxRows: 4 }}
              placeholder={t('incidentPostmortems.detail.detailField')}
              value={row.detail ?? ''}
              onChange={(e) => patchRow(idx, { detail: e.target.value })}
            />
            <Input
              disabled={disabled}
              placeholder={t('incidentPostmortems.detail.kind')}
              value={row.kind ?? ''}
              onChange={(e) => patchRow(idx, { kind: e.target.value })}
            />
          </Space>
        </Card>
      ))}
      <AddButton disabled={disabled} onAdd={() => onChange([...value, { title: '' }])} />
    </Space>
  );
}
