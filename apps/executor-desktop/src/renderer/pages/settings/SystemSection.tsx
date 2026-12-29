import HealthPanelCard from '../../components/HealthPanelCard';
import UpdateBanner from '../../components/UpdateBanner';
import { SettingsContextSummary, buildSystemSummaryRows } from './settings-density';
import { createSettingsDensityTexts } from './settings-density-texts';
import type { ConfigState } from './use-config-state';
import { SystemBackupSection, SystemPythonSection, SystemUpdateSection } from './system-section-parts';
import StorageUsageSection from './StorageUsageSection';
import CredentialVaultDiagnosticsSection from './CredentialVaultDiagnosticsSection';

/**
 * 系统与维护设置：
 * - Python 运行环境状态摘要 + 默认折叠的高级路径与镜像配置（彻底从「模型」页分离）
 * - 配置导入/导出、应用健康检查与诊断包（直接平铺，不再套娃进 <details>）
 * - 本地数据占用扫描与缓存清理（二次确认后自动重扫）
 * - 应用更新检查（移除静态「配置文件位置」废话卡片）
 */
export default function SystemSection({ state }: { state: ConfigState }) {
  const { t, savedForm, io } = state;

  const d = createSettingsDensityTexts(state.locale);
  const summaryRows = buildSystemSummaryRows({
    t,
    d,
    logLevel: savedForm.logLevel,
    autoLaunch: state.autoLaunch,
    autoLaunchSupported: typeof window !== 'undefined'
      && typeof window.electronAPI?.getAutoLaunch === 'function',
    diagSupported: io.diagSupported,
  });

  return (
    <div className="cfg-section space-y-6">
      {/* 1. Python 运行环境 */}
      <SystemPythonSection state={state} />

      {/* 2. 配置备份与诊断 */}
      <SystemBackupSection state={state} />

      <HealthPanelCard apiUrl={String(savedForm.adminApiUrl || '')} compact collapsible defaultExpanded={false} />

      {/* 2b. 凭据保险库只读诊断（不出明文、不交付） */}
      <CredentialVaultDiagnosticsSection locale={state.locale} />

      {/* 3. 本地数据占用 */}
      <StorageUsageSection locale={state.locale} />

      {/* 4. 应用更新 */}
      <SystemUpdateSection state={state} />
      <UpdateBanner />

      <SettingsContextSummary
        section="system"
        title={d('settings.density.system.title')}
        description={d('settings.density.system.description')}
        rows={summaryRows}
      />
    </div>
  );
}
