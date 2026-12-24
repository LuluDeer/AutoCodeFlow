import { useEffect, useState } from 'react';
import {
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Switch,
} from 'antd';
import { useTranslation } from 'react-i18next';
import { createRule, updateRule } from './api';
import { showApiError } from '../../utils/error';
import { message } from '../../utils/toast';
import type {
  AlertRouteChannel,
  AlertRouteRule,
  AlertSeverity,
} from './types';

const SEVERITIES: AlertSeverity[] = ['info', 'warning', 'critical'];
const CHANNELS: AlertRouteChannel[] = [
  'dingtalk',
  'feishu',
  'wecom',
  'webhook',
  'email',
  'slack',
  'inbox',
];

/** 逗号分隔字符串 → 去空字符串数组。 */
function splitCsv(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 告警路由规则新建 / 编辑弹窗。字段口径对齐后端 CreateAlertRuleDto：
 * channels 必填子集；escalateAfterMinutes ≥1；cooldownMinutes ≥0。
 */
export function RuleModal({
  open,
  initial,
  onClose,
  onSaved,
}: {
  open: boolean;
  initial: AlertRouteRule | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [minSeverity, setMinSeverity] = useState<AlertSeverity>('info');
  const [keywords, setKeywords] = useState('');
  const [sourcePrefixes, setSourcePrefixes] = useState('');
  const [channels, setChannels] = useState<AlertRouteChannel[]>([]);
  const [escalateAfterMinutes, setEscalateAfterMinutes] = useState(30);
  const [cooldownMinutes, setCooldownMinutes] = useState(15);
  const [priority, setPriority] = useState(0);
  const [enabled, setEnabled] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (initial) {
      setName(initial.name);
      setMinSeverity(initial.minSeverity);
      setKeywords(initial.keywords.join(', '));
      setSourcePrefixes(initial.sourcePrefixes.join(', '));
      setChannels(initial.channels);
      setEscalateAfterMinutes(initial.escalateAfterMinutes);
      setCooldownMinutes(initial.cooldownMinutes);
      setPriority(initial.priority);
      setEnabled(initial.enabled);
    } else {
      setName('');
      setMinSeverity('info');
      setKeywords('');
      setSourcePrefixes('');
      setChannels([]);
      setEscalateAfterMinutes(30);
      setCooldownMinutes(15);
      setPriority(0);
      setEnabled(true);
    }
  }, [open, initial]);

  const severityOptions = SEVERITIES.map((v) => ({
    value: v,
    label: t(`oncall.rule.severity.${v}`),
  }));
  const channelOptions = CHANNELS.map((c) => ({
    value: c,
    label: t(`oncall.rule.channel.${c}`),
  }));

  const submit = async () => {
    if (!name.trim() || channels.length === 0) {
      message.warning(t('oncall.rule.form.channels'));
      return;
    }
    setSubmitting(true);
    try {
      const body = {
        name: name.trim(),
        minSeverity,
        keywords: splitCsv(keywords),
        sourcePrefixes: splitCsv(sourcePrefixes),
        channels,
        escalateAfterMinutes,
        cooldownMinutes,
        priority,
        enabled,
      };
      if (initial) {
        await updateRule(initial.id, body);
      } else {
        await createRule(body);
      }
      message.success(t('oncall.common.submit'));
      onSaved();
      onClose();
    } catch (err) {
      showApiError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={initial ? t('oncall.rule.edit') : t('oncall.rule.add')}
      open={open}
      onCancel={onClose}
      onOk={() => void submit()}
      okText={t('oncall.common.submit')}
      confirmLoading={submitting}
      destroyOnHidden
    >
      <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
        <div>
          <div>{t('oncall.rule.form.name')}</div>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
        </div>
        <Space size="middle">
          <div>
            <div>{t('oncall.rule.form.minSeverity')}</div>
            <Select
              value={minSeverity}
              style={{ width: 140 }}
              onChange={(v) => setMinSeverity(v)}
              options={severityOptions}
            />
          </div>
          <div>
            <div>{t('oncall.rule.form.priority')}</div>
            <InputNumber
              value={priority}
              onChange={(v) => setPriority(typeof v === 'number' ? v : 0)}
            />
          </div>
        </Space>
        <div>
          <div>{t('oncall.rule.form.sourcePrefixes')}</div>
          <Input
            value={sourcePrefixes}
            onChange={(e) => setSourcePrefixes(e.target.value)}
            placeholder={t('oncall.rule.form.sourcePrefixesPlaceholder')}
          />
        </div>
        <div>
          <div>{t('oncall.rule.form.keywords')}</div>
          <Input
            value={keywords}
            onChange={(e) => setKeywords(e.target.value)}
            placeholder={t('oncall.rule.form.keywordsPlaceholder')}
          />
        </div>
        <div>
          <div>{t('oncall.rule.form.channels')}</div>
          <Select
            mode="multiple"
            value={channels}
            style={{ width: '100%' }}
            onChange={(v) => setChannels(v)}
            options={channelOptions}
          />
        </div>
        <Space size="middle">
          <div>
            <div>{t('oncall.rule.form.escalateAfterMinutes')}</div>
            <InputNumber
              min={1}
              value={escalateAfterMinutes}
              onChange={(v) =>
                setEscalateAfterMinutes(typeof v === 'number' ? v : 30)
              }
            />
          </div>
          <div>
            <div>{t('oncall.rule.form.cooldownMinutes')}</div>
            <InputNumber
              min={0}
              value={cooldownMinutes}
              onChange={(v) =>
                setCooldownMinutes(typeof v === 'number' ? v : 15)
              }
            />
          </div>
        </Space>
        <Space>
          <Switch checked={enabled} onChange={setEnabled} />
          <span>{t('oncall.rule.form.enabled')}</span>
        </Space>
      </Space>
    </Modal>
  );
}
