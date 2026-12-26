/**
 * 个人静默通知类别 / 前缀编辑器（C-3）。
 *
 * 支持一键勾选常见前缀芯片 + 手动添加自定义精确 kind 或尾部 `*` 前缀
 * （上限 50 项，单条 <= 64 字符，拒绝裸 `*` 与空白）。
 */
import { useState } from 'react';
import { Button, Input, Space, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import { message } from '../../utils/toast';

const MUTED_KIND_PRESETS = [
  'employee.duty.*',
  'recommendation.*',
  'oncall.alert.*',
  'kb.doc_review.*',
  'personal_automation.*',
] as const;

const MUTED_KINDS_MAX = 50;
const MUTED_KIND_MAX_LEN = 64;
const MUTED_KIND_PATTERN = /^[a-zA-Z0-9._:-]+\*?$/;

export interface MutedKindsEditorProps {
  value: string[];
  onChange: (next: string[]) => void;
}

export function MutedKindsEditor({ value, onChange }: MutedKindsEditorProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState('');

  const addPattern = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (
      trimmed.length > MUTED_KIND_MAX_LEN ||
      !MUTED_KIND_PATTERN.test(trimmed)
    ) {
      message.warning(t('notificationPrefs.mutedKinds.invalid'));
      return;
    }
    if (value.includes(trimmed)) {
      setDraft('');
      return;
    }
    if (value.length >= MUTED_KINDS_MAX) {
      message.warning(t('notificationPrefs.mutedKinds.max', { max: MUTED_KINDS_MAX }));
      return;
    }
    onChange([...value, trimmed]);
    setDraft('');
  };

  const removePattern = (pattern: string) => {
    onChange(value.filter((item) => item !== pattern));
  };

  const togglePreset = (preset: string) => {
    if (value.includes(preset)) {
      removePattern(preset);
    } else {
      addPattern(preset);
    }
  };

  return (
    <Space
      orientation="vertical"
      size="small"
      style={{ width: '100%' }}
      data-testid="notification-prefs-muted-kinds"
    >
      <Space size={[6, 6]} wrap>
        <Typography.Text type="secondary">{t('notificationPrefs.mutedKinds.presetsLabel')}</Typography.Text>
        {MUTED_KIND_PRESETS.map((preset) => {
          const active = value.includes(preset);
          return (
            <Tag.CheckableTag
              key={preset}
              checked={active}
              onChange={() => togglePreset(preset)}
              data-testid={`muted-kind-preset-${preset}`}
            >
              {preset}
            </Tag.CheckableTag>
          );
        })}
      </Space>

      <Space.Compact style={{ width: '100%', maxWidth: 420 }}>
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onPressEnter={() => addPattern(draft)}
          placeholder={t('notificationPrefs.mutedKinds.placeholder')}
          maxLength={MUTED_KIND_MAX_LEN}
          data-testid="notification-prefs-muted-kind-input"
        />
        <Button
          onClick={() => addPattern(draft)}
          data-testid="notification-prefs-muted-kind-add"
        >
          {t('notificationPrefs.mutedKinds.add')}
        </Button>
      </Space.Compact>

      {value.length > 0 ? (
        <Space size={[6, 6]} wrap>
          {value.map((pattern) => (
            <Tag
              key={pattern}
              closable
              onClose={(e) => {
                e.preventDefault();
                removePattern(pattern);
              }}
              data-testid={`muted-kind-tag-${pattern}`}
            >
              {pattern}
            </Tag>
          ))}
        </Space>
      ) : (
        <Typography.Text type="secondary">
          {t('notificationPrefs.mutedKinds.empty')}
        </Typography.Text>
      )}
    </Space>
  );
}
