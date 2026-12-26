import SettingsPage from './settings/SettingsPage';

interface ConfigPageProps {
  active?: boolean;
  sidebarWidth?: number;
  onSidebarWidthResize?: (delta: number) => void;
  onSidebarWidthReset?: () => void;
}

/** S9：设置页切片入口；原 ConfigPage 的能力已迁入 settings/* 六个分组。 */
export default function ConfigPage({
  active = true,
  sidebarWidth,
  onSidebarWidthResize,
  onSidebarWidthReset,
}: ConfigPageProps) {
  return (
    <SettingsPage
      active={active}
      sidebarWidth={sidebarWidth}
      onSidebarWidthResize={onSidebarWidthResize}
      onSidebarWidthReset={onSidebarWidthReset}
    />
  );
}
