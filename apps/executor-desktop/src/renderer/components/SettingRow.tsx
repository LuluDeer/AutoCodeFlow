import React from 'react';
import Icon from './Icon';

/**
 * UI V5：设置工作台的一行。
 *
 * 左侧固定 180px 标签列，右侧控件列（max 420px），hint / 校验提示放在控件
 * 下方。短字段可放进 `.cfgx-row-pair` 两列并排（此时行内改为标签在上、
 * 控件在下，避免 180px 标签挤掉控件）。
 *
 * `field` 会渲染成 `data-cfgx-field`，供左侧搜索定位/滚动使用——不改变任何
 * 表单语义（控件的 value/onChange 仍由调用方持有）。
 *
 * LG-16：有校验错误时**用错误替换说明文字**（两者不同时显示）。此前错误与
 * hint 是上下两行同样式的 11px 小字，扫读时分不清哪句是当前状态；现在错误
 * 带红色警示图标独占该位置，说明文字等错误清除后再回来。纯展示分支，
 * 不触碰任何校验规则。
 */
export default function SettingRow({
  label,
  field,
  hint,
  error,
  compact = false,
  children,
}: {
  label: React.ReactNode;
  field?: string;
  hint?: React.ReactNode;
  error?: string;
  compact?: boolean;
  children: React.ReactNode;
}) {
  const errorId = error && field ? `cfgx-err-${field}` : undefined;
  return (
    <div className={`cfgx-row${compact ? ' cfgx-row-compact' : ''}${error ? ' has-error' : ''}`} data-cfgx-field={field}>
      <div className="cfgx-row-label">{label}</div>
      <div className="cfgx-row-control">
        {children}
        {error ? (
          <span id={errorId} className="cfgx-error" role="alert">
            <Icon name="warning" className="icon-xs cfgx-error-icon" />
            {error}
          </span>
        ) : hint ? (
          <div className="cfgx-hint">{hint}</div>
        ) : null}
      </div>
    </div>
  );
}
