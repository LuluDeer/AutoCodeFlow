/**
 * W6-5 全局搜索的顶栏输入框（受控、无副作用）。
 *
 * 刻意不含取数 / 路由跳转：它只把输入与提交意图交给调用方（Lead 后续接入
 * MainLayout 顶栏时按 `value/onChange/onSubmit` 接线）。这样同一个组件既能
 * 出现在顶栏，也能出现在搜索页，不产生第二套入口逻辑。
 */
import { Input } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

export interface GlobalSearchInputProps {
  /** 当前输入值（受控）。 */
  value: string;
  onChange: (value: string) => void;
  /** Enter 键或搜索按钮触发；未提供时输入框只回传 onChange。 */
  onSubmit?: (value: string) => void;
  placeholder?: string;
  /** 无障碍名；缺省走 i18n（`globalSearch.inputLabel`）。 */
  ariaLabel?: string;
  size?: 'small' | 'middle' | 'large';
  allowClear?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  className?: string;
  /** 透传给内层 input 的测试锚点。 */
  testId?: string;
}

export default function GlobalSearchInput({
  value,
  onChange,
  onSubmit,
  placeholder,
  ariaLabel,
  size = 'middle',
  allowClear = true,
  disabled = false,
  autoFocus = false,
  className,
  testId,
}: GlobalSearchInputProps) {
  const { t } = useTranslation();

  return (
    <Input
      className={className}
      size={size}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onPressEnter={() => onSubmit?.(value)}
      placeholder={placeholder ?? t('globalSearch.placeholder')}
      aria-label={ariaLabel ?? t('globalSearch.inputLabel')}
      prefix={<SearchOutlined aria-hidden />}
      allowClear={allowClear}
      disabled={disabled}
      autoFocus={autoFocus}
      data-testid={testId ?? 'global-search-input'}
    />
  );
}
