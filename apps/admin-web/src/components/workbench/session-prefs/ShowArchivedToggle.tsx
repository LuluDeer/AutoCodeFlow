/**
 * R40-S8：「显示已归档」开关（带归档数量）。
 * 放在会话栏工具带内；文案走 `workbenchPrefs.*` 词条。
 */
import { Checkbox } from 'antd';
import { useTranslation } from 'react-i18next';

export interface ShowArchivedToggleProps {
  checked: boolean;
  count: number;
  onChange: (value: boolean) => void;
}

export default function ShowArchivedToggle({
  checked,
  count,
  onChange,
}: ShowArchivedToggleProps) {
  const { t } = useTranslation();
  if (count === 0) return null;
  return (
    <Checkbox
      checked={checked}
      onChange={(event) => onChange(event.target.checked)}
      data-testid="workbench-prefs-show-archived"
    >
      {t('workbenchPrefs.session.showArchived', { count })}
    </Checkbox>
  );
}
