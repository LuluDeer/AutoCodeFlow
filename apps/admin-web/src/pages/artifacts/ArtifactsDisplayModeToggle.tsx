/**
 * 产物库（执行产物索引）双视图切换控件：表格视图 ↔ 可视化画廊卡片视图。
 *
 * - 使用 AntD Segmented（size="small"），与面板卡头 .cx-card-tools 对齐；
 * - 内置中英双语（零未注册全局 i18n key）；
 * - 动效与亮/暗主题由 artifacts.css + AntD token 承载（零 transition: all）。
 */
import { Segmented } from 'antd';
import { AppstoreOutlined, BarsOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { ArtifactsDisplayMode } from './displayMode';

export interface ArtifactsDisplayModeToggleProps {
  value: ArtifactsDisplayMode;
  onChange: (mode: ArtifactsDisplayMode) => void;
}

export default function ArtifactsDisplayModeToggle({
  value,
  onChange,
}: ArtifactsDisplayModeToggleProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');

  return (
    <Segmented<ArtifactsDisplayMode>
      size="small"
      className="artifacts-display-toggle"
      data-testid="artifacts-display-mode-toggle"
      aria-label={isEn ? 'Switch artifacts display mode' : '切换产物展示视图'}
      value={value}
      onChange={onChange}
      options={[
        {
          value: 'table',
          label: isEn ? 'Table' : '表格',
          icon: <BarsOutlined aria-hidden />,
        },
        {
          value: 'gallery',
          label: isEn ? 'Gallery' : '画廊',
          icon: <AppstoreOutlined aria-hidden />,
        },
      ]}
    />
  );
}
