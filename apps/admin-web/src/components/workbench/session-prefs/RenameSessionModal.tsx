/**
 * R40-S8：会话重命名小弹窗。
 *
 * 留空 → 恢复默认会话名（由纯函数层清除 customTitle）。
 * 文案全部走 `workbenchPrefs.*` 词条，单元由外层 UnitBoundary 预载。
 */
import { useEffect, useState } from 'react';
import { Button, Input, Modal } from 'antd';
import { useTranslation } from 'react-i18next';

export interface RenameSessionModalProps {
  open: boolean;
  initialValue?: string;
  onCancel: () => void;
  onConfirm: (title: string) => void;
}

export default function RenameSessionModal({
  open,
  initialValue,
  onCancel,
  onConfirm,
}: RenameSessionModalProps) {
  const { t } = useTranslation();
  const [value, setValue] = useState(initialValue ?? '');

  // 每次打开时把当前自定义名回填；关闭后清空，避免下次打开残留旧值。
  useEffect(() => {
    if (open) setValue(initialValue ?? '');
  }, [open, initialValue]);

  const handleConfirm = () => {
    onConfirm(value);
  };

  return (
    <Modal
      open={open}
      title={t('workbenchPrefs.session.renameTitle')}
      onCancel={onCancel}
      destroyOnHidden
      width={360}
      footer={[
        <Button
          key="cancel"
          data-testid="workbench-prefs-rename-cancel"
          onClick={onCancel}
        >
          {t('workbenchPrefs.session.renameCancel')}
        </Button>,
        <Button
          key="ok"
          type="primary"
          data-testid="workbench-prefs-rename-ok"
          onClick={handleConfirm}
        >
          {t('workbenchPrefs.session.renameConfirm')}
        </Button>,
      ]}
    >
      <Input
        autoFocus
        aria-label={t('workbenchPrefs.session.renameTitle')}
        placeholder={t('workbenchPrefs.session.renamePlaceholder')}
        maxLength={60}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onPressEnter={handleConfirm}
        data-testid="workbench-prefs-rename-input"
      />
    </Modal>
  );
}
