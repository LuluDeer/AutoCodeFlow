import { useId, useRef, useState, type ReactNode } from 'react';
import { Button } from 'antd';
import { CloseOutlined, DownOutlined, FilterOutlined, ReloadOutlined, UpOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import dayjs from 'dayjs';
import { RESULT_LABELS } from './auditMeta';
import { StablePagingSwitch } from '../../components/StablePagingSwitch';

export interface AuditFilters {
  action: string;
  resource: string;
  resourceId: string;
  username: string;
  result: '' | 'success' | 'failure';
  startTime?: string;
  endTime?: string;
}

const emptyAuditFilters: AuditFilters = {
  action: '', resource: '', resourceId: '', username: '', result: '', startTime: undefined, endTime: undefined,
};

interface Props {
  filters: AuditFilters;
  pending: AuditFilters;
  mobile: boolean;
  stablePaging: boolean;
  onTogglePaging: (checked: boolean) => void;
  onApply: (filters: AuditFilters) => void;
  onDraft: (pending: AuditFilters) => void;
  children: (search: () => void) => ReactNode;
}

export default function AuditFilterPanel({ filters, pending, mobile, stablePaging, onTogglePaging, onApply, onDraft, children }: Props) {
  const { t } = useTranslation();
  const id = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState<boolean>();
  const open = expanded ?? !mobile;
  const dirty = (Object.keys(emptyAuditFilters) as (keyof AuditFilters)[]).some((key) => pending[key] !== filters[key]);
  const applied = [
    { key: 'action', label: t('audit.col.action'), value: filters.action },
    { key: 'username', label: t('audit.filter.operator'), value: filters.username },
    { key: 'resource', label: t('audit.filter.resourceType'), value: filters.resource },
    { key: 'resourceId', label: t('audit.filter.resourceId'), value: filters.resourceId },
    { key: 'result', label: t('audit.filter.result'), value: RESULT_LABELS(t)[filters.result] },
    { key: 'startTime', label: t('audit.col.time'), value: filters.startTime && filters.endTime && t('audit.filter.dates', {
      start: dayjs(filters.startTime).format('YYYY-MM-DD'), end: dayjs(filters.endTime).format('YYYY-MM-DD'),
    }) },
  ].filter(({ value }) => value);

  function search() {
    onApply(pending);
    if (mobile) {
      setExpanded(false);
      toggle.current?.focus();
    }
  }

  // 单项移除只更新这一项，不顺带应用或抹去其它尚未提交的草稿。
  function clear(key?: string) {
    const patch = !key ? emptyAuditFilters : key === 'startTime'
      ? { startTime: undefined, endTime: undefined } : { [key]: '' };
    onApply({ ...filters, ...patch });
    onDraft({ ...pending, ...patch });
    toggle.current?.focus();
  }

  return (
    <div className={`cx-toolbar audit-toolbar${open ? ' audit-toolbar--open' : ''}`}>
      <div className="cx-toolbar-row audit-filter-head">
        <Button ref={toggle} aria-expanded={open} aria-controls={id} icon={<FilterOutlined />}
          onClick={() => setExpanded(!open)}>
          {open ? t('audit.filter.collapse') : t('audit.filter.expand')}
          {open ? <UpOutlined /> : <DownOutlined />}
        </Button>
        <StablePagingSwitch checked={stablePaging} onChange={onTogglePaging} label={t('audit.stablePaging')} hint={t('audit.stablePaging.hint')} ariaLabel={t('audit.stablePaging.aria')} />
      </div>
      <div id={id} hidden={!open} className="audit-filter-fields">{children(search)}</div>
      {dirty && (
        <div className="audit-filter-summary">
          <span role="status">{t('audit.filter.pending')}</span>
          <Button type="link" onClick={() => { onDraft(filters); toggle.current?.focus(); }}>{t('audit.filter.discard')}</Button>
        </div>
      )}
      {applied.length > 0 && (
        <div className="audit-filter-summary" role="group" aria-label={t('audit.filter.applied')}>
          <span>{t('audit.filter.applied')} ({applied.length})</span>
          {applied.map(({ key, label, value }) => {
            const text = `${label}: ${value}`;
            return (
              <Button key={key} title={text} aria-label={t('audit.filter.remove', { filter: text })}
                className="audit-filter-chip" onClick={() => clear(key)}>
                <span>{text}</span><CloseOutlined />
              </Button>
            );
          })}
          <Button type="link" icon={<ReloadOutlined />} onClick={() => clear()}>{t('audit.action.reset')}</Button>
        </div>
      )}
    </div>
  );
}
