import SettingsPage from './settings/SettingsPage';

interface ConfigPageProps {
  sidebarWidth?: number;
  onSidebarWidthResize?: (delta: number) => void;
  onSidebarWidthReset?: () => void;
}

/** S9：设置页切片入口；原 ConfigPage 的能力已迁入 settings/* 六个分组。 */
export default function ConfigPage({
  sidebarWidth,
  onSidebarWidthResize,
  onSidebarWidthReset,
}: ConfigPageProps) {
  return (
    <SettingsPage
      sidebarWidth={sidebarWidth}
      onSidebarWidthResize={onSidebarWidthResize}
      onSidebarWidthReset={onSidebarWidthReset}
    />
  );
}
